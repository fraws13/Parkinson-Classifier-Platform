import { randomUUID } from 'node:crypto';
import { featureSchema as schema } from '../validators/clinical.js';
import {
  decryptAssessment,
  decryptJson,
  decryptPatientName,
  encryptJson,
  encryptString,
} from '../security/fieldCrypto.js';
import { operationalPatients } from './patientScope.js';

function revealPatient(patient) {
  if (!patient) return patient;
  const { assessments, ...rest } = patient;
  const revealed = { ...rest, name: decryptPatientName(patient.name) };
  if (assessments) revealed.assessments = assessments.map(decryptAssessment);
  return revealed;
}

export function createClinicalService(db, inference) {
  return {
    async listPatients(doctorId) {
      const patients = await db.patient.findMany({
        where: { doctorId, ...operationalPatients }, orderBy: { code: 'asc' },
        select: {
          id: true, code: true, name: true, sourceSubjectId: true, datasetSplit: true, createdAt: true,
          _count: { select: { assessments: true } },
          assessments: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              referenceLabel: true, predictedLabel: true, source: true, createdAt: true,
              feedbackKind: true, clinicalLabel: true, feedbackAt: true,
            },
          },
        },
      });
      return patients.map(({ _count, assessments, ...patient }) => ({
        ...patient,
        name: decryptPatientName(patient.name),
        assessmentCount: _count.assessments,
        latestAssessment: assessments[0] || null,
      }));
    },
    async getPatient(patientId, doctorId) {
      const patient = await db.patient.findFirst({
        where: { id: patientId, doctorId, ...operationalPatients },
        include: { assessments: { orderBy: { createdAt: 'desc' } } },
      });
      if (!patient) return null;
      return { patient: revealPatient(patient), featureSchema: { version: schema.version, feature_names: schema.feature_names } };
    },
    createPatient(body, doctorId) {
      return db.$transaction(async tx => {
        const patient = await tx.patient.create({
          data: {
            code: `PAT-${randomUUID().slice(0, 8).toUpperCase()}`,
            name: body.name == null ? null : encryptString(body.name),
            doctorId,
          },
        });
        await tx.auditLog.create({ data: { actorId: doctorId, action: 'PATIENT_CREATED', targetId: patient.id } });
        return revealPatient(patient);
      });
    },
    deletePatient(patientId, doctorId) {
      return db.$transaction(async tx => {
        const patient = await tx.patient.findFirst({
          where: { id: patientId, doctorId, sourceSubjectId: null, ...operationalPatients },
          select: { id: true },
        });
        if (!patient) return { status: 404, error: 'Paziente manuale non disponibile.' };

        const transferCount = await tx.patientTransfer.count({ where: { patientId } });
        if (transferCount > 0) {
          return { status: 409, error: 'Il paziente ha uno storico di riassegnazioni e non può essere eliminato.' };
        }

        await tx.patient.delete({ where: { id: patientId } });
        await tx.auditLog.create({ data: { actorId: doctorId, action: 'PATIENT_DELETED', targetId: patientId } });
        return { status: 204 };
      });
    },
    createAssessment(patientId, body, doctorId) {
      return db.$transaction(async tx => {
        const patient = await tx.patient.findFirst({ where: { id: patientId, doctorId, ...operationalPatients } });
        if (!patient) return null;
        const assessment = await tx.assessment.create({
          data: {
            patientId,
            features: encryptJson(body.features),
            schemaVersion: schema.version,
            source: 'MANUAL',
          },
        });
        await tx.auditLog.create({ data: { actorId: doctorId, action: 'ASSESSMENT_CREATED', targetId: patientId } });
        return decryptAssessment(assessment);
      });
    },
    async predict(patientId, assessmentId, doctorId) {
      const assessment = await db.assessment.findFirst({ where: { id: assessmentId, patientId, patient: { doctorId, ...operationalPatients } } });
      if (!assessment) return null;
      const features = decryptJson(assessment.features);
      const result = await inference.predict(features);
      return db.$transaction(async tx => {
        // Recheck ownership in the same write transaction as result persistence.
        const updated = await tx.assessment.updateMany({
          where: { id: assessmentId, patientId, patient: { doctorId, ...operationalPatients } },
          data: {
            prediction: result.prediction,
            predictedLabel: result.label,
            modelVersion: result.model_version,
            predictedAt: new Date(),
            feedbackKind: null,
            clinicalLabel: null,
            feedbackNote: null,
            feedbackAt: null,
          },
        });
        if (!updated.count) return null;
        await tx.auditLog.create({ data: { actorId: doctorId, action: 'PREDICTION_CREATED', targetId: patientId } });
        return { prediction: result.prediction, label: result.label, model_version: result.model_version };
      });
    },
    submitFeedback(patientId, assessmentId, body, doctorId) {
      return db.$transaction(async tx => {
        const assessment = await tx.assessment.findFirst({
          where: { id: assessmentId, patientId, patient: { doctorId, ...operationalPatients } },
        });
        if (!assessment) return { status: 404, error: 'Test o paziente non disponibile: verifica l’assegnazione corrente.' };
        if (!assessment.predictedLabel || assessment.prediction == null) {
          return { status: 409, error: 'Esegui prima una predizione: il feedback richiede un report classificato.' };
        }

        const clinicalLabel = body.kind === 'CONFIRMED' ? assessment.predictedLabel : body.clinicalLabel;
        if (body.kind === 'CORRECTED' && clinicalLabel === assessment.predictedLabel) {
          return { status: 400, error: 'In correzione la classe clinica deve differire dalla predizione del modello.' };
        }

        const updated = await tx.assessment.updateMany({
          where: { id: assessmentId, patientId, patient: { doctorId, ...operationalPatients }, predictedAt: assessment.predictedAt },
          data: {
            feedbackKind: body.kind,
            clinicalLabel,
            feedbackNote: body.note || null,
            feedbackAt: new Date(),
          },
        });
        if (!updated.count) return { status: 409, error: 'La predizione è cambiata: aggiorna la pagina e riprova.' };

        await tx.auditLog.create({
          data: {
            actorId: doctorId,
            action: body.kind === 'CONFIRMED' ? 'PREDICTION_CONFIRMED' : 'PREDICTION_CORRECTED',
            targetId: patientId,
          },
        });

        const saved = await tx.assessment.findUnique({ where: { id: assessmentId } });
        return { status: 200, assessment: decryptAssessment(saved) };
      });
    },
  };
}

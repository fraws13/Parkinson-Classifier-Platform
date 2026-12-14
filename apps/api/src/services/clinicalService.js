import { randomUUID } from 'node:crypto';
import { featureSchema as schema } from '../validators/clinical.js';
import {
  decryptAssessment,
  decryptJson,
  decryptPatientName,
  encryptJson,
  encryptString,
} from '../security/fieldCrypto.js';
import { createPendingPredictionToken, verifyPendingPredictionToken } from '../security/pendingPrediction.js';
import { operationalPatients } from './patientScope.js';

function revealPatient(patient) {
  if (!patient) return patient;
  const { assessments, ...rest } = patient;
  const revealed = { ...rest, name: decryptPatientName(patient.name) };
  if (assessments) revealed.assessments = assessments.map(decryptAssessment);
  return revealed;
}

const PREDICTION_UNAVAILABLE = 'Test o paziente non disponibile: verifica l’assegnazione corrente.';
const MANUAL_PATIENT_UNAVAILABLE = 'Paziente manuale non disponibile.';

/** RF-05: audit ownership denial only when the patient row exists (no spam on random IDs). */
async function denyPatientAccessIfExists(db, { doctorId, patientId }) {
  const exists = await db.patient.findFirst({
    where: { id: patientId },
    select: { id: true },
  });
  if (exists) {
    await db.auditLog.create({
      data: { actorId: doctorId, action: 'PATIENT_ACCESS_DENIED', targetId: patientId },
    });
  }
}

/** Audit prediction denial without revealing whether the IDs were unknown (same 404 body). */
async function denyPredictionIfExists(db, { doctorId, patientId, assessmentId }) {
  const exists = await db.assessment.findFirst({
    where: { id: assessmentId, patientId },
    select: { id: true },
  });
  if (exists) {
    await db.auditLog.create({
      data: { actorId: doctorId, action: 'PREDICTION_DENIED', targetId: patientId },
    });
  }
  return { status: 404, error: PREDICTION_UNAVAILABLE };
}

export function createClinicalService(db, inference, retraining = null) {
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
      if (!patient) {
        await denyPatientAccessIfExists(db, { doctorId, patientId });
        return null;
      }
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
        if (!patient) {
          await denyPatientAccessIfExists(tx, { doctorId, patientId });
          return { status: 404, error: MANUAL_PATIENT_UNAVAILABLE };
        }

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
        if (!patient) {
          await denyPatientAccessIfExists(tx, { doctorId, patientId });
          return null;
        }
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
      if (!assessment) {
        // RF-05 / D-05.PREDICT: ownership denial when the assessment exists but is not assigned to this doctor.
        return denyPredictionIfExists(db, { doctorId, patientId, assessmentId });
      }
      if (assessment.predictedAt != null || assessment.prediction != null || assessment.predictedLabel != null) {
        return { status: 409, error: 'Questo test è già stato classificato. Per una nuova valutazione crea un nuovo test.' };
      }
      const features = decryptJson(assessment.features);
      const result = await inference.predict(features);
      // Recheck ownership after inference; prediction is committed atomically only when mandatory feedback is submitted.
      const stillOwned = await db.assessment.findFirst({
        where: { id: assessmentId, patientId, patient: { doctorId, ...operationalPatients } },
        select: { predictedAt: true, prediction: true, predictedLabel: true },
      });
      if (!stillOwned) {
        return denyPredictionIfExists(db, { doctorId, patientId, assessmentId });
      }
      if (stillOwned.predictedAt != null || stillOwned.prediction != null || stillOwned.predictedLabel != null) {
        return { status: 409, error: 'Questo test è già stato classificato. Per una nuova valutazione crea un nuovo test.' };
      }
      const predictedAt = new Date();
      const pendingToken = createPendingPredictionToken({
        patientId,
        assessmentId,
        doctorId,
        prediction: result.prediction,
        label: result.label,
        modelVersion: result.model_version,
        predictedAt,
      });
      return {
        status: 200,
        result: {
          prediction: result.prediction,
          label: result.label,
          model_version: result.model_version,
          predicted_at: predictedAt.toISOString(),
          pending_token: pendingToken,
        },
      };
    },
    submitFeedback(patientId, assessmentId, body, doctorId) {
      return db.$transaction(async tx => {
        const assessment = await tx.assessment.findFirst({
          where: { id: assessmentId, patientId, patient: { doctorId, ...operationalPatients } },
        });
        if (!assessment) {
          const exists = await tx.assessment.findFirst({
            where: { id: assessmentId, patientId },
            select: { id: true },
          });
          if (exists) {
            await tx.auditLog.create({
              data: { actorId: doctorId, action: 'PATIENT_ACCESS_DENIED', targetId: patientId },
            });
          }
          return { status: 404, error: PREDICTION_UNAVAILABLE };
        }
        if (assessment.feedbackKind || assessment.feedbackAt) {
          return { status: 409, error: 'Il feedback clinico per questo test è già stato registrato e non può essere modificato. Per una nuova valutazione crea un nuovo test.' };
        }

        const isPendingCommit = assessment.predictedAt == null && assessment.prediction == null && assessment.predictedLabel == null;
        let resolvedPrediction;
        let resolvedLabel;
        let resolvedModelVersion;
        let resolvedPredictedAt;

        if (isPendingCommit) {
          if (!body.pendingToken) {
            return { status: 409, error: 'Esegui prima una predizione: il feedback richiede un report classificato.' };
          }
          const verified = verifyPendingPredictionToken(body.pendingToken, { patientId, assessmentId, doctorId });
          if (!verified) {
            return { status: 400, error: 'Sessione di predizione scaduta o non valida: esegui nuovamente Predict.' };
          }
          resolvedPrediction = verified.prediction;
          resolvedLabel = verified.label;
          resolvedModelVersion = verified.modelVersion;
          resolvedPredictedAt = verified.predictedAt;
        } else {
          resolvedPrediction = assessment.prediction;
          resolvedLabel = assessment.predictedLabel;
          resolvedModelVersion = assessment.modelVersion;
          resolvedPredictedAt = assessment.predictedAt;
        }

        const clinicalLabel = body.kind === 'CONFIRMED' ? resolvedLabel : body.clinicalLabel;
        if (body.kind === 'CORRECTED' && clinicalLabel === resolvedLabel) {
          return { status: 400, error: 'In correzione la classe clinica deve differire dalla predizione del modello.' };
        }

        const updated = await tx.assessment.updateMany({
          where: isPendingCommit
            ? {
                id: assessmentId,
                patientId,
                patient: { doctorId, ...operationalPatients },
                predictedAt: null,
                prediction: null,
                predictedLabel: null,
                feedbackKind: null,
                feedbackAt: null,
              }
            : {
                id: assessmentId,
                patientId,
                patient: { doctorId, ...operationalPatients },
                predictedAt: assessment.predictedAt,
                feedbackKind: null,
                feedbackAt: null,
              },
          data: {
            ...(isPendingCommit
              ? {
                  prediction: resolvedPrediction,
                  predictedLabel: resolvedLabel,
                  modelVersion: resolvedModelVersion,
                  predictedAt: resolvedPredictedAt,
                }
              : {}),
            feedbackKind: body.kind,
            clinicalLabel,
            feedbackNote: body.note ? encryptString(body.note) : null,
            feedbackAt: new Date(),
          },
        });
        if (!updated.count) return { status: 409, error: 'Il feedback clinico per questo test è già stato registrato oppure lo stato è cambiato.' };

        if (isPendingCommit) {
          await tx.auditLog.create({
            data: { actorId: doctorId, action: 'PREDICTION_CREATED', targetId: patientId },
          });
        }
        await tx.auditLog.create({
          data: {
            actorId: doctorId,
            action: body.kind === 'CONFIRMED' ? 'PREDICTION_CONFIRMED' : 'PREDICTION_CORRECTED',
            targetId: patientId,
          },
        });

        if (retraining?.evaluateAndTrigger) {
          await retraining.evaluateAndTrigger(doctorId, tx);
        }

        const saved = await tx.assessment.findUnique({ where: { id: assessmentId } });
        return { status: 200, assessment: decryptAssessment(saved) };
      });
    },
  };
}

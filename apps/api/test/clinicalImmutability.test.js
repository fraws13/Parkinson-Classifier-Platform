import test from 'node:test';
import assert from 'node:assert/strict';
import { createClinicalService } from '../src/services/clinicalService.js';
import { clinicalFeedback } from '../src/validators/clinical.js';
import { encryptJson } from '../src/security/fieldCrypto.js';

process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

function createMockDb(initialAssessments) {
  const assessments = new Map(initialAssessments.map(a => [a.id, { ...a }]));
  const auditLogs = [];

  function matchesWhere(row, where) {
    if (!row) return false;
    if (where.id !== undefined && row.id !== where.id) return false;
    if (where.patientId !== undefined && row.patientId !== where.patientId) return false;
    if (where.patient?.doctorId !== undefined && row.doctorId !== where.patient.doctorId) return false;
    if ('predictedAt' in where && row.predictedAt !== where.predictedAt) return false;
    if ('prediction' in where && row.prediction !== where.prediction) return false;
    if ('predictedLabel' in where && row.predictedLabel !== where.predictedLabel) return false;
    if ('feedbackKind' in where && row.feedbackKind !== where.feedbackKind) return false;
    if ('feedbackAt' in where && row.feedbackAt !== where.feedbackAt) return false;
    return true;
  }

  const tx = {
    assessment: {
      async findFirst({ where }) {
        for (const row of assessments.values()) {
          if (matchesWhere(row, where)) return { ...row };
        }
        return null;
      },
      async findUnique({ where }) {
        const row = assessments.get(where.id);
        return row ? { ...row } : null;
      },
      async updateMany({ where, data }) {
        let count = 0;
        for (const [id, row] of assessments.entries()) {
          if (matchesWhere(row, where)) {
            assessments.set(id, { ...row, ...data });
            count += 1;
          }
        }
        return { count };
      },
    },
    auditLog: {
      async create({ data }) {
        auditLogs.push(data);
        return data;
      },
    },
  };

  return {
    db: {
      ...tx,
      async $transaction(fn) {
        return fn(tx);
      },
    },
    assessments,
    auditLogs,
  };
}

test('predict without feedback leaves test uncommitted (cancelled on refresh), then atomic feedback locks test', async () => {
  let inferenceCalls = 0;
  const { db, assessments } = createMockDb([
    {
      id: 'ass-1',
      patientId: 'pat-1',
      doctorId: 'doc-1',
      features: encryptJson({ t1_duration_ms: 1000 }),
      prediction: null,
      predictedLabel: null,
      modelVersion: null,
      predictedAt: null,
      feedbackKind: null,
      clinicalLabel: null,
      feedbackNote: null,
      feedbackAt: null,
    },
  ]);

  const service = createClinicalService(db, {
    async predict() {
      inferenceCalls += 1;
      return { prediction: 1, label: 'PD', model_version: 'svm_v1' };
    },
  });

  // First predict returns pending token without persisting to DB yet
  const pending = await service.predict('pat-1', 'ass-1', 'doc-1');
  assert.equal(pending.status, 200);
  assert.equal(pending.result.label, 'PD');
  assert.ok(pending.result.pending_token);
  assert.equal(assessments.get('ass-1').predictedLabel, null);

  // Submitting mandatory feedback commits both prediction and feedback atomically
  const saved = await service.submitFeedback('pat-1', 'ass-1', {
    kind: 'CONFIRMED',
    note: 'Coerente',
    pendingToken: pending.result.pending_token,
  }, 'doc-1');
  assert.equal(saved.status, 200);
  assert.equal(saved.assessment.predictedLabel, 'PD');
  assert.equal(saved.assessment.feedbackKind, 'CONFIRMED');

  // Re-predicting or re-submitting feedback on finalized test returns 409
  const secondPredict = await service.predict('pat-1', 'ass-1', 'doc-1');
  assert.equal(secondPredict.status, 409);
  assert.equal(inferenceCalls, 1);

  const secondFeedback = await service.submitFeedback('pat-1', 'ass-1', {
    kind: 'CORRECTED',
    clinicalLabel: 'H',
    note: 'Cambio idea',
  }, 'doc-1');
  assert.equal(secondFeedback.status, 409);
  assert.equal(assessments.get('ass-1').feedbackKind, 'CONFIRMED');
});

test('tampered pending token is rejected with 400', async () => {
  const { db } = createMockDb([
    {
      id: 'ass-1',
      patientId: 'pat-1',
      doctorId: 'doc-1',
      features: encryptJson({ t1_duration_ms: 1000 }),
      prediction: null,
      predictedLabel: null,
      modelVersion: null,
      predictedAt: null,
      feedbackKind: null,
      clinicalLabel: null,
      feedbackNote: null,
      feedbackAt: null,
    },
  ]);

  const service = createClinicalService(db, { predict: async () => { throw new Error('unexpected'); } });
  const res = await service.submitFeedback('pat-1', 'ass-1', {
    kind: 'CONFIRMED',
    pendingToken: 'forged.tokenvalue12345',
  }, 'doc-1');
  assert.equal(res.status, 400);
});

test('second assessment on same patient can be classified and reviewed independently', async () => {
  const { db } = createMockDb([
    {
      id: 'ass-1',
      patientId: 'pat-1',
      doctorId: 'doc-1',
      features: encryptJson({ t1_duration_ms: 1000 }),
      prediction: 1,
      predictedLabel: 'PD',
      modelVersion: 'svm_v1',
      predictedAt: new Date('2026-12-07T10:00:00.000Z'),
      feedbackKind: 'CONFIRMED',
      clinicalLabel: 'PD',
      feedbackNote: null,
      feedbackAt: new Date('2026-12-07T10:05:00.000Z'),
    },
    {
      id: 'ass-2',
      patientId: 'pat-1',
      doctorId: 'doc-1',
      features: encryptJson({ t1_duration_ms: 850 }),
      prediction: null,
      predictedLabel: null,
      modelVersion: null,
      predictedAt: null,
      feedbackKind: null,
      clinicalLabel: null,
      feedbackNote: null,
      feedbackAt: null,
    },
  ]);

  const service = createClinicalService(db, {
    async predict() {
      return { prediction: 0, label: 'H', model_version: 'svm_v1' };
    },
  });

  const pred2 = await service.predict('pat-1', 'ass-2', 'doc-1');
  assert.equal(pred2.status, 200);
  assert.equal(pred2.result.label, 'H');

  const fb2 = await service.submitFeedback('pat-1', 'ass-2', {
    kind: 'CORRECTED',
    clinicalLabel: 'PD',
    note: 'Segni motori evidenti',
    pendingToken: pred2.result.pending_token,
  }, 'doc-1');
  assert.equal(fb2.status, 200);
  assert.equal(fb2.assessment.feedbackKind, 'CORRECTED');
  assert.equal(fb2.assessment.clinicalLabel, 'PD');
});

function createPatientAccessMock(patients) {
  const auditLogs = [];
  const db = {
    patient: {
      async findFirst({ where, include } = {}) {
        const row = patients.find(patient => {
          if (where.id !== undefined && patient.id !== where.id) return false;
          if (where.doctorId !== undefined && patient.doctorId !== where.doctorId) return false;
          if (where.sourceSubjectId === null && patient.sourceSubjectId != null) return false;
          return true;
        });
        if (!row) return null;
        return include?.assessments ? { ...row, assessments: [] } : { ...row };
      },
    },
    auditLog: {
      async create({ data }) {
        auditLogs.push(data);
        return data;
      },
    },
    async $transaction(fn) {
      return fn(db);
    },
  };
  return { db, auditLogs };
}

test('foreign getPatient writes PATIENT_ACCESS_DENIED', async () => {
  const { db, auditLogs } = createPatientAccessMock([
    { id: 'pat-b', doctorId: 'doc-b', name: null, sourceSubjectId: null },
  ]);
  const service = createClinicalService(db, { predict: async () => { throw new Error('unused'); } });
  const result = await service.getPatient('pat-b', 'doc-a');
  assert.equal(result, null);
  assert.deepEqual(auditLogs, [{
    actorId: 'doc-a',
    action: 'PATIENT_ACCESS_DENIED',
    targetId: 'pat-b',
  }]);
});

test('getPatient on unknown id does not write PATIENT_ACCESS_DENIED', async () => {
  const { db, auditLogs } = createPatientAccessMock([]);
  const service = createClinicalService(db, { predict: async () => { throw new Error('unused'); } });
  const result = await service.getPatient('missing', 'doc-a');
  assert.equal(result, null);
  assert.equal(auditLogs.length, 0);
});

test('foreign predict writes PREDICTION_DENIED and skips inference', async () => {
  let inferenceCalls = 0;
  const { db, auditLogs } = createMockDb([
    {
      id: 'ass-b',
      patientId: 'pat-b',
      doctorId: 'doc-b',
      features: encryptJson({ t1_duration_ms: 1000 }),
      prediction: null,
      predictedLabel: null,
      modelVersion: null,
      predictedAt: null,
      feedbackKind: null,
      clinicalLabel: null,
      feedbackNote: null,
      feedbackAt: null,
    },
  ]);

  const service = createClinicalService(db, {
    async predict() {
      inferenceCalls += 1;
      return { prediction: 1, label: 'PD', model_version: 'svm_v1' };
    },
  });

  const denied = await service.predict('pat-b', 'ass-b', 'doc-a');
  assert.equal(denied.status, 404);
  assert.equal(inferenceCalls, 0);
  assert.equal(auditLogs.length, 1);
  assert.deepEqual(auditLogs[0], {
    actorId: 'doc-a',
    action: 'PREDICTION_DENIED',
    targetId: 'pat-b',
  });
});

test('predict on unknown assessment does not write PREDICTION_DENIED', async () => {
  const { db, auditLogs } = createMockDb([]);
  const service = createClinicalService(db, {
    async predict() {
      throw new Error('unexpected inference');
    },
  });

  const missing = await service.predict('pat-missing', 'ass-missing', 'doc-a');
  assert.equal(missing.status, 404);
  assert.equal(auditLogs.length, 0);
});

test('clinicalFeedback validator requires note on CORRECTED and keeps it optional on CONFIRMED', () => {
  const confirmedOk = clinicalFeedback.safeParse({ kind: 'CONFIRMED' });
  assert.equal(confirmedOk.success, true);

  const correctedNoNote = clinicalFeedback.safeParse({ kind: 'CORRECTED', clinicalLabel: 'H' });
  assert.equal(correctedNoNote.success, false);

  const correctedBlankNote = clinicalFeedback.safeParse({ kind: 'CORRECTED', clinicalLabel: 'H', note: '   ' });
  assert.equal(correctedBlankNote.success, false);

  const correctedWithNote = clinicalFeedback.safeParse({ kind: 'CORRECTED', clinicalLabel: 'H', note: 'Esame neurologico negativo' });
  assert.equal(correctedWithNote.success, true);
});

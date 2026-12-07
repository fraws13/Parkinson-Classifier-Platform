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

test('predict succeeds once and rejects re-execution with 409', async () => {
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

  const first = await service.predict('pat-1', 'ass-1', 'doc-1');
  assert.equal(first.status, 200);
  assert.equal(first.result.label, 'PD');
  assert.equal(inferenceCalls, 1);

  const second = await service.predict('pat-1', 'ass-1', 'doc-1');
  assert.equal(second.status, 409);
  assert.equal(inferenceCalls, 1);
  assert.equal(assessments.get('ass-1').predictedLabel, 'PD');
});

test('submitFeedback succeeds once and rejects modifications with 409', async () => {
  const predictedAt = new Date('2026-12-07T10:00:00.000Z');
  const { db, assessments } = createMockDb([
    {
      id: 'ass-1',
      patientId: 'pat-1',
      doctorId: 'doc-1',
      features: encryptJson({ t1_duration_ms: 1000 }),
      prediction: 1,
      predictedLabel: 'PD',
      modelVersion: 'svm_v1',
      predictedAt,
      feedbackKind: null,
      clinicalLabel: null,
      feedbackNote: null,
      feedbackAt: null,
    },
  ]);

  const service = createClinicalService(db, { predict: async () => { throw new Error('unexpected'); } });

  const first = await service.submitFeedback('pat-1', 'ass-1', { kind: 'CONFIRMED', note: 'Coerente' }, 'doc-1');
  assert.equal(first.status, 200);
  assert.equal(first.assessment.feedbackKind, 'CONFIRMED');
  assert.equal(first.assessment.clinicalLabel, 'PD');

  const second = await service.submitFeedback('pat-1', 'ass-1', { kind: 'CORRECTED', clinicalLabel: 'H', note: 'Cambio idea' }, 'doc-1');
  assert.equal(second.status, 409);
  assert.equal(assessments.get('ass-1').feedbackKind, 'CONFIRMED');
  assert.equal(assessments.get('ass-1').clinicalLabel, 'PD');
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

  const fb2 = await service.submitFeedback('pat-1', 'ass-2', { kind: 'CORRECTED', clinicalLabel: 'PD' }, 'doc-1');
  assert.equal(fb2.status, 200);
  assert.equal(fb2.assessment.feedbackKind, 'CORRECTED');
  assert.equal(fb2.assessment.clinicalLabel, 'PD');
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

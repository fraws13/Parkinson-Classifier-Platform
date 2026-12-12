import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decryptAssessment,
  decryptJson,
  decryptString,
  encryptJson,
  encryptString,
  isEncrypted,
} from '../src/security/fieldCrypto.js';

process.env.FIELD_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

test('AES-GCM round-trip for patient name', () => {
  const cipher = encryptString('Mario Rossi');
  assert.equal(isEncrypted(cipher), true);
  assert.notEqual(cipher, 'Mario Rossi');
  assert.equal(decryptString(cipher), 'Mario Rossi');
});

test('AES-GCM round-trip for feature vector', () => {
  const features = { a_mean: 1.2, b_pct: 0.5, note: null };
  const cipher = encryptJson(features);
  assert.equal(typeof cipher, 'string');
  assert.equal(isEncrypted(cipher), true);
  assert.deepEqual(decryptJson(cipher), features);
});

test('legacy plaintext JSON features remain readable', () => {
  const legacy = { a_mean: 3 };
  assert.deepEqual(decryptJson(legacy), legacy);
});

test('AES-GCM round-trip for clinical feedbackNote via decryptAssessment', () => {
  const note = 'Synthetic Integration Feedback Note';
  const cipher = encryptString(note);
  assert.equal(isEncrypted(cipher), true);
  assert.equal(cipher.includes(note), false);
  const revealed = decryptAssessment({
    id: 'a1',
    features: encryptJson({ t1_duration_ms: 1000 }),
    feedbackNote: cipher,
  });
  assert.equal(revealed.feedbackNote, note);
  assert.equal(revealed.features.t1_duration_ms, 1000);
});

test('decryptAssessment leaves null feedbackNote untouched', () => {
  const revealed = decryptAssessment({ id: 'a1', features: {}, feedbackNote: null });
  assert.equal(revealed.feedbackNote, null);
});

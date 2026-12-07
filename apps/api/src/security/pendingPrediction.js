import { createHmac, timingSafeEqual } from 'node:crypto';

const TTL_MS = 30 * 60 * 1000; // 30 minutes

function getSigningKey() {
  const raw = process.env.FIELD_ENCRYPTION_KEY;
  if (!raw) throw new Error('FIELD_ENCRYPTION_KEY mancante per la firma del token di predizione.');
  return Buffer.from(raw, 'base64');
}

function signPayload(encoded) {
  return createHmac('sha256', getSigningKey()).update(encoded).digest('base64url');
}

export function createPendingPredictionToken({ patientId, assessmentId, doctorId, prediction, label, modelVersion, predictedAt }) {
  const payload = {
    patientId,
    assessmentId,
    doctorId,
    prediction,
    label,
    modelVersion,
    predictedAt: predictedAt.toISOString(),
    exp: Date.now() + TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${signPayload(encoded)}`;
}

export function verifyPendingPredictionToken(token, { patientId, assessmentId, doctorId }) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  const expected = signPayload(encoded);
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload.exp !== 'number' || Date.now() > payload.exp) return null;
  if (payload.patientId !== patientId || payload.assessmentId !== assessmentId || payload.doctorId !== doctorId) return null;
  if ((payload.prediction !== 0 && payload.prediction !== 1) || (payload.label !== 'H' && payload.label !== 'PD')) return null;
  if (typeof payload.modelVersion !== 'string' || !payload.modelVersion) return null;

  return {
    prediction: payload.prediction,
    label: payload.label,
    modelVersion: payload.modelVersion,
    predictedAt: new Date(payload.predictedAt),
  };
}

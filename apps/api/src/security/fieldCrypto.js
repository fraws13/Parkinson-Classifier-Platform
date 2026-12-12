import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const PREFIX = 'v1.';

function getKey() {
  const raw = process.env.FIELD_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error('Imposta FIELD_ENCRYPTION_KEY (32 byte in base64) in apps/api/.env.');
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('FIELD_ENCRYPTION_KEY deve decodificare in esattamente 32 byte (AES-256).');
  }
  return key;
}

export function isEncrypted(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

export function encryptString(plaintext) {
  if (plaintext == null) return plaintext;
  if (isEncrypted(plaintext)) return plaintext;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', getKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    'v1',
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url'),
  ].join('.');
}

export function decryptString(stored) {
  if (stored == null) return stored;
  if (!isEncrypted(stored)) return stored;
  const parts = stored.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Formato ciphertext non valido.');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const decipher = createDecipheriv('aes-256-gcm', getKey(), Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

export function encryptJson(value) {
  if (value == null) return value;
  if (typeof value === 'string' && isEncrypted(value)) return value;
  return encryptString(JSON.stringify(value));
}

export function decryptJson(stored) {
  if (stored == null) return stored;
  if (typeof stored === 'object') return stored; // legacy plaintext JSON
  if (typeof stored === 'string' && isEncrypted(stored)) {
    return JSON.parse(decryptString(stored));
  }
  if (typeof stored === 'string') {
    try {
      return JSON.parse(stored);
    } catch {
      return stored;
    }
  }
  return stored;
}

export function decryptPatientName(name) {
  return name == null ? name : decryptString(name);
}

export function decryptAssessment(assessment) {
  if (!assessment) return assessment;
  return {
    ...assessment,
    features: decryptJson(assessment.features),
    // feedbackNote: AES-256-GCM at rest (D-02); plaintext only after ownership-gated reads
    feedbackNote: assessment.feedbackNote == null ? assessment.feedbackNote : decryptString(assessment.feedbackNote),
  };
}

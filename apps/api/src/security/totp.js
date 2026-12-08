import { Secret, TOTP } from 'otpauth';
import QRCode from 'qrcode';

const ISSUER = 'Parkinson Clinical';

export function generateTotpSecret() {
  return new Secret({ size: 20 }).base32;
}

function createTotp(secretBase32, accountLabel) {
  return new TOTP({
    issuer: ISSUER,
    label: accountLabel,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secretBase32),
  });
}

export function verifyTotpCode(secretBase32, code) {
  if (!secretBase32 || !/^\d{6}$/.test(String(code || ''))) return false;
  const delta = createTotp(secretBase32, 'verify').validate({ token: String(code), window: 1 });
  return delta !== null;
}

export async function buildTotpEnrollment(secretBase32, accountLabel) {
  const totp = createTotp(secretBase32, accountLabel);
  const otpauthUrl = totp.toString();
  const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { margin: 1, width: 220 });
  return { otpauthUrl, qrDataUrl, secret: secretBase32 };
}

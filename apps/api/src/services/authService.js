import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import { decryptString, encryptString } from '../security/fieldCrypto.js';
import { buildTotpEnrollment, generateTotpSecret, verifyTotpCode } from '../security/totp.js';

export const sessionLifetime = 60 * 60 * 1000;
export const totpChallengeLifetime = 5 * 60 * 1000;
export const hashToken = value => createHash('sha256').update(value).digest('hex');
export const publicUser = user => ({
  id: user.id,
  name: user.name,
  email: user.email,
  username: user.username,
  role: user.role,
  totpEnabled: Boolean(user.totpEnabled),
});

export function createAuthService(db) {
  async function createSession(userId) {
    const token = randomBytes(32).toString('hex');
    await db.$transaction([
      db.session.deleteMany({ where: { expiresAt: { lt: new Date() } } }),
      db.totpChallenge.deleteMany({ where: { expiresAt: { lt: new Date() } } }),
      db.session.create({
        data: {
          tokenHash: hashToken(token),
          userId,
          expiresAt: new Date(Date.now() + sessionLifetime),
        },
      }),
    ]);
    return token;
  }

  return {
    async login({ username, password }) {
      const user = await db.user.findFirst({ where: { OR: [{ username }, { email: username }] } });
      // Constant-time-ish compare even when the username is unknown (dummy hash).
      const valid = await bcrypt.compare(password, user?.passwordHash || '$2b$12$KIXxRziJ7Wcy7Pza9MdTReYE4HiHPrQdCFlrP1i2kQXb36Cw.F8cO');
      if (!valid || !user?.active) {
        // RF-05 / D-05.LOGIN: denial audit when the account is identifiable.
        // Unknown usernames cannot set actorId (FK); suite uses a known admin login.
        if (user) {
          await db.auditLog.create({
            data: { actorId: user.id, action: 'LOGIN_FAILED', targetId: user.id },
          });
        }
        return null;
      }

      if (user.totpEnabled && user.totpSecret) {
        const challengeToken = randomBytes(32).toString('hex');
        await db.$transaction([
          db.totpChallenge.deleteMany({ where: { OR: [{ userId: user.id }, { expiresAt: { lt: new Date() } }] } }),
          db.totpChallenge.create({
            data: {
              tokenHash: hashToken(challengeToken),
              userId: user.id,
              expiresAt: new Date(Date.now() + totpChallengeLifetime),
            },
          }),
          db.auditLog.create({ data: { actorId: user.id, action: 'LOGIN_TOTP_REQUIRED', targetId: user.id } }),
        ]);
        return { requiresTotp: true, challengeToken };
      }

      const token = await createSession(user.id);
      await db.auditLog.create({ data: { actorId: user.id, action: 'LOGIN_OK', targetId: user.id } });
      return { token, user: publicUser(user) };
    },

    async completeTotpLogin({ challengeToken, code }) {
      const challenge = await db.totpChallenge.findUnique({
        where: { tokenHash: hashToken(challengeToken) },
        include: { user: true },
      });
      if (!challenge || challenge.expiresAt <= new Date() || !challenge.user.active || !challenge.user.totpEnabled) {
        return { status: 401, error: 'Sfida 2FA scaduta o non valida. Accedi di nuovo.' };
      }

      const secret = decryptString(challenge.user.totpSecret);
      if (!verifyTotpCode(secret, code)) {
        await db.auditLog.create({
          data: { actorId: challenge.userId, action: 'LOGIN_TOTP_FAILED', targetId: challenge.userId },
        });
        return { status: 401, error: 'Codice di autenticazione non valido.' };
      }

      await db.totpChallenge.deleteMany({ where: { userId: challenge.userId } });
      const token = await createSession(challenge.userId);
      await db.auditLog.create({
        data: { actorId: challenge.userId, action: 'LOGIN_TOTP_OK', targetId: challenge.userId },
      });
      return { status: 200, token, user: publicUser(challenge.user) };
    },

    findSession(token) {
      return db.session.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
    },

    logout(sessionId) {
      return db.session.delete({ where: { id: sessionId } });
    },

    async changePassword(userId, { currentPassword, newPassword }) {
      const user = await db.user.findUnique({ where: { id: userId } });
      if (!user?.active) return { status: 401, error: 'Sessione non valida.' };
      const valid = await bcrypt.compare(currentPassword, user.passwordHash);
      if (!valid) return { status: 401, error: 'Password attuale non corretta.' };

      const passwordHash = await bcrypt.hash(newPassword, 12);
      await db.$transaction(async tx => {
        await tx.user.update({ where: { id: userId }, data: { passwordHash } });
        await tx.session.deleteMany({ where: { userId } });
        await tx.totpChallenge.deleteMany({ where: { userId } });
        await tx.auditLog.create({ data: { actorId: userId, action: 'PASSWORD_CHANGED', targetId: userId } });
      });
      return { status: 204 };
    },

    async startTotpSetup(userId) {
      const user = await db.user.findUnique({ where: { id: userId } });
      if (!user?.active) return { status: 401, error: 'Sessione non valida.' };
      if (user.totpEnabled) return { status: 409, error: 'La verifica a due fattori è già attiva.' };

      const secret = generateTotpSecret();
      await db.user.update({
        where: { id: userId },
        data: { totpPendingSecret: encryptString(secret) },
      });
      const label = user.username || user.email;
      const enrollment = await buildTotpEnrollment(secret, label);
      await db.auditLog.create({ data: { actorId: userId, action: 'TOTP_SETUP_STARTED', targetId: userId } });
      return { status: 200, ...enrollment };
    },

    async enableTotp(userId, { code }) {
      const user = await db.user.findUnique({ where: { id: userId } });
      if (!user?.active) return { status: 401, error: 'Sessione non valida.' };
      if (user.totpEnabled) return { status: 409, error: 'La verifica a due fattori è già attiva.' };
      if (!user.totpPendingSecret) return { status: 409, error: 'Avvia prima la configurazione 2FA.' };

      const secret = decryptString(user.totpPendingSecret);
      if (!verifyTotpCode(secret, code)) {
        return { status: 400, error: 'Codice non valido. Controlla l’app Authenticator e riprova.' };
      }

      await db.user.update({
        where: { id: userId },
        data: {
          totpSecret: encryptString(secret),
          totpPendingSecret: null,
          totpEnabled: true,
        },
      });
      await db.auditLog.create({ data: { actorId: userId, action: 'TOTP_ENABLED', targetId: userId } });
      return { status: 200, user: publicUser({ ...user, totpEnabled: true }) };
    },

    async disableTotp(userId, { password, code }) {
      const user = await db.user.findUnique({ where: { id: userId } });
      if (!user?.active) return { status: 401, error: 'Sessione non valida.' };
      if (!user.totpEnabled || !user.totpSecret) {
        return { status: 409, error: 'La verifica a due fattori non è attiva.' };
      }

      const validPassword = await bcrypt.compare(password, user.passwordHash);
      if (!validPassword) return { status: 401, error: 'Password non corretta.' };
      if (!verifyTotpCode(decryptString(user.totpSecret), code)) {
        return { status: 400, error: 'Codice di autenticazione non valido.' };
      }

      await db.$transaction([
        db.user.update({
          where: { id: userId },
          data: { totpEnabled: false, totpSecret: null, totpPendingSecret: null },
        }),
        db.totpChallenge.deleteMany({ where: { userId } }),
        db.auditLog.create({ data: { actorId: userId, action: 'TOTP_DISABLED', targetId: userId } }),
      ]);
      return { status: 200, user: publicUser({ ...user, totpEnabled: false }) };
    },
  };
}

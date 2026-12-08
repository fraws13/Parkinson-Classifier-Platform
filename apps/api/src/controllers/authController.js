import { credentials, changePassword, totpCode, totpLogin, totpDisable } from '../validators/auth.js';
import { publicUser, sessionLifetime } from '../services/authService.js';

export function createAuthController(authService, { production }) {
  const cookieOptions = { httpOnly: true, secure: production, sameSite: 'strict', path: '/' };
  return {
    async login(req, res) {
      const result = await authService.login(credentials.parse(req.body));
      if (!result) return res.status(401).json({ error: 'Username o password non validi.' });
      if (result.requiresTotp) {
        return res.json({ requiresTotp: true, challengeToken: result.challengeToken });
      }
      res.cookie('session', result.token, { ...cookieOptions, maxAge: sessionLifetime });
      res.json({ user: result.user });
    },
    async verifyTotpLogin(req, res) {
      const result = await authService.completeTotpLogin(totpLogin.parse(req.body));
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.cookie('session', result.token, { ...cookieOptions, maxAge: sessionLifetime });
      res.json({ user: result.user });
    },
    me(req, res) {
      res.json({ user: publicUser(req.user) });
    },
    async logout(req, res) {
      await authService.logout(req.sessionId);
      res.clearCookie('session', cookieOptions);
      res.status(204).end();
    },
    async changePassword(req, res) {
      const result = await authService.changePassword(req.user.id, changePassword.parse(req.body));
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.clearCookie('session', cookieOptions);
      res.status(204).end();
    },
    async startTotpSetup(req, res) {
      const result = await authService.startTotpSetup(req.user.id);
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.json({ qrDataUrl: result.qrDataUrl, secret: result.secret, otpauthUrl: result.otpauthUrl });
    },
    async enableTotp(req, res) {
      const result = await authService.enableTotp(req.user.id, totpCode.parse(req.body));
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.json({ user: result.user });
    },
    async disableTotp(req, res) {
      const result = await authService.disableTotp(req.user.id, totpDisable.parse(req.body));
      if (result.error) return res.status(result.status).json({ error: result.error });
      res.json({ user: result.user });
    },
  };
}

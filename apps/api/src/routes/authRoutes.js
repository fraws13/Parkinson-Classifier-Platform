import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';

export function createAuthRoutes(controller, authenticated) {
  const router = Router();
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Troppi tentativi. Riprova più tardi.' },
  });
  router.post('/login', loginLimiter, controller.login);
  router.post('/login/totp', loginLimiter, controller.verifyTotpLogin);
  router.get('/me', authenticated, controller.me);
  router.post('/logout', authenticated, controller.logout);
  router.post('/password', authenticated, controller.changePassword);
  router.post('/totp/setup', authenticated, controller.startTotpSetup);
  router.post('/totp/enable', authenticated, controller.enableTotp);
  router.post('/totp/disable', authenticated, controller.disableTotp);
  return router;
}

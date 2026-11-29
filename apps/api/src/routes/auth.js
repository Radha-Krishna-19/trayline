import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { registerSchema, loginSchema } from '@trayline/shared';
import { AppError } from '../lib/AppError.js';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { REFRESH_COOKIE, setAuthCookies, clearAuthCookies } from '../lib/authCookies.js';
import { createAuthService, publicUser } from '../services/authService.js';
import { Org, User } from '../models/index.js';

/**
 * /api/v1/auth routes.
 * @param {{ env: object, logger: import('pino').Logger, limits?: { auth?: number, refresh?: number } }} deps
 */
export function createAuthRouter({ env, logger, limits = {} }) {
  const router = Router();
  const auth = createAuthService({ env, logger });

  const limiter = (limit) =>
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, _res, next) =>
        next(
          new AppError({
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Too many attempts, try later',
          }),
        ),
    });
  // Strict: password guessing and sign-up spam.
  const authLimit = limiter(limits.auth ?? 10);
  const refreshLimit = limiter(limits.refresh ?? 60);

  router.post('/register', authLimit, validate({ body: registerSchema }), async (req, res) => {
    await auth.register(req.valid.body);
    // Same answer whether the email was new or already registered (no enumeration).
    res.status(202).json({ message: 'Check your email to verify your account' });
  });

  router.post('/login', authLimit, validate({ body: loginSchema }), async (req, res) => {
    const { user, accessToken, refreshToken } = await auth.login(req.valid.body);
    setAuthCookies(res, { accessToken, refreshToken }, env);
    res.json({ user });
  });

  router.post('/refresh', refreshLimit, async (req, res) => {
    try {
      const { user, accessToken, refreshToken } = await auth.refresh(req.cookies?.[REFRESH_COOKIE]);
      setAuthCookies(res, { accessToken, refreshToken }, env);
      res.json({ user });
    } catch (err) {
      clearAuthCookies(res, env);
      throw err;
    }
  });

  router.post('/logout', async (req, res) => {
    await auth.logout(req.cookies?.[REFRESH_COOKIE]);
    clearAuthCookies(res, env);
    res.status(204).end();
  });

  router.post('/logout-all', authenticate(env), async (req, res) => {
    await auth.logoutEverywhere(req.user.id);
    clearAuthCookies(res, env);
    res.status(204).end();
  });

  router.get('/me', authenticate(env), async (req, res) => {
    const [user, org] = await Promise.all([
      User.findOne({ _id: req.user.id, orgId: req.orgId }),
      Org.findById(req.orgId),
    ]);
    res.json({ user: publicUser(user, org) });
  });

  return router;
}

import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import {
  registerSchema,
  loginSchema,
  verifyEmailSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  deleteAccountSchema,
  patientPassLoginSchema,
} from '@trayline/shared';
import { AppError } from '../lib/AppError.js';
import { validate } from '../middleware/validate.js';
import { accountLimiter } from '../middleware/authLimiter.js';
import { authenticate } from '../middleware/authenticate.js';
import { REFRESH_COOKIE, setAuthCookies, clearAuthCookies } from '../lib/authCookies.js';
import { publicUser } from '../services/authService.js';
import { patientInfo } from '../services/patientPassService.js';
import { Org, User } from '../models/index.js';

/**
 * /api/v1/auth routes.
 * @param {{ env: object, auth: object, account: object, passes: object, limits?: { auth?: number, refresh?: number, perAccount?: number } }} deps
 */
export function createAuthRouter({ env, auth, account, passes, limits = {} }) {
  const router = Router();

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
  // Per account, from any IP: 5 FAILED logins, and 3 reset emails, per 15 minutes.
  const loginPerAccount = accountLimiter(limits.perAccount ?? 5, { onlyFailures: true });
  const resetPerAccount = accountLimiter(limits.perAccount ?? 3);

  router.post('/register', authLimit, validate({ body: registerSchema }), async (req, res) => {
    await auth.register(req.valid.body);
    // Same answer whether the email was new or already registered (no enumeration).
    res.status(202).json({ message: 'Check your email to verify your account' });
  });

  router.post(
    '/login',
    authLimit,
    validate({ body: loginSchema }),
    loginPerAccount,
    async (req, res) => {
      const { user, accessToken, refreshToken } = await auth.login(req.valid.body);
      setAuthCookies(res, { accessToken, refreshToken }, env);
      res.json({ user });
    },
  );

  // Patient scans the QR on their bed card (no email, no password).
  router.post(
    '/patient-pass',
    authLimit,
    validate({ body: patientPassLoginSchema }),
    async (req, res) => {
      const checked = await passes.checkLogin(req.valid.body);
      const { user, accessToken, refreshToken } = await auth.startPatientSession(checked);
      setAuthCookies(res, { accessToken, refreshToken }, env);
      res.json({ user });
    },
  );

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

  // ── Email verification ──────────────────────────────────────────────────
  router.post(
    '/verify-email',
    authLimit,
    validate({ body: verifyEmailSchema }),
    async (req, res) => {
      await account.verifyEmail(req.valid.body);
      res.json({ message: 'Email verified' });
    },
  );

  router.post('/resend-verification', authLimit, authenticate(env), async (req, res) => {
    await account.resendVerification(req.user.id, req.orgId);
    res
      .status(202)
      .json({ message: 'If your email still needs verifying, a new link is on its way' });
  });

  // ── Password reset ──────────────────────────────────────────────────────
  router.post(
    '/forgot-password',
    authLimit,
    validate({ body: forgotPasswordSchema }),
    resetPerAccount,
    async (req, res) => {
      await account.forgotPassword(req.valid.body);
      // Same answer whether or not the account exists (no enumeration).
      res.status(202).json({ message: 'If that account exists, a reset link is on its way' });
    },
  );

  router.post(
    '/reset-password',
    authLimit,
    validate({ body: resetPasswordSchema }),
    async (req, res) => {
      await account.resetPassword(req.valid.body);
      clearAuthCookies(res, env); // every session was revoked; sign in with the new password
      res.json({ message: 'Password changed. Please sign in again.' });
    },
  );

  // ── Delete my account (DPDP right to erasure) ──────────────────────────
  router.delete(
    '/account',
    authLimit,
    authenticate(env),
    validate({ body: deleteAccountSchema }),
    async (req, res) => {
      await account.deleteAccount(req.user.id, req.orgId, req.valid.body);
      clearAuthCookies(res, env);
      res.status(204).end();
    },
  );

  router.get('/me', authenticate(env), async (req, res) => {
    const [user, org] = await Promise.all([
      User.findOne({ _id: req.user.id, orgId: req.orgId }),
      Org.findById(req.orgId),
    ]);
    const view = publicUser(user, org);
    // Patients also see their ward, bed and diet code (the UI shows a diet badge).
    if (user.kind === 'patient') view.patient = await patientInfo(user);
    res.json({ user: view });
  });

  return router;
}

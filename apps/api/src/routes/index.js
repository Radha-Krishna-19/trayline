import { Router } from 'express';
import { healthRouter } from './health.js';
import { createAuthRouter } from './auth.js';

/**
 * All v1 routes, mounted under /api/v1 (see app.js).
 * Versioning the URL lets a future /api/v2 change things without breaking old clients.
 */
export function createApiRouter({ env, logger, mailer, limits }) {
  const apiRouter = Router();
  apiRouter.use('/health', healthRouter);
  apiRouter.use('/auth', createAuthRouter({ env, logger, mailer, limits }));
  return apiRouter;
}

import { Router } from 'express';
import { healthRouter } from './health.js';
import { createAuthRouter } from './auth.js';
import { createOrgRouters } from './orgs.js';
import { createPlatformRouter } from './platform.js';
import { createInviteRouter } from './invites.js';
import { createUserRouter } from './users.js';
import { createPatientPassRouter } from './patientPasses.js';
import { strictLimiter } from '../middleware/authLimiter.js';
import { createAccountService } from '../services/accountService.js';
import { createAuthService } from '../services/authService.js';
import { createOrgService } from '../services/orgService.js';
import { createInviteService } from '../services/inviteService.js';
import { createUserAdminService } from '../services/userAdminService.js';
import { createPatientPassService } from '../services/patientPassService.js';

/**
 * All v1 routes, mounted under /api/v1 (see app.js).
 * Services are built ONCE here and handed to the routers that need them
 * (dependency injection: routers don't create their own dependencies, so
 * tests can swap any of them, e.g. the mailer).
 */
export function createApiRouter({ env, logger, mailer, limits = {} }) {
  const account = createAccountService({ env, logger, mailer });
  const auth = createAuthService({ env, logger, accountService: account });
  const orgs = createOrgService({ env, logger, mailer, accountService: account });
  const invites = createInviteService({ env, logger, mailer, accountService: account });
  const users = createUserAdminService();
  const passes = createPatientPassService({ env });
  const strict = strictLimiter(limits.auth ?? 10);

  const { applyRouter, ownRouter } = createOrgRouters({ env, orgs, strict });

  const apiRouter = Router();
  apiRouter.use('/health', healthRouter);
  apiRouter.use('/auth', createAuthRouter({ env, auth, account, passes, limits }));
  apiRouter.use('/orgs', applyRouter);
  apiRouter.use('/org', ownRouter);
  apiRouter.use('/platform', createPlatformRouter({ env, orgs }));
  apiRouter.use('/invites', createInviteRouter({ env, invites, strict }));
  apiRouter.use('/users', createUserRouter({ env, users }));
  apiRouter.use('/patient-passes', createPatientPassRouter({ env, passes }));
  return apiRouter;
}

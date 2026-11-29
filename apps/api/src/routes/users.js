import { Router } from 'express';
import { idParams, userListQuerySchema, userUpdateSchema } from '@trayline/shared';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/requireRole.js';

/** /api/v1/users: user management for org admins (and vendor managers, for their staff). */
export function createUserRouter({ env, users }) {
  const router = Router();
  router.use(authenticate(env));

  router.get(
    '/',
    requireRole('org_admin', 'vendor_manager'),
    validate({ query: userListQuerySchema }),
    async (req, res) => {
      res.json(await users.list(req.user, req.valid.query));
    },
  );

  router.patch(
    '/:id',
    requireRole('org_admin', 'vendor_manager'),
    validate({ params: idParams, body: userUpdateSchema }),
    async (req, res) => {
      res.json({ user: await users.update(req.user, req.valid.params.id, req.valid.body) });
    },
  );

  router.post('/disable-visitors', requireRole('org_admin'), async (req, res) => {
    res.json(await users.disableVisitors(req.user));
  });

  return router;
}

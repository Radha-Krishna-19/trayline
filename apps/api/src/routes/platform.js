import { Router } from 'express';
import { idParams, orgStatusQuerySchema } from '@trayline/shared';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/requireRole.js';

/** /api/v1/platform: only platform admins (approve, suspend, reactivate orgs). */
export function createPlatformRouter({ env, orgs }) {
  const router = Router();
  router.use(authenticate(env), requireRole('platform_admin'));

  router.get('/orgs', validate({ query: orgStatusQuerySchema }), async (req, res) => {
    res.json({ orgs: await orgs.list(req.valid.query) });
  });

  const transition = (status) => async (req, res) => {
    res.json({ org: await orgs.setStatus(req.valid.params.id, status) });
  };
  router.post('/orgs/:id/approve', validate({ params: idParams }), transition('active'));
  router.post('/orgs/:id/suspend', validate({ params: idParams }), transition('suspended'));
  router.post('/orgs/:id/reactivate', validate({ params: idParams }), transition('active'));

  return router;
}

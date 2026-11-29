import { Router } from 'express';
import { idParams, vendorCreateSchema, vendorUpdateSchema } from '@trayline/shared';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/requireRole.js';

/** /api/v1/vendors: the kitchens and stalls of the logged-in user's org. */
export function createVendorRouter({ env, vendors }) {
  const router = Router();
  router.use(authenticate(env));

  router.get('/', async (req, res) => {
    res.json({ vendors: await vendors.list(req.user) });
  });

  router.get('/:id', validate({ params: idParams }), async (req, res) => {
    res.json({ vendor: await vendors.get(req.user, req.valid.params.id) });
  });

  router.post(
    '/',
    requireRole('org_admin'),
    validate({ body: vendorCreateSchema }),
    async (req, res) => {
      res.status(201).json({ vendor: await vendors.create(req.user, req.valid.body) });
    },
  );

  router.patch(
    '/:id',
    requireRole('org_admin', 'vendor_manager'),
    validate({ params: idParams, body: vendorUpdateSchema }),
    async (req, res) => {
      res.json({ vendor: await vendors.update(req.user, req.valid.params.id, req.valid.body) });
    },
  );

  // Pause / resume NEW orders. Kitchen staff can do this too (SPEC §3).
  const pauseRoles = requireRole('org_admin', 'vendor_manager', 'kitchen_staff');
  router.post('/:id/pause', pauseRoles, validate({ params: idParams }), async (req, res) => {
    res.json({ vendor: await vendors.setPaused(req.user, req.valid.params.id, true) });
  });
  router.post('/:id/resume', pauseRoles, validate({ params: idParams }), async (req, res) => {
    res.json({ vendor: await vendors.setPaused(req.user, req.valid.params.id, false) });
  });

  return router;
}

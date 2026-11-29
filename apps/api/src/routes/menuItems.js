import { Router } from 'express';
import {
  idParams,
  menuItemCreateSchema,
  menuItemUpdateSchema,
  menuListQuerySchema,
  stockAdjustSchema,
  stockToggleSchema,
} from '@trayline/shared';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/requireRole.js';

/** /api/v1/menu-items */
export function createMenuRouter({ env, menu }) {
  const router = Router();
  router.use(authenticate(env));
  const managers = requireRole('org_admin', 'vendor_manager');
  const kitchen = requireRole('org_admin', 'vendor_manager', 'kitchen_staff');

  router.get('/', validate({ query: menuListQuerySchema }), async (req, res) => {
    res.json({ items: await menu.listForVendor(req.user, req.valid.query.vendorId) });
  });

  router.post('/', managers, validate({ body: menuItemCreateSchema }), async (req, res) => {
    res.status(201).json({ item: await menu.create(req.user, req.valid.body) });
  });

  router.patch(
    '/:id',
    managers,
    validate({ params: idParams, body: menuItemUpdateSchema }),
    async (req, res) => {
      res.json({ item: await menu.update(req.user, req.valid.params.id, req.valid.body) });
    },
  );

  router.delete('/:id', managers, validate({ params: idParams }), async (req, res) => {
    await menu.remove(req.user, req.valid.params.id);
    res.status(204).end();
  });

  router.post(
    '/:id/availability',
    kitchen,
    validate({ params: idParams, body: stockToggleSchema }),
    async (req, res) => {
      const { isAvailable } = req.valid.body;
      res.json({ item: await menu.setAvailability(req.user, req.valid.params.id, isAvailable) });
    },
  );

  router.post(
    '/:id/stock',
    kitchen,
    validate({ params: idParams, body: stockAdjustSchema }),
    async (req, res) => {
      const { stockLeft } = req.valid.body;
      res.json({ item: await menu.setStockLeft(req.user, req.valid.params.id, stockLeft) });
    },
  );

  return router;
}

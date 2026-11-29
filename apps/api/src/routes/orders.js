import { Router } from 'express';
import {
  cancelOrderSchema,
  checkoutSchema,
  collectOverrideSchema,
  idParams,
  idempotencyKeySchema,
  kitchenStatusSchema,
  orderListQuerySchema,
  otpVerifySchema,
  slotsQuerySchema,
} from '@trayline/shared';
import { AppError } from '../lib/AppError.js';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/requireRole.js';

/** /api/v1/orders */
export function createOrderRouter({ env, checkout, orders }) {
  const router = Router();
  router.use(authenticate(env));
  const kitchen = requireRole('org_admin', 'vendor_manager', 'kitchen_staff');

  router.get('/slots', validate({ query: slotsQuerySchema }), async (req, res) => {
    res.json(await checkout.slots(req.user, req.valid.query.vendorId));
  });

  // Price + check the cart without ordering (shown before "Confirm").
  router.post('/quote', validate({ body: checkoutSchema }), async (req, res) => {
    res.json(await checkout.quote(req.user, req.valid.body));
  });

  router.post('/checkout', validate({ body: checkoutSchema }), async (req, res) => {
    const key = idempotencyKeySchema.safeParse(req.get('idempotency-key'));
    if (!key.success) {
      throw new AppError({
        status: 400,
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Send an Idempotency-Key header (one random key per checkout)',
      });
    }
    const { orders: placed, replayed } = await checkout.checkout(
      req.user,
      req.valid.body,
      key.data,
    );
    // 201 the first time; 200 when it's a safe replay of the same checkout.
    res
      .status(replayed ? 200 : 201)
      .json({ orders: placed.map((o) => orders.view(o, req.user)), replayed });
  });

  router.get('/mine', async (req, res) => {
    res.json({ orders: await orders.mine(req.user) });
  });

  router.get('/', kitchen, validate({ query: orderListQuerySchema }), async (req, res) => {
    res.json({ orders: await orders.list(req.user, req.valid.query) });
  });

  router.get('/:id', validate({ params: idParams }), async (req, res) => {
    res.json({ order: await orders.get(req.user, req.valid.params.id) });
  });

  router.post(
    '/:id/status',
    kitchen,
    validate({ params: idParams, body: kitchenStatusSchema }),
    async (req, res) => {
      res.json({
        order: await orders.advance(req.user, req.valid.params.id, req.valid.body.status),
      });
    },
  );

  router.post('/:id/undo', kitchen, validate({ params: idParams }), async (req, res) => {
    res.json({ order: await orders.undo(req.user, req.valid.params.id) });
  });

  router.post(
    '/:id/cancel',
    validate({ params: idParams, body: cancelOrderSchema }),
    async (req, res) => {
      res.json({ order: await orders.cancel(req.user, req.valid.params.id, req.valid.body) });
    },
  );

  router.post(
    '/:id/collect',
    kitchen,
    validate({ params: idParams, body: otpVerifySchema }),
    async (req, res) => {
      res.json({ order: await orders.collect(req.user, req.valid.params.id, req.valid.body) });
    },
  );

  router.post(
    '/:id/collect-override',
    kitchen,
    validate({ params: idParams, body: collectOverrideSchema }),
    async (req, res) => {
      res.json({
        order: await orders.collectOverride(req.user, req.valid.params.id, req.valid.body),
      });
    },
  );

  return router;
}

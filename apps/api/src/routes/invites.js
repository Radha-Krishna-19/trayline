import { Router } from 'express';
import { idParams, inviteAcceptSchema, inviteCreateSchema } from '@trayline/shared';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/requireRole.js';

/** /api/v1/invites */
export function createInviteRouter({ env, invites, strict }) {
  const router = Router();

  // Public: the person accepting isn't logged in yet.
  router.post('/accept', strict, validate({ body: inviteAcceptSchema }), async (req, res) => {
    const result = await invites.accept(req.valid.body);
    res.status(201).json({ ...result, message: 'Account created. You can sign in now.' });
  });

  const staff = [authenticate(env), requireRole('org_admin', 'vendor_manager')];

  router.post('/', strict, ...staff, validate({ body: inviteCreateSchema }), async (req, res) => {
    // The link is returned ONCE (only its hash is stored), so the admin can copy or share it.
    res.status(201).json(await invites.create(req.user, req.valid.body));
  });

  router.get('/', ...staff, async (req, res) => {
    res.json({ invites: await invites.list(req.user) });
  });

  router.delete('/:id', ...staff, validate({ params: idParams }), async (req, res) => {
    await invites.revoke(req.user, req.valid.params.id);
    res.status(204).end();
  });

  return router;
}

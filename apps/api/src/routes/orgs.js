import { Router } from 'express';
import { orgApplicationSchema, orgUpdateSchema } from '@trayline/shared';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/requireRole.js';

/**
 * /api/v1/orgs/apply → public: an organisation applies (stays pending)
 * /api/v1/org        → the logged-in admin's OWN org settings
 */
export function createOrgRouters({ env, orgs, strict }) {
  const applyRouter = Router();
  applyRouter.post('/apply', strict, validate({ body: orgApplicationSchema }), async (req, res) => {
    const org = await orgs.apply(req.valid.body);
    res.status(201).json({
      org,
      message: 'Application received. Verify your email; we will notify you when it is approved.',
    });
  });

  const ownRouter = Router();
  ownRouter.use(authenticate(env), requireRole('org_admin'));
  ownRouter.get('/', async (req, res) => {
    res.json({ org: await orgs.getOwn(req.orgId) });
  });
  ownRouter.patch('/', validate({ body: orgUpdateSchema }), async (req, res) => {
    res.json({ org: await orgs.updateOwn(req.orgId, req.valid.body) });
  });

  return { applyRouter, ownRouter };
}

import { Router } from 'express';
import {
  idParams,
  patientPassCreateSchema,
  patientPassListQuerySchema,
  patientPassUpdateSchema,
} from '@trayline/shared';
import { validate } from '../middleware/validate.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireRole } from '../middleware/requireRole.js';

/** /api/v1/patient-passes: the ward desk (front_desk) and org admins of a hospital. */
export function createPatientPassRouter({ env, passes }) {
  const router = Router();
  router.use(authenticate(env), requireRole('front_desk', 'org_admin'));

  router.post('/', validate({ body: patientPassCreateSchema }), async (req, res) => {
    // The link is returned ONCE: the desk prints it as a QR on the bed card.
    res.status(201).json(await passes.create(req.user, req.valid.body));
  });

  router.get('/', validate({ query: patientPassListQuerySchema }), async (req, res) => {
    res.json({ passes: await passes.list(req.user, req.valid.query) });
  });

  router.patch(
    '/:id',
    validate({ params: idParams, body: patientPassUpdateSchema }),
    async (req, res) => {
      res.json({ pass: await passes.update(req.user, req.valid.params.id, req.valid.body) });
    },
  );

  router.post('/:id/reissue', validate({ params: idParams }), async (req, res) => {
    res.json(await passes.reissue(req.user, req.valid.params.id));
  });

  router.post('/:id/end', validate({ params: idParams }), async (req, res) => {
    await passes.end(req.user, req.valid.params.id);
    res.status(204).end();
  });

  return router;
}

import { Router } from 'express';

// GET /api/v1/health: used by Render and uptime monitors to check the API is alive.
// Deliberately returns nothing sensitive (no version, env or DB details).
export const healthRouter = Router();

healthRouter.get('/', (_req, res) => {
  res.json({ status: 'ok' });
});

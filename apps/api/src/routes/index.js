import { Router } from 'express';
import { healthRouter } from './health.js';

// All v1 routes are mounted here, under /api/v1 (see app.js).
// Versioning the URL lets a future /api/v2 change things without breaking old clients.
export const apiRouter = Router();

apiRouter.use('/health', healthRouter);

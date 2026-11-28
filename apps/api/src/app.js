import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { pinoHttp } from 'pino-http';

import { AppError } from './lib/AppError.js';
import { requestId } from './middleware/requestId.js';
import { rejectMongoOperators } from './middleware/rejectMongoOperators.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import { apiRouter } from './routes/index.js';

/**
 * Build the Express app WITHOUT starting a server.
 * Tests import this and send requests straight to it (no real port needed).
 *
 * Middleware runs top to bottom, in this exact order: order matters.
 *
 * @param {object} deps
 * @param {ReturnType<import('./config/env.js').loadEnv>} deps.env
 * @param {import('pino').Logger} deps.logger
 * @param {{ windowMs?: number, limit?: number }} [deps.rateLimitOptions]
 */
export function createApp({ env, logger, rateLimitOptions = {} }) {
  const app = express();

  // Behind Render's proxy, read the real client IP from X-Forwarded-For (for rate limiting).
  app.set('trust proxy', env.TRUST_PROXY);

  // 1. Tag the request with an ID, then log it (the log line includes the ID).
  app.use(requestId());
  app.use(pinoHttp({ logger, genReqId: (req) => req.id }));

  // 2. Security headers. This API only ever returns JSON, so the CSP can block everything.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { 'default-src': ["'none'"], 'frame-ancestors': ["'none'"] },
      },
    }),
  );

  // 3. CORS: only browser origins on the allowlist may call us with cookies.
  app.use(
    cors({
      origin: (origin, callback) => {
        // No Origin header = not a browser cross-site call (curl, server-to-server).
        callback(null, !origin || env.CORS_ORIGINS.includes(origin));
      },
      credentials: true,
    }),
  );

  // 4. Parse JSON bodies, max 100 kb (stops huge-payload abuse).
  app.use(express.json({ limit: '100kb' }));

  // 5. Block NoSQL-injection keys like "$ne" anywhere in the input.
  app.use(rejectMongoOperators);

  // 6. General rate limit for the whole API. Stricter limits on login/OTP come in Phase 4.
  app.use(
    '/api',
    rateLimit({
      windowMs: rateLimitOptions.windowMs ?? 15 * 60 * 1000, // 15 minutes
      limit: rateLimitOptions.limit ?? 300, // requests per IP per window
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, _res, next) =>
        next(new AppError({ status: 429, code: 'RATE_LIMITED', message: 'Too many requests' })),
    }),
  );

  // 7. Routes.
  app.use('/api/v1', apiRouter);

  // 8. Nothing matched → 404. Then the error handler, which must be LAST.
  app.use(notFound);
  app.use(errorHandler(env));

  return app;
}

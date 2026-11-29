import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { pinoHttp } from 'pino-http';
import cookieParser from 'cookie-parser';

import { AppError } from './lib/AppError.js';
import { requestId } from './middleware/requestId.js';
import { originCheck } from './middleware/originCheck.js';
import { rejectMongoOperators } from './middleware/rejectMongoOperators.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createApiRouter } from './routes/index.js';
import { createMailer } from './lib/mailer.js';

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
 * @param {{ auth?: number, refresh?: number }} [deps.authLimits] stricter limits on auth routes
 * @param {{ send: Function }} [deps.mailer] defaults to the right mailer for NODE_ENV
 */
export function createApp({
  env,
  logger,
  rateLimitOptions = {},
  authLimits,
  mailer = createMailer(env, logger),
  clock, // tests pass a fixed clock; production uses the real time
  realtime, // live updates (see realtime/index.js); optional in tests
}) {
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

  // 4. CSRF: requests that change something must come from one of our own origins.
  //    Runs before the body is even read, so forged requests are cheap to reject.
  app.use(originCheck(env));

  // 5. Read cookies (login tokens), then JSON bodies, max 100 kb (stops huge-payload abuse).
  app.use(cookieParser());
  app.use(express.json({ limit: '100kb' }));

  // 6. Block NoSQL-injection keys like "$ne" anywhere in the input.
  app.use(rejectMongoOperators);

  // 7. General rate limit for the whole API. Stricter limits on login/register live in routes/auth.js.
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

  // 8. Routes.
  app.use('/api/v1', createApiRouter({ env, logger, mailer, limits: authLimits, clock, realtime }));

  // 9. Nothing matched → 404. Then the error handler, which must be LAST.
  app.use(notFound);
  app.use(errorHandler(env));

  return app;
}

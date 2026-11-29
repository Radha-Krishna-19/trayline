import { rateLimit } from 'express-rate-limit';
import { AppError } from '../lib/AppError.js';

/**
 * A strict per-IP limiter for sensitive routes (login, sign-up, invites, resets).
 * @param {number} limit requests per IP per 15 minutes
 */
export function strictLimiter(limit) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(
        new AppError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many attempts, try later',
        }),
      ),
  });
}

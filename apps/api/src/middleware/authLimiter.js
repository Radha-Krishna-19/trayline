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

/**
 * Per-ACCOUNT limiter (runs after validate()). An IP limit alone can't stop a
 * botnet: 1,000 IPs × 10 guesses each = 10,000 guesses at one account. This
 * counts attempts per org + email, whichever IP they come from.
 *
 * Trade-off: an attacker can lock a real user out of password login for up to
 * 15 minutes. Accepted (and common): a temporary lockout beats a stolen account.
 *
 * @param {number} limit attempts per account per 15 minutes
 * @param {{ onlyFailures?: boolean }} [options] count only failed attempts (login)
 */
export function accountLimiter(limit, { onlyFailures = false } = {}) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: onlyFailures,
    keyGenerator: (req) => `${req.valid.body.orgSlug}:${req.valid.body.email}`,
    handler: (_req, _res, next) =>
      next(
        new AppError({
          status: 429,
          code: 'ACCOUNT_RATE_LIMITED',
          message: 'Too many attempts for this account. Try again in 15 minutes.',
        }),
      ),
  });
}

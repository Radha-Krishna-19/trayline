import { EmailToken } from '../models/index.js';
import { hashToken, newRefreshToken as newRandomToken } from '../lib/tokens.js';

export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes: a reset link is a key to the account

/**
 * Create a one-time link token. Any older unused token for the same user and
 * purpose is killed first, so only the NEWEST email's link works.
 * @returns {Promise<string>} the raw token (goes in the email; only its hash is stored)
 */
export async function issueEmailToken({ user, purpose, ttlMs, now }) {
  await EmailToken.updateMany(
    { userId: user._id, purpose, usedAt: null },
    { $set: { usedAt: now } },
  );
  const token = newRandomToken();
  await EmailToken.create({
    userId: user._id,
    orgId: user.orgId,
    purpose,
    tokenHash: hashToken(token),
    expiresAt: new Date(now.getTime() + ttlMs),
  });
  return token;
}

/** Look at a token WITHOUT using it up (e.g. to check the new password first). */
export function peekEmailToken(token, purpose, now) {
  return EmailToken.findOne({
    tokenHash: hashToken(token),
    purpose,
    usedAt: null,
    expiresAt: { $gt: now },
  });
}

/**
 * Use a token. Atomic: if two requests race with the same link, exactly one
 * wins and the other gets null.
 * @returns {Promise<import('mongoose').Document | null>}
 */
export function consumeEmailToken(token, purpose, now) {
  return EmailToken.findOneAndUpdate(
    { tokenHash: hashToken(token), purpose, usedAt: null, expiresAt: { $gt: now } },
    { $set: { usedAt: now } },
  );
}

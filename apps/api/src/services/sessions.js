import { RefreshToken } from '../models/index.js';

/**
 * End every login session of one or more users (all devices).
 * Their access tokens die within 15 min anyway, and authenticate() re-checks
 * status on every request, so disabled users are out immediately.
 * @param {import('mongoose').Types.ObjectId | import('mongoose').Types.ObjectId[]} userIds
 * @param {'logout' | 'disabled' | 'reuse'} reason
 */
export async function revokeSessions(userIds, reason, now = new Date()) {
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  if (ids.length === 0) return;
  await RefreshToken.updateMany(
    { userId: { $in: ids }, revokedAt: null },
    { $set: { revokedAt: now, revokedReason: reason } },
  );
}

/** End every session of everyone in an org (org suspended). */
export async function revokeOrgSessions(orgId, now = new Date()) {
  await RefreshToken.updateMany(
    { orgId, revokedAt: null },
    { $set: { revokedAt: now, revokedReason: 'disabled' } },
  );
}

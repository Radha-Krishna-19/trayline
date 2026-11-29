import { RefreshToken } from '../models/index.js';

// A login session = one refresh-token "family". Its id is inside every access token
// (`sid`), so ending the family also ends access tokens that were already issued.
const ENDED = ['logout', 'reuse', 'disabled'];

/**
 * End sessions for good. "rotated" tokens are marked too: while a refresh is halfway
 * (old token rotated, new one not saved yet) they are the family's only records.
 */
function endSessions(filter, reason, now) {
  return RefreshToken.updateMany(
    { ...filter, $or: [{ revokedAt: null }, { revokedReason: 'rotated' }] },
    { $set: { revokedAt: now, revokedReason: reason } },
  );
}

export const endFamily = (family, reason, now = new Date()) => endSessions({ family }, reason, now);

/** Every session of one or more users, on all devices. */
export async function revokeSessions(userIds, reason, now = new Date()) {
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  if (ids.length > 0) await endSessions({ userId: { $in: ids } }, reason, now);
}

/** Every session of everyone in an org (org suspended). */
export const revokeOrgSessions = (orgId, now = new Date()) =>
  endSessions({ orgId }, 'disabled', now);

/** Was this session ended? Checked on every request and by live connections. */
export async function isSessionEnded(family) {
  return Boolean(await RefreshToken.exists({ family, revokedReason: { $in: ENDED } }));
}

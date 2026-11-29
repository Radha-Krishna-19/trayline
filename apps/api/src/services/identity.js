import mongoose from 'mongoose';
import { Org, User } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { verifyAccessToken, TokenError } from '../lib/tokens.js';
import { hasActivePatientPass } from './patientPassService.js';
import { isSessionEnded } from './sessions.js';

const refuse = (code = 'UNAUTHENTICATED', message = 'Please sign in') =>
  new AppError({ status: 401, code, message });

/**
 * Access token → the current user. The ONE place that decides who someone is, shared
 * by HTTP requests and live connections so the two can never disagree.
 * @returns {Promise<{ user: object, expiresAt: Date }>}
 */
export async function identify(token, env) {
  if (!token) throw refuse();

  let claims;
  try {
    claims = await verifyAccessToken(token, env.JWT_ACCESS_SECRET);
  } catch (err) {
    if (!(err instanceof TokenError)) throw err;
    throw refuse(err.code, err.code === 'TOKEN_EXPIRED' ? 'Session expired' : 'Please sign in');
  }

  const { userId, orgId, sessionId, expiresAt } = claims;
  if (!mongoose.isValidObjectId(userId) || !mongoose.isValidObjectId(orgId)) throw refuse();

  const [user, org, ended] = await Promise.all([
    User.findOne({ _id: userId, orgId }).lean(),
    Org.findById(orgId).lean(),
    isSessionEnded(sessionId),
  ]);
  if (ended || user?.status !== 'active' || org?.status !== 'active') throw refuse();
  if (user.kind === 'patient' && !(await hasActivePatientPass(user))) throw refuse();

  return {
    expiresAt,
    user: {
      id: user._id,
      orgId: user.orgId,
      role: user.role,
      vendorId: user.vendorId ?? null,
      kind: user.kind,
      emailVerified: user.emailVerified,
    },
  };
}

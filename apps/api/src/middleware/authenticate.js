import mongoose from 'mongoose';
import { AppError } from '../lib/AppError.js';
import { ACCESS_COOKIE } from '../lib/authCookies.js';
import { verifyAccessToken, TokenError } from '../lib/tokens.js';
import { Org, User } from '../models/index.js';
import { hasActivePatientPass } from '../services/patientPassService.js';

/**
 * Who is calling? Reads the access-token cookie, verifies it, then RELOADS the
 * user and org from the database on every request, so:
 *   - a disabled user / suspended org is locked out immediately (not in 15 min)
 *   - a role change applies on the next request
 *
 * Sets:
 *   req.user  = { id, orgId, role, vendorId, kind, emailVerified }
 *   req.orgId = the ONLY trusted source of orgId for tenant queries (SPEC §2)
 *
 * @param {{ JWT_ACCESS_SECRET: string }} env
 */
export function authenticate(env) {
  return async (req, _res, next) => {
    const token = req.cookies?.[ACCESS_COOKIE];
    if (!token) {
      throw new AppError({ status: 401, code: 'UNAUTHENTICATED', message: 'Please sign in' });
    }

    let claims;
    try {
      claims = await verifyAccessToken(token, env.JWT_ACCESS_SECRET);
    } catch (err) {
      if (!(err instanceof TokenError)) throw err;
      // TOKEN_EXPIRED tells the web app: "call /auth/refresh, then retry".
      throw new AppError({
        status: 401,
        code: err.code,
        message: err.code === 'TOKEN_EXPIRED' ? 'Session expired' : 'Please sign in',
      });
    }

    const { userId, orgId } = claims;
    const unauthenticated = () =>
      new AppError({ status: 401, code: 'UNAUTHENTICATED', message: 'Please sign in' });
    if (!mongoose.isValidObjectId(userId) || !mongoose.isValidObjectId(orgId)) {
      throw unauthenticated();
    }

    const [user, org] = await Promise.all([
      User.findOne({ _id: userId, orgId }).lean(),
      Org.findById(orgId).lean(),
    ]);
    if (!user || user.status !== 'active' || org?.status !== 'active') throw unauthenticated();
    // Patients: locked out the moment their pass ends or the discharge time passes.
    if (user.kind === 'patient' && !(await hasActivePatientPass(user))) throw unauthenticated();

    req.orgId = user.orgId;
    req.user = {
      id: user._id,
      orgId: user.orgId,
      role: user.role,
      vendorId: user.vendorId ?? null,
      kind: user.kind,
      emailVerified: user.emailVerified,
    };
    next();
  };
}

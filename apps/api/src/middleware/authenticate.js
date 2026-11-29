import { ACCESS_COOKIE } from '../lib/authCookies.js';
import { identify } from '../services/identity.js';

/**
 * Sets req.user, and req.orgId: the ONLY trusted source of orgId for tenant queries.
 * The user is reloaded on every request, so disabling or signing out works immediately.
 */
export function authenticate(env) {
  return async (req, _res, next) => {
    const { user } = await identify(req.cookies?.[ACCESS_COOKIE], env);
    req.user = user;
    req.orgId = user.orgId;
    next();
  };
}

import { AppError } from '../lib/AppError.js';

/**
 * Allow only the listed roles through. Must run AFTER authenticate().
 *
 *   router.patch('/vendors/:id', authenticate(env), requireRole('org_admin', 'vendor_manager'), …)
 *
 * 403 here (not 404): the user is inside the right org and the route exists;
 * they just aren't allowed. Cross-ORG access is different: it returns 404,
 * because the tenant-filtered query simply finds nothing.
 *
 * @param {...string} roles
 */
export function requireRole(...roles) {
  if (roles.length === 0) throw new Error('requireRole() needs at least one role');
  return (req, _res, next) => {
    if (!req.user) {
      throw new Error('requireRole() used without authenticate() before it');
    }
    if (!roles.includes(req.user.role)) {
      throw new AppError({ status: 403, code: 'FORBIDDEN', message: "You can't do that" });
    }
    next();
  };
}

import { z } from 'zod';
import { LIMITS } from '../constants.js';
import { email, name, slug } from './common.js';

export const password = z.string().min(LIMITS.PASSWORD_MIN).max(LIMITS.PASSWORD_MAX);

/**
 * Sign-up. Note what is NOT here: role, orgId, emailVerified. Those are decided
 * by the server (from the email domain or an invite), never by the client.
 */
export const registerSchema = z.strictObject({
  orgSlug: slug,
  name,
  email,
  password,
});

/** Login is per org, because the same email can exist in two orgs (SPEC §5). */
export const loginSchema = z.strictObject({
  orgSlug: slug,
  email,
  password: z.string().min(1).max(LIMITS.PASSWORD_MAX), // don't reveal rules at login
});

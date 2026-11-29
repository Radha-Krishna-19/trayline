import { z } from 'zod';
import { LIMITS } from '../constants.js';
import { email, linkToken, name, slug } from './common.js';

/**
 * New passwords. bcrypt only reads the first 72 BYTES (not characters: "₹" is 3 bytes),
 * so anything longer would be silently cut off. Reject it instead.
 */
export const password = z
  .string()
  .min(LIMITS.PASSWORD_MIN)
  .max(LIMITS.PASSWORD_MAX)
  .refine((p) => new TextEncoder().encode(p).length <= LIMITS.PASSWORD_MAX_BYTES, {
    message: `Password is too long (max ${LIMITS.PASSWORD_MAX_BYTES} bytes)`,
  });

/**
 * Sign-up. Note what is NOT here: role, orgId, emailVerified. Those are decided
 * by the server (from the email domain or an invite), never by the client.
 */
export const registerSchema = z.strictObject({
  orgSlug: slug,
  name,
  email,
  password,
  // DPDP Act: sign-up needs explicit consent to the privacy notice (a ticked box, not pre-ticked).
  acceptPrivacy: z.literal(true, { message: 'You must accept the privacy notice' }),
});

export const verifyEmailSchema = z.strictObject({ token: linkToken });

/** Always answered the same way, whether or not the account exists. */
export const forgotPasswordSchema = z.strictObject({ orgSlug: slug, email });

export const resetPasswordSchema = z.strictObject({ token: linkToken, password });

/** Deleting an account needs the password again, so a borrowed phone can't do it. */
export const deleteAccountSchema = z.strictObject({
  password: z.string().min(1).max(LIMITS.PASSWORD_MAX),
  confirm: z.literal('DELETE', { message: 'Type DELETE to confirm' }),
});

/** Login is per org, because the same email can exist in two orgs (SPEC §5). */
export const loginSchema = z.strictObject({
  orgSlug: slug,
  email,
  password: z.string().min(1).max(LIMITS.PASSWORD_MAX), // don't reveal rules at login
});

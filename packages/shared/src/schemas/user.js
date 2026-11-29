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
  // DPDP Act: sign-up needs explicit consent to the privacy notice (a ticked box, not pre-ticked).
  acceptPrivacy: z.literal(true, { message: 'You must accept the privacy notice' }),
});

/** A one-time token from an email link: 32 random bytes, base64url = 43 characters. */
const emailLinkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid or expired link');

export const verifyEmailSchema = z.strictObject({ token: emailLinkToken });

/** Always answered the same way, whether or not the account exists. */
export const forgotPasswordSchema = z.strictObject({ orgSlug: slug, email });

export const resetPasswordSchema = z.strictObject({ token: emailLinkToken, password });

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

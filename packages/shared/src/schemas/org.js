import { z } from 'zod';
import { ORG_TYPES, PUBLIC_EMAIL_DOMAINS } from '../constants.js';
import { name, slug, updateSchemaFrom } from './common.js';

/**
 * An email domain like "cb.students.amrita.edu" (no "@", no protocol).
 * Matching is EXACT: allowing "amrita.edu" does not allow "cb.students.amrita.edu".
 * Public providers (gmail.com…) are refused, or anyone could join as a member.
 */
const emailDomain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/, 'Invalid domain')
  .refine((d) => !PUBLIC_EMAIL_DOMAINS.includes(d), {
    message: 'Public email providers cannot be an organisation domain',
  });

/** IANA timezone name, checked against the runtime's own list (e.g. "Asia/Kolkata"). */
const timezone = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Unknown timezone');

/** Slugs that would clash with app routes or impersonate the platform. */
export const RESERVED_SLUGS = Object.freeze([
  'platform',
  'admin',
  'api',
  'app',
  'www',
  'trayline',
  'o',
  'p',
  'join',
]);

export const orgCreateSchema = z.strictObject({
  name,
  slug: slug.refine((s) => !RESERVED_SLUGS.includes(s), 'This name is reserved'),
  type: z.enum(ORG_TYPES),
  timezone: timezone.default('Asia/Kolkata'),
  allowedEmailDomains: z.array(emailDomain).max(10).default([]),
  // Defaults depend on type (see OPEN_SIGNUP_TYPES / hospital privacy); the API fills them in.
  openSignup: z.boolean().optional(),
  publicBrowsing: z.boolean().optional(),
});

/** Updating an org: every field optional, but slug and type can't change after creation. */
export const orgUpdateSchema = updateSchemaFrom(orgCreateSchema, ['slug', 'type']);

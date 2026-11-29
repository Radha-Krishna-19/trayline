import { z } from 'zod';
import { ORG_TYPES } from '../constants.js';
import { name, slug } from './common.js';

/** An email domain like "cb.students.amrita.edu" (no "@", no protocol). */
const emailDomain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/, 'Invalid domain');

/** IANA timezone name, checked against the runtime's own list (e.g. "Asia/Kolkata"). */
const timezone = z.string().refine((tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Unknown timezone');

export const orgCreateSchema = z.strictObject({
  name,
  slug,
  type: z.enum(ORG_TYPES),
  timezone: timezone.default('Asia/Kolkata'),
  allowedEmailDomains: z.array(emailDomain).max(10).default([]),
  publicBrowsing: z.boolean().optional(), // default depends on type (hospital → off), set by the API
});

/** Updating an org: every field optional, but slug and type can't change after creation. */
export const orgUpdateSchema = orgCreateSchema.omit({ slug: true, type: true }).partial();

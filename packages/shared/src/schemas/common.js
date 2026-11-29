import { z } from 'zod';
import { LIMITS } from '../constants.js';

// Small reusable building blocks for the entity schemas.

/** A MongoDB ObjectId as a 24-character hex string. */
export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

/** URL-safe name: lowercase letters, digits and single hyphens, e.g. "dosa-corner". */
export const slug = z
  .string()
  .min(2)
  .max(60)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens');

/** Display names: trimmed, not empty, sensible length. */
export const name = z.string().trim().min(1).max(80);

/** Emails are trimmed and lowercased, so "Ravi@X.com" and "ravi@x.com" are the same user. */
export const email = z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(254));

/** Money is ALWAYS integer paise (₹60.00 = 6000), never a float. */
export const paise = z.number().int().min(0).max(LIMITS.MAX_PRICE_PAISE);

/** Time of day "HH:MM" in 24-hour format, e.g. "07:30". */
export const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');

/** Calendar date "YYYY-MM-DD", e.g. a holiday. */
export const calendarDate = z.iso.date();

/** Public https image URL. */
export const imageUrl = z.url({ protocol: /^https$/ }).max(500);

/** A one-time link token (email links, invites): 32 random bytes in base64url = 43 characters. */
export const linkToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Invalid or expired link');

/** Route params like /users/:id. */
export const idParams = z.strictObject({ id: objectId });

/**
 * Build a PATCH schema from a CREATE schema: every field optional, and NO defaults.
 * Why: `.partial()` keeps `.default()`s, so `PATCH { openSignup: true }` would
 * quietly reset every other defaulted field (e.g. wipe the email domains).
 * @param {z.ZodObject} createSchema
 * @param {string[]} [omit] fields that can never change after creation (e.g. slug)
 */
export function updateSchemaFrom(createSchema, omit = []) {
  const shape = {};
  for (const [key, field] of Object.entries(createSchema.shape)) {
    if (omit.includes(key)) continue;
    let f = field;
    while (f instanceof z.ZodDefault) f = f.unwrap(); // strip the default
    shape[key] = f.optional();
  }
  return z
    .strictObject(shape)
    .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
}

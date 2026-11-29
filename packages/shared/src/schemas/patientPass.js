import { z } from 'zod';
import { DIET_CODES } from '../constants.js';
import { linkToken, name } from './common.js';

const MAX_STAY_DAYS = 90;

/** Hospital patient ID (UHID / MRN): letters, digits, "/" and "-". */
const uhid = z
  .string()
  .trim()
  .min(1)
  .max(30)
  .regex(/^[A-Za-z0-9/-]+$/, 'Use letters, numbers, "/" or "-"');

const place = z.string().trim().min(1).max(20); // ward or bed label, e.g. "Ward 3", "12B"

/** Expected discharge: in the future, and at most 90 days away. */
const dischargeAt = z.iso
  .datetime({ offset: true })
  .transform((s) => new Date(s))
  .refine((d) => d.getTime() > Date.now(), 'Discharge must be in the future')
  .refine(
    (d) => d.getTime() < Date.now() + MAX_STAY_DAYS * 24 * 3600 * 1000,
    `Discharge must be within ${MAX_STAY_DAYS} days`,
  );

export const patientPassCreateSchema = z.strictObject({
  uhid,
  name,
  ward: place,
  bed: place,
  dietCode: z.enum(DIET_CODES), // chosen by the hospital's clinical staff
  dischargeAt,
});

/** Moving bed, changing diet, extending the stay. Ending the stay is POST /:id/end. */
export const patientPassUpdateSchema = z
  .strictObject({
    ward: place.optional(),
    bed: place.optional(),
    dietCode: z.enum(DIET_CODES).optional(),
    dischargeAt: dischargeAt.optional(),
  })
  .refine((u) => Object.keys(u).length > 0, { message: 'Nothing to update' });

export const patientPassListQuerySchema = z.strictObject({
  active: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
});

/** Scanning the QR on the bed card. */
export const patientPassLoginSchema = z.strictObject({ token: linkToken });

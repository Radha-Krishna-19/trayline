import { z } from 'zod';
import { calendarDate, imageUrl, name, slug, timeOfDay, updateSchemaFrom } from './common.js';

/**
 * One opening window. day: 0 = Sunday … 6 = Saturday (the day it OPENS).
 * If close < open, the window runs past midnight (e.g. 22:00 → 02:00 for a
 * 24-hour hospital canteen). Only open === close is rejected (a zero-length window).
 */
const openingHours = z
  .strictObject({
    day: z.number().int().min(0).max(6),
    open: timeOfDay,
    close: timeOfDay,
  })
  .refine((h) => h.close !== h.open, {
    message: 'open and close cannot be the same time',
    path: ['close'],
  });

export const vendorCreateSchema = z.strictObject({
  name,
  slug,
  description: z.string().trim().max(500).default(''),
  imageUrl: imageUrl.optional(),
  fssaiLicence: z
    .string()
    .regex(/^\d{14}$/, 'FSSAI licence numbers are 14 digits')
    .optional(),
  hours: z.array(openingHours).max(21).default([]), // up to 3 windows per day
  holidays: z.array(calendarDate).max(366).default([]),
  slotMinutes: z.number().int().min(5).max(60).default(10),
  slotCapacity: z.number().int().min(1).max(500).default(10),
  minLeadMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60)
    .default(15),
  isActive: z.boolean().default(true),
});

/** The slug can't change: it's printed in the vendor's QR code (/o/:org/v/:vendor). */
export const vendorUpdateSchema = updateSchemaFrom(vendorCreateSchema, ['slug']);

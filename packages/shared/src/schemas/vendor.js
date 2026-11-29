import { z } from 'zod';
import { calendarDate, imageUrl, name, slug, timeOfDay } from './common.js';

/** One opening window. day: 0 = Sunday … 6 = Saturday. Close must be after open. */
const openingHours = z
  .strictObject({
    day: z.number().int().min(0).max(6),
    open: timeOfDay,
    close: timeOfDay,
  })
  .refine((h) => h.close > h.open, { message: 'close must be after open', path: ['close'] });

export const vendorCreateSchema = z.strictObject({
  name,
  slug,
  description: z.string().trim().max(500).default(''),
  imageUrl: imageUrl.optional(),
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

export const vendorUpdateSchema = vendorCreateSchema.partial();

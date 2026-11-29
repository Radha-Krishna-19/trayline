import { z } from 'zod';
import { DIET_TAGS } from '../constants.js';
import { imageUrl, name, objectId, paise } from './common.js';

export const menuItemCreateSchema = z.strictObject({
  vendorId: objectId,
  name,
  description: z.string().trim().max(300).default(''),
  pricePaise: paise.min(1),
  imageUrl: imageUrl.optional(),
  category: z.string().trim().min(1).max(40),
  isVeg: z.boolean(),
  tags: z
    .array(z.enum(DIET_TAGS))
    .max(DIET_TAGS.length)
    .default([])
    .refine((t) => new Set(t).size === t.length, 'Duplicate tags'),
  dailyStock: z.number().int().min(0).max(10_000).nullable().default(null), // null = unlimited
  isAvailable: z.boolean().default(true),
});

/** vendorId can't change: an item never moves to another kitchen. */
export const menuItemUpdateSchema = menuItemCreateSchema.omit({ vendorId: true }).partial();

/** Kitchen staff may ONLY toggle availability (SPEC §3). */
export const stockToggleSchema = z.strictObject({ isAvailable: z.boolean() });

import { z } from 'zod';
import { LIMITS, ORDER_STATUS, PAYMENT_METHODS } from '../constants.js';
import { objectId } from './common.js';

/**
 * What the client sends: only WHICH items and HOW MANY.
 * Never prices or totals. The server looks up current prices itself, so a
 * customer can't send "pricePaise: 1" and get a ₹0.01 biryani.
 */
const cartLine = z.strictObject({
  menuItemId: objectId,
  qty: z.number().int().min(1).max(LIMITS.MAX_ITEM_QTY),
});

const vendorOrder = z.strictObject({
  vendorId: objectId,
  slotStart: z.iso.datetime({ offset: true }), // e.g. "2026-12-01T12:30:00+05:30"
  items: z
    .array(cartLine)
    .min(1)
    .max(LIMITS.MAX_ITEMS_PER_ORDER)
    .refine((lines) => new Set(lines.map((l) => l.menuItemId)).size === lines.length, {
      message: 'Each item may appear only once; use qty instead',
    }),
  // e.g. "less spicy". Plain text, shown escaped in the kitchen screen.
  note: z.string().trim().max(140).optional(),
});

/** Checkout of a cart that may span several vendors → one order per vendor (SPEC §4.4). */
export const checkoutSchema = z.strictObject({
  orders: z
    .array(vendorOrder)
    .min(1)
    .max(10)
    .refine((o) => new Set(o.map((x) => x.vendorId)).size === o.length, {
      message: 'One entry per vendor',
    }),
  paymentMethod: z.enum(PAYMENT_METHODS),
});

/** Staff/customer asks to move an order to a new status. Whether it's ALLOWED is Phase 6. */
export const orderStatusUpdateSchema = z.strictObject({
  status: z.enum(Object.values(ORDER_STATUS)),
});

/** Pickup OTP: exactly 4 digits, kept as a string so "0042" keeps its zeros. */
export const otpVerifySchema = z.strictObject({
  otp: z.string().regex(/^\d{4}$/, 'OTP is 4 digits'),
});

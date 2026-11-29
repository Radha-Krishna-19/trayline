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
  // Ward staff ordering for a hospital patient (bed-bound): the patient's user id.
  forPatientId: objectId.optional(),
});

/** Staff/customer asks to move an order to a new status. Whether it's ALLOWED is Phase 6. */
export const orderStatusUpdateSchema = z.strictObject({
  status: z.enum(Object.values(ORDER_STATUS)),
});

/** Pickup OTP: exactly 4 digits, kept as a string so "0042" keeps its zeros. */
export const otpVerifySchema = z.strictObject({
  otp: z.string().regex(/^\d{4}$/, 'OTP is 4 digits'),
});

/** Header `Idempotency-Key`: the client makes one random key per checkout attempt. */
export const idempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, 'Idempotency-Key must be 8-64 letters, digits, - or _');

export const slotsQuerySchema = z.strictObject({ vendorId: objectId });

/** Kitchen moves an order forward: PREPARING or READY (COLLECTED needs the OTP). */
export const kitchenStatusSchema = z.strictObject({
  status: z.enum([ORDER_STATUS.PREPARING, ORDER_STATUS.READY]),
});

export const cancelOrderSchema = z.strictObject({
  reason: z.string().trim().min(3).max(200).optional(),
});

/** Staff hand over without the OTP (customer's phone died): a reason is REQUIRED (audit). */
export const collectOverrideSchema = z.strictObject({
  reason: z.string().trim().min(5).max(200),
});

export const orderListQuerySchema = z.strictObject({
  status: z.enum(Object.values(ORDER_STATUS)).optional(),
  vendorId: objectId.optional(),
});

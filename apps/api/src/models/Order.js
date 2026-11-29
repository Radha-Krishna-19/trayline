import mongoose from 'mongoose';
import { ORDER_STATUS, PAYMENT_METHODS, PAYMENT_STATUS } from '@trayline/shared';
import { tenantPlugin } from '../db/tenantPlugin.js';

const integer = { validator: Number.isInteger, message: '{PATH} must be a whole number' };

// SNAPSHOT of the item at order time. If the canteen raises the dosa price
// tomorrow, yesterday's order still shows (and charged) yesterday's price.
const orderItemSchema = new mongoose.Schema(
  {
    menuItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'MenuItem', required: true },
    name: { type: String, required: true },
    pricePaise: { type: Number, required: true, min: 0, validate: integer },
    qty: { type: Number, required: true, min: 1, validate: integer },
  },
  { _id: false },
);

// Audit trail: who moved the order to which status, and when.
const statusChangeSchema = new mongoose.Schema(
  {
    status: { type: String, required: true, enum: Object.values(ORDER_STATUS) },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // empty = the system (expiry)
    at: { type: Date, required: true, default: Date.now },
    reason: { type: String, maxlength: 200 }, // cancel reason, OTP override reason
    undo: { type: Boolean, default: undefined }, // this entry reverted a mis-tap
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    vendorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // Who actually placed it: the customer, or ward staff on a patient's behalf.
    placedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String, maxlength: 140 }, // e.g. "less spicy" (plain text)
    items: {
      type: [orderItemSchema],
      validate: { validator: (v) => v.length > 0, message: 'An order needs at least one item' },
    },
    totalPaise: { type: Number, required: true, min: 0, validate: integer },
    slotStart: { type: Date, required: true },
    status: {
      type: String,
      required: true,
      enum: Object.values(ORDER_STATUS),
      default: ORDER_STATUS.PLACED,
    },
    statusHistory: { type: [statusChangeSchema], default: [] },
    // The pickup OTP is never stored: it's derived from the order id (lib/pickupOtp.js).
    otpAttempts: { type: Number, default: 0, min: 0 },
    idempotencyKey: { type: String, required: true }, // from the client's Idempotency-Key header
    payment: {
      method: { type: String, required: true, enum: PAYMENT_METHODS },
      status: { type: String, required: true, enum: PAYMENT_STATUS, default: 'pending' },
    },
  },
  { timestamps: true },
);

orderSchema.plugin(tenantPlugin);

// A double-click or retry with the same key can't create a second order.
// vendorId is included because one checkout creates one order per vendor.
orderSchema.index({ customerId: 1, idempotencyKey: 1, vendorId: 1 }, { unique: true });
// Kitchen screen: one vendor's live orders by status and pickup time.
orderSchema.index({ orgId: 1, vendorId: 1, status: 1, slotStart: 1 });
// Customer's order history, newest first.
orderSchema.index({ orgId: 1, customerId: 1, createdAt: -1 });

export const Order = mongoose.model('Order', orderSchema);

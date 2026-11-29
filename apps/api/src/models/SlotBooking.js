import mongoose from 'mongoose';
import { tenantPlugin } from '../db/tenantPlugin.js';

// One counter per (vendor, pickup slot): how many orders are booked into it.
// Phase 6 increments `count` atomically ONLY IF count < capacity, so two
// simultaneous checkouts can never overfill a slot.
const slotBookingSchema = new mongoose.Schema({
  vendorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true },
  slotStart: { type: Date, required: true },
  count: { type: Number, required: true, default: 0, min: 0 },
});

slotBookingSchema.plugin(tenantPlugin);

// Exactly one counter per slot; also the lookup index for the slot picker.
slotBookingSchema.index({ vendorId: 1, slotStart: 1 }, { unique: true });

export const SlotBooking = mongoose.model('SlotBooking', slotBookingSchema);

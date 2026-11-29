import mongoose from 'mongoose';
import { tenantPlugin } from '../db/tenantPlugin.js';

// Embedded (no own _id): hours only ever make sense inside their vendor.
const hoursSchema = new mongoose.Schema(
  {
    day: { type: Number, required: true, min: 0, max: 6 }, // 0 = Sunday
    open: { type: String, required: true }, // "HH:MM" in the org's timezone
    close: { type: String, required: true },
  },
  { _id: false },
);

const vendorSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    slug: { type: String, required: true, lowercase: true, trim: true },
    description: { type: String, default: '', maxlength: 500 },
    imageUrl: String,
    fssaiLicence: String, // shown on the menu (FSSAI requires food businesses to display it)
    hours: { type: [hoursSchema], default: [] }, // close < open means "past midnight"
    holidays: { type: [String], default: [] }, // "YYYY-MM-DD", a date with no timezone confusion
    slotMinutes: { type: Number, default: 10, min: 5, max: 60 },
    slotCapacity: { type: Number, default: 10, min: 1 },
    minLeadMinutes: { type: Number, default: 15, min: 0 },
    isActive: { type: Boolean, default: true },
    // "Pause new orders" button: the kitchen is overwhelmed, existing orders continue.
    ordersPaused: { type: Boolean, default: false },
  },
  { timestamps: true },
);

vendorSchema.plugin(tenantPlugin);

// Slug is unique INSIDE an org: Amrita and City Hospital can both have "dosa-corner".
vendorSchema.index({ orgId: 1, slug: 1 }, { unique: true });

export const Vendor = mongoose.model('Vendor', vendorSchema);

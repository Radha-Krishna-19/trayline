import mongoose from 'mongoose';
import { DIET_CODES, DIET_TAGS } from '@trayline/shared';
import { tenantPlugin } from '../db/tenantPlugin.js';

// null is allowed (it means "unlimited" for stock); any number must be whole.
const integer = {
  validator: (v) => v === null || Number.isInteger(v),
  message: '{PATH} must be a whole number',
};

const menuItemSchema = new mongoose.Schema(
  {
    // Referenced (not embedded in Vendor): items are queried, updated and
    // stock-decremented on their own, often concurrently.
    vendorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: '', maxlength: 300 },
    pricePaise: { type: Number, required: true, min: 1, validate: integer }, // ₹60 = 6000
    imageUrl: String,
    category: { type: String, required: true, trim: true },
    isVeg: { type: Boolean, required: true },
    tags: { type: [String], enum: DIET_TAGS, default: [] },
    // Hospital diet codes this item is safe for; checked at checkout for patient passes.
    suitableDiets: {
      type: [String],
      enum: DIET_CODES.filter((c) => c !== 'nil_by_mouth'),
      default: ['normal'],
    },
    dailyStock: { type: Number, default: null, min: 0, validate: integer }, // null = unlimited
    stockLeft: { type: Number, default: null, min: 0, validate: integer },
    stockResetAt: Date, // when stockLeft was last refilled to dailyStock
    isAvailable: { type: Boolean, default: true },
  },
  { timestamps: true },
);

menuItemSchema.plugin(tenantPlugin);

// The menu page: all items of one vendor, grouped by category.
menuItemSchema.index({ orgId: 1, vendorId: 1, category: 1 });

export const MenuItem = mongoose.model('MenuItem', menuItemSchema);

import mongoose from 'mongoose';
import { ROLES, VENDOR_ROLES } from '@trayline/shared';
import { tenantPlugin } from '../db/tenantPlugin.js';

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, lowercase: true, trim: true },
    // select: false → never returned by a query unless asked for with .select('+passwordHash').
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, required: true, enum: Object.values(ROLES), default: ROLES.CUSTOMER },
    // Vendor staff belong to exactly one vendor; everyone else has none.
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
      required() {
        return VENDOR_ROLES.includes(this.role);
      },
    },
    emailVerified: { type: Boolean, default: false },
    status: { type: String, enum: ['active', 'disabled'], default: 'active' },
    lastLoginAt: Date,
  },
  { timestamps: true },
);

userSchema.plugin(tenantPlugin);

// The same email may exist in two orgs, but only once per org (SPEC §5).
userSchema.index({ orgId: 1, email: 1 }, { unique: true });

// Belt and braces: even if someone selects it, never send the hash in JSON.
userSchema.set('toJSON', {
  transform(_doc, ret) {
    delete ret.passwordHash;
    return ret;
  },
});

export const User = mongoose.model('User', userSchema);

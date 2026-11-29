import mongoose from 'mongoose';
import { ROLES, VENDOR_ROLES } from '@trayline/shared';
import { tenantPlugin } from '../db/tenantPlugin.js';

// Two kinds of account:
//   member  → signs in with email + password (students, staff, visitors, restaurant customers)
//   patient → signs in with a hospital patient pass QR (no email, no password; Phase 4B)
const isMember = function isMember() {
  return this.kind === 'member';
};

const userSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['member', 'patient'], default: 'member', immutable: true },
    // How this account got in: lets admins see visitors (open) separately from members.
    joinedVia: {
      type: String,
      enum: ['domain', 'open', 'invite', 'patient_pass', 'seed', 'org_signup'],
      required: true,
      immutable: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, lowercase: true, trim: true, required: isMember },
    // select: false → never returned by a query unless asked for with .select('+passwordHash').
    passwordHash: { type: String, select: false, required: isMember },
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
    // deleted = the user erased their account (DPDP): personal data wiped, record kept
    // only so old orders still add up in revenue reports.
    status: { type: String, enum: ['active', 'disabled', 'deleted'], default: 'active' },
    deletedAt: Date,
    // When the user accepted the privacy notice (DPDP Act: consent must be recorded).
    consentAt: Date,
    noShowCount: { type: Number, default: 0, min: 0 },
    // Bumped by every checkout inside its transaction, so a customer's parallel
    // checkouts conflict and run one after another (see checkoutService).
    checkoutSeq: { type: Number, default: 0, select: false },
    lastLoginAt: Date,
  },
  { timestamps: true },
);

userSchema.plugin(tenantPlugin);

// The same email may exist in two orgs, but only once per org (SPEC §5).
// Partial: patient accounts have no email, and must not collide on "no email".
userSchema.index(
  { orgId: 1, email: 1 },
  { unique: true, partialFilterExpression: { email: { $type: 'string' } } },
);

// Belt and braces: even if someone selects it, never send the hash in JSON.
userSchema.set('toJSON', {
  transform(_doc, ret) {
    delete ret.passwordHash;
    return ret;
  },
});

export const User = mongoose.model('User', userSchema);

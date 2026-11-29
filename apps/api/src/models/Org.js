import mongoose from 'mongoose';
import { ORG_STATUS, ORG_TYPES, OPEN_SIGNUP_TYPES } from '@trayline/shared';

// The tenant itself. NOT tenant-scoped (an org doesn't belong to an org).
const orgSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    // immutable: printed QR codes contain the slug, so it must never change.
    slug: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      unique: true,
      immutable: true,
    },
    type: { type: String, required: true, enum: ORG_TYPES, immutable: true },
    // New orgs wait for platform-admin approval (stops fake "Amrita" orgs).
    status: {
      type: String,
      enum: Object.values(ORG_STATUS),
      default: ORG_STATUS.PENDING,
    },
    timezone: { type: String, required: true, default: 'Asia/Kolkata' },
    // Exact-match domains whose emails may self-sign-up (e.g. "cb.students.amrita.edu").
    allowedEmailDomains: { type: [String], default: [] },
    // "Visitors can sign up": anyone with any email may join as a customer
    // (restaurant customers, hospital relatives, parents on a college open day).
    openSignup: {
      type: Boolean,
      default() {
        return OPEN_SIGNUP_TYPES.includes(this.type);
      },
    },
    // Hospitals keep menus private by default (SPEC §2).
    publicBrowsing: {
      type: Boolean,
      default() {
        return this.type !== 'hospital';
      },
    },
    branding: {
      logoUrl: String,
      accentColor: String,
    },
  },
  { timestamps: true },
);

/** Can people sign up / log in / order here right now? */
orgSchema.virtual('isActive').get(function isActive() {
  return this.status === ORG_STATUS.ACTIVE;
});

/**
 * May this email self-sign-up as a customer, and how? 'domain' (member),
 * 'open' (visitor) or null (not allowed).
 * @param {string} email already lowercased by the Zod schema
 */
orgSchema.methods.selfSignupRoute = function selfSignupRoute(email) {
  const domain = email.split('@').pop();
  if (this.allowedEmailDomains.includes(domain)) return 'domain'; // exact match only
  if (this.openSignup) return 'open'; // a visitor
  return null; // not allowed
};

// Email-domain auto-join looks orgs up by domain.
orgSchema.index({ allowedEmailDomains: 1 });

export const Org = mongoose.model('Org', orgSchema);

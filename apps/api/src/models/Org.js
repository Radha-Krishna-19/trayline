import mongoose from 'mongoose';
import { ORG_TYPES } from '@trayline/shared';

// The tenant itself. NOT tenant-scoped (an org doesn't belong to an org).
const orgSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    slug: { type: String, required: true, lowercase: true, trim: true, unique: true },
    type: { type: String, required: true, enum: ORG_TYPES },
    timezone: { type: String, required: true, default: 'Asia/Kolkata' },
    allowedEmailDomains: { type: [String], default: [] },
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

// Email-domain auto-join looks orgs up by domain.
orgSchema.index({ allowedEmailDomains: 1 });

export const Org = mongoose.model('Org', orgSchema);

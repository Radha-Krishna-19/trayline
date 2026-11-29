import mongoose from 'mongoose';
import { ROLES } from '@trayline/shared';
import { tenantPlugin } from '../db/tenantPlugin.js';

// An invite link is https://…/join/<random token>. Only a HASH of the token is
// stored, so a database leak doesn't hand out working invite links.
const inviteSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      required: true,
      // platform_admin can never be granted through an invite.
      enum: Object.values(ROLES).filter((r) => r !== ROLES.PLATFORM_ADMIN),
    },
    vendorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor' },
    // Optional: only this email may use the invite (it was emailed to them).
    email: { type: String, lowercase: true, trim: true },
    tokenHash: { type: String, required: true, select: false },
    expiresAt: { type: Date, required: true },
    maxUses: { type: Number, required: true, min: 1, max: 1000, default: 1 },
    uses: { type: Number, required: true, min: 0, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    revokedAt: Date, // an admin cancelled it before it was used up
  },
  { timestamps: true },
);

inviteSchema.plugin(tenantPlugin);

// The person clicking the link isn't in any org yet, so the lookup by token is
// the one place that uses { allTenants: true } (Phase 4). This index makes it fast.
inviteSchema.index({ tokenHash: 1 }, { unique: true });

export const Invite = mongoose.model('Invite', inviteSchema);

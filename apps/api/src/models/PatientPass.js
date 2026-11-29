import mongoose from 'mongoose';
import { DIET_CODES } from '@trayline/shared';
import { tenantPlugin } from '../db/tenantPlugin.js';

// A hospital patient's way into Trayline: a printed QR on the bed card.
// No email, no password. The QR holds a random token (only its hash is stored).
//
// Stores ONLY what the canteen needs: who (name + hospital UHID), where (ward/bed),
// the DIET CODE chosen by clinical staff, and until when (discharge).
// Never a diagnosis (DPDP data minimisation, SPEC §2).
const patientPassSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    uhid: { type: String, required: true, trim: true, maxlength: 30 }, // hospital's patient ID
    ward: { type: String, required: true, trim: true, maxlength: 20 },
    bed: { type: String, required: true, trim: true, maxlength: 20 },
    dietCode: { type: String, required: true, enum: DIET_CODES },
    dischargeAt: { type: Date, required: true }, // the pass stops working after this
    tokenHash: { type: String, required: true, select: false },
    active: { type: Boolean, default: true }, // false once the patient is discharged
    endedAt: Date,
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    // Audit: who last changed the diet code, and when.
    dietUpdatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    dietUpdatedAt: Date,
  },
  { timestamps: true },
);

patientPassSchema.plugin(tenantPlugin);

// One ACTIVE pass per patient per hospital. Partial: after discharge the same
// UHID can be admitted again and get a new pass.
patientPassSchema.index(
  { orgId: 1, uhid: 1 },
  { unique: true, partialFilterExpression: { active: true } },
);
// QR login looks the pass up by token hash (before we know the org).
patientPassSchema.index({ tokenHash: 1 }, { unique: true });
// Front-desk list: active passes by ward and bed.
patientPassSchema.index({ orgId: 1, active: 1, ward: 1, bed: 1 });

export const PatientPass = mongoose.model('PatientPass', patientPassSchema);

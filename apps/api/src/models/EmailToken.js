import mongoose from 'mongoose';

// One-time links sent by email: "verify your email" and "reset your password".
//
// Like refresh tokens: only the SHA-256 hash is stored, the token is 256 random
// bits, and lookups happen before we know the org (the user just clicked a
// link), so this collection is NOT tenant-scoped. Each token:
//   - has one purpose (a verify link can't be used to reset a password)
//   - expires (verify: 24 h, reset: 30 min)
//   - works ONCE (usedAt is set atomically on first use)
export const EMAIL_TOKEN_PURPOSES = Object.freeze(['verify_email', 'reset_password']);

const emailTokenSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  orgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Org', required: true },
  purpose: { type: String, required: true, enum: EMAIL_TOKEN_PURPOSES },
  tokenHash: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  usedAt: Date,
  createdAt: { type: Date, default: Date.now },
});

emailTokenSchema.index({ tokenHash: 1 }, { unique: true });
// TTL: MongoDB deletes expired tokens automatically.
emailTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const EmailToken = mongoose.model('EmailToken', emailTokenSchema);

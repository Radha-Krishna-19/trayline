import mongoose from 'mongoose';

// Login sessions (SPEC §6). NOT tenant-scoped on purpose: when a refresh
// cookie arrives we only know the token, not the org, so the lookup is by
// tokenHash. The token is 256 random bits and only its hash is stored, so
// nobody can guess their way into another org's session.
const refreshTokenSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  orgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Org', required: true },
  tokenHash: { type: String, required: true },
  // All tokens from one login share a family. If a rotated (old) token is
  // reused, that's theft: revoke the whole family.
  family: { type: String, required: true, index: true },
  expiresAt: { type: Date, required: true },
  revokedAt: Date,
  // rotated = replaced by a newer token (normal) · logout · reuse = theft detected · disabled
  revokedReason: { type: String, enum: ['rotated', 'logout', 'reuse', 'disabled'] },
  createdAt: { type: Date, default: Date.now },
});

refreshTokenSchema.index({ tokenHash: 1 }, { unique: true });
// TTL index: MongoDB deletes each token automatically once expiresAt passes.
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshToken = mongoose.model('RefreshToken', refreshTokenSchema);

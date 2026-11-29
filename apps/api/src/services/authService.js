import { randomUUID } from 'node:crypto';
import { ROLES } from '@trayline/shared';
import { Org, User, RefreshToken, PatientPass } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { endFamily, isSessionEnded, revokeSessions } from './sessions.js';
import {
  hashPassword,
  verifyPassword,
  burnTimeVerify,
  weakPasswordReason,
} from '../lib/password.js';
import { signAccessToken, newRefreshToken, hashToken, REFRESH_TTL_SECONDS } from '../lib/tokens.js';

// A refresh that arrives this soon after its token was rotated is almost
// certainly two tabs refreshing at once, not theft. Refuse it quietly.
const ROTATION_GRACE_MS = 10_000;

// ONE message for every login failure, so attackers can't tell
// "no such email" from "wrong password" from "account disabled".
const invalidCredentials = () =>
  new AppError({ status: 401, code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' });
const sessionInvalid = () =>
  new AppError({ status: 401, code: 'SESSION_INVALID', message: 'Please sign in again' });

/** The safe, client-facing view of a user (never the hash). */
export function publicUser(user, org) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email ?? null,
    kind: user.kind,
    role: user.role,
    vendorId: user.vendorId?.toString() ?? null,
    emailVerified: user.emailVerified,
    org: { id: org._id.toString(), name: org.name, slug: org.slug, type: org.type },
  };
}

/**
 * @param {object} deps
 * @param {{ JWT_ACCESS_SECRET: string, BCRYPT_ROUNDS: number }} deps.env
 * @param {import('pino').Logger} deps.logger
 * @param {() => Date} [deps.now] injectable clock (tests control time)
 */
export function createAuthService({ env, logger, accountService, now = () => new Date() }) {
  async function findActiveOrg(slug) {
    const org = await Org.findOne({ slug });
    return org?.isActive ? org : null;
  }

  /**
   * Issue a new access token + refresh token (same family when rotating).
   * @param {Date} [endsAt] hard end of the session (a patient's discharge time)
   */
  async function startSession(user, family = randomUUID(), endsAt = undefined) {
    const refreshToken = newRefreshToken();
    const normalEnd = now().getTime() + REFRESH_TTL_SECONDS * 1000;
    await RefreshToken.create({
      userId: user._id,
      orgId: user.orgId,
      tokenHash: hashToken(refreshToken),
      family,
      expiresAt: new Date(Math.min(normalEnd, endsAt?.getTime() ?? normalEnd)),
    });
    const accessToken = await signAccessToken(
      { userId: user._id.toString(), orgId: user.orgId.toString(), sessionId: family },
      env.JWT_ACCESS_SECRET,
    );
    return { accessToken, refreshToken };
  }

  const revokeFamily = (family, reason) => endFamily(family, reason, now());

  return {
    /**
     * Self-sign-up as a CUSTOMER. Always answers the same way whether or not
     * the email already exists (no user enumeration).
     */
    async register({ orgSlug, name, email, password }) {
      const org = await findActiveOrg(orgSlug);
      if (!org) {
        throw new AppError({
          status: 404,
          code: 'ORG_NOT_FOUND',
          message: 'Organisation not found',
        });
      }
      const joinedVia = org.selfSignupRoute(email);
      if (!joinedVia) {
        throw new AppError({
          status: 403,
          code: 'SIGNUP_NOT_ALLOWED',
          message: "Sign-up with this email isn't open for this organisation",
        });
      }
      const weak = weakPasswordReason(password, { email, name });
      if (weak) throw new AppError({ status: 400, code: 'WEAK_PASSWORD', message: weak });

      const passwordHash = await hashPassword(password, env.BCRYPT_ROUNDS);
      let user;
      try {
        user = await User.create({
          orgId: org._id,
          name,
          email,
          passwordHash,
          role: ROLES.CUSTOMER, // never from the request
          joinedVia,
          consentAt: now(),
        });
      } catch (err) {
        if (err.code !== 11000) throw err; // 11000 = duplicate key: email already registered
        // Tell the REAL owner by email, instead of telling the requester "email taken".
        const existing = await User.findOne({ orgId: org._id, email, status: 'active' });
        if (existing) {
          await accountService.notifySignupAttempt(existing, org);
        }
        return;
      }
      await accountService.sendVerification(user, org);
    },

    /** @returns {Promise<{ user: object, accessToken: string, refreshToken: string }>} */
    async login({ orgSlug, email, password }) {
      const org = await findActiveOrg(orgSlug);
      const user = org
        ? await User.findOne({ orgId: org._id, email, kind: 'member' }).select('+passwordHash')
        : null;

      if (!user) {
        await burnTimeVerify(password); // same response time as a wrong password
        throw invalidCredentials();
      }
      const passwordOk = await verifyPassword(password, user.passwordHash);
      if (!passwordOk || user.status !== 'active') throw invalidCredentials();

      user.lastLoginAt = now();
      await user.save();
      const tokens = await startSession(user);
      return { user: publicUser(user, org), ...tokens };
    },

    /**
     * Rotate: trade a valid refresh token for a NEW pair. The old one dies.
     * Reusing a dead (rotated) token = theft → the whole family is revoked.
     */
    async refresh(rawToken) {
      if (!rawToken) throw sessionInvalid();
      const tokenHash = hashToken(rawToken);
      const at = now();

      // Atomic "claim": only ONE request can flip revokedAt from null to now.
      const claimed = await RefreshToken.findOneAndUpdate(
        { tokenHash, revokedAt: null, expiresAt: { $gt: at } },
        { $set: { revokedAt: at, revokedReason: 'rotated' } },
      );

      if (!claimed) {
        const known = await RefreshToken.findOne({ tokenHash });
        if (known?.revokedReason === 'rotated') {
          const sinceRotation = at.getTime() - known.revokedAt.getTime();
          if (sinceRotation > ROTATION_GRACE_MS) {
            logger.warn({ userId: known.userId, family: known.family }, 'Refresh token reuse');
            await revokeFamily(known.family, 'reuse');
          }
        }
        throw sessionInvalid();
      }

      const [user, org] = await Promise.all([
        User.findOne({ _id: claimed.userId, orgId: claimed.orgId }),
        Org.findById(claimed.orgId),
      ]);
      if (!user || user.status !== 'active' || !org?.isActive) {
        await revokeFamily(claimed.family, 'disabled');
        throw sessionInvalid();
      }

      // Patients: only while their pass is active, and never past discharge.
      let endsAt;
      if (user.kind === 'patient') {
        const pass = await PatientPass.findOne({
          orgId: user.orgId,
          userId: user._id,
          active: true,
          dischargeAt: { $gt: at },
        });
        if (!pass) {
          await revokeFamily(claimed.family, 'disabled');
          throw sessionInvalid();
        }
        endsAt = pass.dischargeAt;
      }

      const tokens = await startSession(user, claimed.family, endsAt);
      // Signed out elsewhere while we were rotating? Then the new token dies too.
      if (await isSessionEnded(claimed.family)) {
        await revokeFamily(claimed.family, 'logout');
        throw sessionInvalid();
      }
      return { user: publicUser(user, org), ...tokens };
    },

    /** Patient pass QR login: checks were done by the patient pass service. */
    async startPatientSession({ user, org, sessionEndsAt }) {
      user.lastLoginAt = now();
      await user.save();
      const tokens = await startSession(user, undefined, sessionEndsAt);
      return { user: publicUser(user, org), ...tokens };
    },

    /** End this device's session. Safe to call with a missing or dead token. */
    async logout(rawToken) {
      if (!rawToken) return;
      const token = await RefreshToken.findOne({ tokenHash: hashToken(rawToken) });
      if (token) await revokeFamily(token.family, 'logout');
    },

    /** End every session of this user (all devices). */
    async logoutEverywhere(userId) {
      await revokeSessions(userId, 'logout', now());
    },
  };
}

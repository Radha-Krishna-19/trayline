import { randomBytes } from 'node:crypto';
import { ROLES } from '@trayline/shared';
import { Org, User, RefreshToken, EmailToken } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { hashPassword, verifyPassword, weakPasswordReason } from '../lib/password.js';
import {
  verifyEmailMessage,
  signupAttemptMessage,
  resetPasswordMessage,
  passwordChangedMessage,
  accountDeletedMessage,
} from '../lib/emails.js';
import {
  issueEmailToken,
  peekEmailToken,
  consumeEmailToken,
  VERIFY_TTL_MS,
  RESET_TTL_MS,
} from './emailLinks.js';

const invalidLink = () =>
  new AppError({
    status: 400,
    code: 'INVALID_LINK',
    message: 'This link is invalid or has expired',
  });

/**
 * Email verification, password reset and account deletion.
 * @param {{ env: object, logger: import('pino').Logger, mailer: { send: Function }, now?: () => Date }} deps
 */
export function createAccountService({ env, logger, mailer, now = () => new Date() }) {
  /** Send, but never let a failing email provider break the request (the user can retry). */
  async function safeSend(to, message) {
    try {
      await mailer.send({ to, ...message });
    } catch (err) {
      logger.error({ err: { message: err.message } }, 'Could not send email');
    }
  }

  async function revokeAllSessions(userId) {
    await RefreshToken.updateMany(
      { userId, revokedAt: null },
      { $set: { revokedAt: now(), revokedReason: 'logout' } },
    );
  }

  const service = {
    /** Called right after a new sign-up, and by "resend verification". */
    async sendVerification(user, org) {
      const token = await issueEmailToken({
        user,
        purpose: 'verify_email',
        ttlMs: VERIFY_TTL_MS,
        now: now(),
      });
      const link = `${env.WEB_URL}/verify-email?token=${token}`;
      await safeSend(user.email, verifyEmailMessage({ name: user.name, orgName: org.name, link }));
    },

    /** Someone tried to sign up with an email that already has an account. */
    async notifySignupAttempt(user, org) {
      await safeSend(
        user.email,
        signupAttemptMessage({
          name: user.name,
          orgName: org.name,
          loginLink: `${env.WEB_URL}/o/${org.slug}/login`,
          resetLink: `${env.WEB_URL}/o/${org.slug}/forgot-password`,
        }),
      );
    },

    async verifyEmail({ token }) {
      const used = await consumeEmailToken(token, 'verify_email', now());
      if (!used) throw invalidLink();
      await User.updateOne(
        { _id: used.userId, orgId: used.orgId, status: 'active' },
        { $set: { emailVerified: true } },
      );
    },

    async resendVerification(userId, orgId) {
      const [user, org] = await Promise.all([
        User.findOne({ _id: userId, orgId }),
        Org.findById(orgId),
      ]);
      if (user.emailVerified || user.kind !== 'member') return; // nothing to do
      await service.sendVerification(user, org);
    },

    /** Same response whether or not the account exists (no enumeration). */
    async forgotPassword({ orgSlug, email }) {
      const org = await Org.findOne({ slug: orgSlug });
      if (!org?.isActive) return;
      const user = await User.findOne({ orgId: org._id, email, kind: 'member', status: 'active' });
      if (!user) return;

      const token = await issueEmailToken({
        user,
        purpose: 'reset_password',
        ttlMs: RESET_TTL_MS,
        now: now(),
      });
      const link = `${env.WEB_URL}/reset-password?token=${token}`;
      await safeSend(user.email, resetPasswordMessage({ name: user.name, link }));
    },

    async resetPassword({ token, password }) {
      // 1. Check the link and the new password BEFORE using up the link,
      //    so a weak password doesn't waste the email.
      const pending = await peekEmailToken(token, 'reset_password', now());
      if (!pending) throw invalidLink();
      const user = await User.findOne({
        _id: pending.userId,
        orgId: pending.orgId,
        status: 'active',
      });
      if (!user) throw invalidLink();
      const weak = weakPasswordReason(password, { email: user.email, name: user.name });
      if (weak) throw new AppError({ status: 400, code: 'WEAK_PASSWORD', message: weak });

      // 2. Use the link (atomic: a second click with the same link loses here).
      if (!(await consumeEmailToken(token, 'reset_password', now()))) throw invalidLink();

      // 3. New password; the email is now proven to be theirs; sign out everywhere.
      user.passwordHash = await hashPassword(password, env.BCRYPT_ROUNDS);
      user.emailVerified = true;
      await user.save();
      await revokeAllSessions(user._id);
      await safeSend(user.email, passwordChangedMessage({ name: user.name }));
    },

    /**
     * "Delete my account" (DPDP right to erasure). Personal data is wiped; the
     * record stays, anonymised, so old orders still add up in the accounts.
     */
    async deleteAccount(userId, orgId, { password }) {
      const user = await User.findOne({ _id: userId, orgId }).select('+passwordHash');
      // Patient accounts have no password: they end at discharge, via the ward desk.
      if (user?.kind === 'patient') {
        throw new AppError({
          status: 409,
          code: 'PATIENT_ACCOUNT',
          message: 'Patient accounts end at discharge. Please ask the ward desk.',
        });
      }
      if (!user || !(await verifyPassword(password, user.passwordHash))) {
        throw new AppError({ status: 401, code: 'INVALID_CREDENTIALS', message: 'Wrong password' });
      }

      // Never leave an org without an admin (it would be locked out for good).
      if (user.role === ROLES.ORG_ADMIN) {
        const otherAdmins = await User.countDocuments({
          orgId,
          role: ROLES.ORG_ADMIN,
          status: 'active',
          _id: { $ne: user._id },
        });
        if (otherAdmins === 0) {
          throw new AppError({
            status: 409,
            code: 'LAST_ADMIN',
            message: 'Make someone else an admin before deleting your account',
          });
        }
      }

      const { email, name } = user;
      user.set({
        name: 'Deleted user',
        email: `deleted-${user._id}@deleted.invalid`, // .invalid is a reserved, never-real domain
        passwordHash: await hashPassword(randomBytes(32).toString('hex'), 4), // unguessable
        status: 'deleted',
        deletedAt: now(),
        emailVerified: false,
        consentAt: undefined,
        lastLoginAt: undefined,
      });
      await user.save();
      await Promise.all([revokeAllSessions(user._id), EmailToken.deleteMany({ userId: user._id })]);
      await safeSend(email, accountDeletedMessage({ name }));
    },
  };
  return service;
}

import mongoose from 'mongoose';
import { ORG_STATUS, ROLES } from '@trayline/shared';
import { Org, User } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { hashPassword, weakPasswordReason } from '../lib/password.js';
import { revokeOrgSessions } from './sessions.js';

export const PLATFORM_ORG_SLUG = 'platform';

const orgNotFound = () =>
  new AppError({ status: 404, code: 'ORG_NOT_FOUND', message: 'Organisation not found' });

/** What an org admin / platform admin sees about an org. */
export function publicOrg(org) {
  return {
    id: org._id.toString(),
    name: org.name,
    slug: org.slug,
    type: org.type,
    status: org.status,
    timezone: org.timezone,
    allowedEmailDomains: org.allowedEmailDomains,
    openSignup: org.openSignup,
    publicBrowsing: org.publicBrowsing,
    createdAt: org.createdAt,
  };
}

/**
 * @param {{ env: object, logger: import('pino').Logger, accountService: object, mailer: object, now?: () => Date }} deps
 */
export function createOrgService({ env, logger, accountService, mailer, now = () => new Date() }) {
  async function notify(to, subject, text) {
    try {
      await mailer.send({ to, subject, text });
    } catch (err) {
      logger.error({ err: { message: err.message } }, 'Could not send email');
    }
  }

  return {
    /**
     * A new organisation applies. Org + its first admin are created together
     * in ONE transaction: either both exist afterwards, or neither does.
     * The org stays PENDING (nobody can log in) until a platform admin approves.
     */
    async apply({ org: orgInput, admin }) {
      const weak = weakPasswordReason(admin.password, admin);
      if (weak) throw new AppError({ status: 400, code: 'WEAK_PASSWORD', message: weak });
      const passwordHash = await hashPassword(admin.password, env.BCRYPT_ROUNDS);

      let org;
      let user;
      try {
        await mongoose.connection.transaction(async (session) => {
          [org] = await Org.create([{ ...orgInput, status: ORG_STATUS.PENDING }], { session });
          [user] = await User.create(
            [
              {
                orgId: org._id,
                name: admin.name,
                email: admin.email,
                passwordHash,
                role: ROLES.ORG_ADMIN,
                joinedVia: 'org_signup',
                consentAt: now(),
              },
            ],
            { session },
          );
        });
      } catch (err) {
        if (err.code === 11000) {
          throw new AppError({
            status: 409,
            code: 'SLUG_TAKEN',
            message: 'That web address is already taken',
          });
        }
        throw err;
      }
      await accountService.sendVerification(user, org);
      return publicOrg(org);
    },

    // ── Platform admin ────────────────────────────────────────────────────
    async list({ status }) {
      const filter = { slug: { $ne: PLATFORM_ORG_SLUG }, ...(status && { status }) };
      const orgs = await Org.find(filter).sort({ createdAt: -1 }).limit(200);
      return orgs.map(publicOrg);
    },

    /** pending → active, active ↔ suspended. Suspending signs everyone in the org out. */
    async setStatus(orgId, status) {
      const org = await Org.findById(orgId);
      if (!org || org.slug === PLATFORM_ORG_SLUG) throw orgNotFound();
      if (org.status === status) return publicOrg(org);

      const wasPending = org.status === ORG_STATUS.PENDING;
      org.status = status;
      await org.save();

      if (status === ORG_STATUS.SUSPENDED) await revokeOrgSessions(org._id, now());
      if (status === ORG_STATUS.ACTIVE && wasPending) {
        const admins = await User.find({ orgId: org._id, role: ROLES.ORG_ADMIN, status: 'active' });
        await Promise.all(
          admins.map((a) =>
            notify(
              a.email,
              `${org.name} is approved on Trayline`,
              `Hi ${a.name},\n\n${org.name} has been approved. Sign in here:\n${env.WEB_URL}/o/${org.slug}/login\n\n— Trayline`,
            ),
          ),
        );
      }
      return publicOrg(org);
    },

    // ── Org admin: own org settings ───────────────────────────────────────
    async getOwn(orgId) {
      return publicOrg(await Org.findById(orgId));
    },

    async updateOwn(orgId, changes) {
      const org = await Org.findById(orgId);
      org.set(changes); // slug and type aren't in the schema, so they can't change
      await org.save();
      return publicOrg(org);
    },
  };
}

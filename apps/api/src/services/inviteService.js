import mongoose from 'mongoose';
import { ROLES, VENDOR_ROLES } from '@trayline/shared';
import { Invite, Org, User, Vendor } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { hashPassword, weakPasswordReason } from '../lib/password.js';
import { hashToken, newRefreshToken as newRandomToken } from '../lib/tokens.js';

// ─────────────────────────────────────────────────────────────────────────────
// Invites: how STAFF join an org (self-sign-up only ever makes customers).
//
//   org_admin       → may invite any role (except platform_admin) to any vendor
//   vendor_manager  → may invite ONLY kitchen_staff, ONLY to their own vendor
//
// The invite link holds a random token; only its hash is stored. Using an
// invite is atomic ("uses < maxUses" checked and incremented in one step) and
// happens in the same transaction as creating the user.
// ─────────────────────────────────────────────────────────────────────────────

const invalidInvite = () =>
  new AppError({
    status: 400,
    code: 'INVALID_INVITE',
    message: 'This invite is invalid or has expired',
  });
const forbidden = (message) => new AppError({ status: 403, code: 'FORBIDDEN', message });

function publicInvite(invite) {
  return {
    id: invite._id.toString(),
    role: invite.role,
    vendorId: invite.vendorId?.toString() ?? null,
    email: invite.email ?? null,
    maxUses: invite.maxUses,
    uses: invite.uses,
    expiresAt: invite.expiresAt,
    revokedAt: invite.revokedAt ?? null,
    createdAt: invite.createdAt,
  };
}

/**
 * @param {{ env: object, logger: import('pino').Logger, mailer: object, accountService: object, now?: () => Date }} deps
 */
export function createInviteService({
  env,
  logger,
  mailer,
  accountService,
  now = () => new Date(),
}) {
  return {
    /**
     * @param {{ id, orgId, role, vendorId }} actor the logged-in user (req.user)
     * @returns {Promise<{ invite: object, link: string }>} the link is shown ONCE
     */
    async create(actor, input) {
      if (actor.role === ROLES.VENDOR_MANAGER) {
        const ownVendor = actor.vendorId?.toString();
        if (input.role !== ROLES.KITCHEN_STAFF || input.vendorId !== ownVendor) {
          throw forbidden('You can only invite kitchen staff to your own vendor');
        }
      }
      if (input.vendorId && !(await Vendor.exists({ _id: input.vendorId, orgId: actor.orgId }))) {
        // Another org's vendor id looks exactly like a missing one (404, no leak).
        throw new AppError({ status: 404, code: 'VENDOR_NOT_FOUND', message: 'Vendor not found' });
      }

      const token = newRandomToken();
      const invite = await Invite.create({
        orgId: actor.orgId,
        role: input.role,
        vendorId: input.vendorId,
        email: input.email,
        tokenHash: hashToken(token),
        maxUses: input.maxUses,
        expiresAt: new Date(now().getTime() + input.expiresInHours * 3600 * 1000),
        createdBy: actor.id,
      });
      const link = `${env.WEB_URL}/join/${token}`;

      if (input.email) {
        const org = await Org.findById(actor.orgId);
        try {
          await mailer.send({
            to: input.email,
            subject: `You're invited to ${org.name} on Trayline`,
            text: `Hi,\n\nYou've been invited to join ${org.name} on Trayline as ${input.role.replace('_', ' ')}.\nAccept here (expires in ${input.expiresInHours} hours):\n${link}\n\n— Trayline`,
          });
        } catch (err) {
          logger.error({ err: { message: err.message } }, 'Could not send invite email');
        }
      }
      return { invite: publicInvite(invite), link };
    },

    /** Org admins see all invites; vendor managers only their vendor's. */
    async list(actor) {
      const filter = { orgId: actor.orgId };
      if (actor.role === ROLES.VENDOR_MANAGER) filter.vendorId = actor.vendorId;
      const invites = await Invite.find(filter).sort({ createdAt: -1 }).limit(100);
      return invites.map(publicInvite);
    },

    async revoke(actor, inviteId) {
      const filter = { _id: inviteId, orgId: actor.orgId, revokedAt: null };
      if (actor.role === ROLES.VENDOR_MANAGER) filter.vendorId = actor.vendorId;
      const result = await Invite.updateOne(filter, { $set: { revokedAt: now() } });
      if (result.matchedCount === 0) {
        throw new AppError({ status: 404, code: 'INVITE_NOT_FOUND', message: 'Invite not found' });
      }
    },

    /** Someone clicked an invite link and filled in the form. Creates their account. */
    async accept({ token, name, email, password }) {
      const at = now();
      // The person isn't in any org yet, so this ONE lookup must search every org:
      // the explicit, greppable escape hatch of the tenant guard.
      const invite = await Invite.findOne({
        tokenHash: hashToken(token),
        revokedAt: null,
        expiresAt: { $gt: at },
      }).setOptions({ allTenants: true });
      if (!invite || invite.uses >= invite.maxUses) throw invalidInvite();

      const org = await Org.findById(invite.orgId);
      if (!org?.isActive) throw invalidInvite();
      if (invite.email && invite.email !== email) {
        throw new AppError({
          status: 400,
          code: 'INVITE_EMAIL_MISMATCH',
          message: 'This invite was sent to a different email address',
        });
      }
      if (VENDOR_ROLES.includes(invite.role)) {
        const vendorStillThere = await Vendor.exists({ _id: invite.vendorId, orgId: org._id });
        if (!vendorStillThere) throw invalidInvite();
      }
      const weak = weakPasswordReason(password, { email, name });
      if (weak) throw new AppError({ status: 400, code: 'WEAK_PASSWORD', message: weak });
      const passwordHash = await hashPassword(password, env.BCRYPT_ROUNDS);

      let user;
      try {
        await mongoose.connection.transaction(async (session) => {
          // Use one seat. The condition makes it atomic: two people racing for the
          // last seat → exactly one update matches.
          const claimed = await Invite.findOneAndUpdate(
            { _id: invite._id, orgId: org._id, revokedAt: null, uses: { $lt: invite.maxUses } },
            { $inc: { uses: 1 } },
            { session },
          );
          if (!claimed) throw invalidInvite();

          [user] = await User.create(
            [
              {
                orgId: org._id,
                name,
                email,
                passwordHash,
                role: invite.role, // from the INVITE, never from the request
                vendorId: invite.vendorId,
                joinedVia: 'invite',
                // An emailed invite already proves they own the address.
                emailVerified: Boolean(invite.email),
                consentAt: at,
              },
            ],
            { session },
          );
        });
      } catch (err) {
        if (err.code === 11000) {
          // The transaction rolled back, so the seat was NOT used up.
          throw new AppError({
            status: 409,
            code: 'EMAIL_TAKEN',
            message: 'You already have an account here. Sign in instead.',
          });
        }
        throw err;
      }
      if (!user.emailVerified) await accountService.sendVerification(user, org);
      return { orgSlug: org.slug, role: user.role };
    },
  };
}

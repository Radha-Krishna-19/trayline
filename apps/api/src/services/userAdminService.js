import { ROLES, VENDOR_ROLES } from '@trayline/shared';
import { User, Vendor } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { revokeSessions } from './sessions.js';

const notFound = () =>
  new AppError({ status: 404, code: 'USER_NOT_FOUND', message: 'User not found' });
const conflict = (code, message) => new AppError({ status: 409, code, message });

/** What admins see in the user list. Never hashes, never consent internals. */
function adminView(u) {
  return {
    id: u._id.toString(),
    name: u.name,
    email: u.email ?? null,
    kind: u.kind,
    role: u.role,
    vendorId: u.vendorId?.toString() ?? null,
    status: u.status,
    joinedVia: u.joinedVia,
    emailVerified: u.emailVerified,
    lastLoginAt: u.lastLoginAt ?? null,
    createdAt: u.createdAt,
  };
}

export function createUserAdminService({ now = () => new Date() } = {}) {
  /** Would this change leave the org with no active org admin? */
  async function wouldRemoveLastAdmin(target, changes) {
    if (target.role !== ROLES.ORG_ADMIN || target.status !== 'active') return false;
    const losesAdmin =
      (changes.role && changes.role !== ROLES.ORG_ADMIN) || changes.status === 'disabled';
    if (!losesAdmin) return false;
    const others = await User.countDocuments({
      orgId: target.orgId,
      role: ROLES.ORG_ADMIN,
      status: 'active',
      _id: { $ne: target._id },
    });
    return others === 0;
  }

  return {
    /**
     * org_admin: everyone in the org. vendor_manager: only their own vendor's staff.
     */
    async list(actor, { role, status, joinedVia, page, limit }) {
      const filter = { orgId: actor.orgId };
      if (role) filter.role = role;
      if (status) filter.status = status;
      if (joinedVia) filter.joinedVia = joinedVia;
      if (actor.role === ROLES.VENDOR_MANAGER) {
        filter.vendorId = actor.vendorId;
        filter.role = { $in: VENDOR_ROLES };
      }
      const [items, total] = await Promise.all([
        User.find(filter)
          .sort({ createdAt: -1 })
          .skip((page - 1) * limit)
          .limit(limit),
        User.countDocuments(filter),
      ]);
      return { items: items.map(adminView), total, page, limit };
    },

    async update(actor, userId, changes) {
      if (userId === actor.id.toString()) {
        throw conflict('CANNOT_CHANGE_SELF', "You can't change your own role or status here");
      }
      const target = await User.findOne({ _id: userId, orgId: actor.orgId });
      if (!target || target.status === 'deleted') throw notFound();
      if (target.kind === 'patient') {
        throw conflict('PATIENT_ACCOUNT', 'Patient accounts are managed through patient passes');
      }
      if (target.role === ROLES.PLATFORM_ADMIN) throw notFound();

      // Vendor managers: only enable/disable kitchen staff of their own vendor.
      if (actor.role === ROLES.VENDOR_MANAGER) {
        const ownStaff =
          target.role === ROLES.KITCHEN_STAFF &&
          target.vendorId?.toString() === actor.vendorId?.toString();
        if (!ownStaff || changes.role !== undefined || changes.vendorId !== undefined) {
          throw new AppError({
            status: 403,
            code: 'FORBIDDEN',
            message: 'You can only enable or disable your own kitchen staff',
          });
        }
      }

      const newRole = changes.role ?? target.role;
      const newVendorId =
        changes.vendorId !== undefined ? changes.vendorId : target.vendorId?.toString();
      if (VENDOR_ROLES.includes(newRole)) {
        if (!newVendorId) {
          throw new AppError({
            status: 400,
            code: 'VENDOR_REQUIRED',
            message: 'Vendor staff need a vendor',
          });
        }
        if (!(await Vendor.exists({ _id: newVendorId, orgId: actor.orgId }))) {
          throw new AppError({
            status: 404,
            code: 'VENDOR_NOT_FOUND',
            message: 'Vendor not found',
          });
        }
      }
      if (await wouldRemoveLastAdmin(target, changes)) {
        throw conflict('LAST_ADMIN', 'The organisation must keep at least one active admin');
      }

      if (changes.role) target.role = changes.role;
      target.vendorId = VENDOR_ROLES.includes(newRole) ? newVendorId : undefined;
      if (changes.status) target.status = changes.status;
      await target.save();

      if (changes.status === 'disabled') await revokeSessions(target._id, 'disabled', now());
      return adminView(target);
    },

    /** "Visitors can sign up" was on for an open day; now switch them all off at once. */
    async disableVisitors(actor) {
      const visitors = await User.find(
        { orgId: actor.orgId, joinedVia: 'open', role: ROLES.CUSTOMER, status: 'active' },
        { _id: 1 },
      );
      const ids = visitors.map((v) => v._id);
      if (ids.length > 0) {
        await User.updateMany({ orgId: actor.orgId, _id: { $in: ids } }, { status: 'disabled' });
        await revokeSessions(ids, 'disabled', now());
      }
      return { disabled: ids.length };
    },
  };
}

import { ROLES, VENDOR_ROLES } from '@trayline/shared';
import { Org, User, Vendor } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { isOpenAt } from '../lib/openingHours.js';
import { revokeSessions } from './sessions.js';

// ─────────────────────────────────────────────────────────────────────────────
// Vendors (kitchens / stalls) inside an org.
//
//   org_admin      → create any vendor, edit any, activate/deactivate
//   vendor_manager → edit ONLY their own vendor (not activate/deactivate)
//   kitchen_staff  → only pause/resume new orders for their own vendor
//   everyone       → read (customers only see ACTIVE vendors)
// ─────────────────────────────────────────────────────────────────────────────

const STAFF_ROLES = [ROLES.ORG_ADMIN, ...VENDOR_ROLES];
const notFound = () =>
  new AppError({ status: 404, code: 'VENDOR_NOT_FOUND', message: 'Vendor not found' });
const forbidden = (message) => new AppError({ status: 403, code: 'FORBIDDEN', message });

/** Does this user manage (or work at) this vendor? */
const worksAt = (actor, vendorId) => actor.vendorId?.toString() === vendorId.toString();

/** The view every client gets, with live "open now?" and "taking orders?" flags. */
function vendorView(v, timezone, now) {
  const openNow = v.isActive && isOpenAt(v, now, timezone);
  return {
    id: v._id.toString(),
    name: v.name,
    slug: v.slug,
    description: v.description,
    imageUrl: v.imageUrl ?? null,
    fssaiLicence: v.fssaiLicence ?? null,
    hours: v.hours.map(({ day, open, close }) => ({ day, open, close })),
    holidays: v.holidays,
    slotMinutes: v.slotMinutes,
    slotCapacity: v.slotCapacity,
    minLeadMinutes: v.minLeadMinutes,
    isActive: v.isActive,
    ordersPaused: v.ordersPaused,
    openNow,
    acceptingOrders: openNow && !v.ordersPaused,
  };
}

/** @param {{ now?: () => Date }} [deps] injectable clock */
export function createVendorService({ now = () => new Date() } = {}) {
  async function timezoneOf(orgId) {
    const org = await Org.findById(orgId, { timezone: 1 });
    return org.timezone;
  }

  async function findVisible(actor, vendorId) {
    const vendor = await Vendor.findOne({ _id: vendorId, orgId: actor.orgId });
    // Customers can't tell an inactive vendor from a missing one.
    if (!vendor || (!vendor.isActive && !STAFF_ROLES.includes(actor.role))) throw notFound();
    return vendor;
  }

  return {
    async list(actor) {
      const filter = { orgId: actor.orgId };
      if (!STAFF_ROLES.includes(actor.role)) filter.isActive = true;
      const [vendors, tz] = await Promise.all([
        Vendor.find(filter).sort({ name: 1 }).limit(200),
        timezoneOf(actor.orgId),
      ]);
      const at = now();
      return vendors.map((v) => vendorView(v, tz, at));
    },

    async get(actor, vendorId) {
      const [vendor, tz] = await Promise.all([
        findVisible(actor, vendorId),
        timezoneOf(actor.orgId),
      ]);
      return vendorView(vendor, tz, now());
    },

    /** org_admin only (enforced by the route). */
    async create(actor, input) {
      try {
        const vendor = await Vendor.create({ ...input, orgId: actor.orgId });
        return vendorView(vendor, await timezoneOf(actor.orgId), now());
      } catch (err) {
        if (err.code === 11000) {
          throw new AppError({
            status: 409,
            code: 'SLUG_TAKEN',
            message: 'Another vendor here already uses that web address',
          });
        }
        throw err;
      }
    },

    async update(actor, vendorId, changes) {
      const vendor = await Vendor.findOne({ _id: vendorId, orgId: actor.orgId });
      if (!vendor) throw notFound();

      if (actor.role === ROLES.VENDOR_MANAGER) {
        if (!worksAt(actor, vendor._id)) throw notFound(); // another stall: looks missing
        if ('isActive' in changes) throw forbidden('Only an org admin can open or close a vendor');
      }

      const deactivating = changes.isActive === false && vendor.isActive;
      vendor.set(changes);
      await vendor.save();

      // A closed-down stall's staff lose access with it (SPEC gap review #18).
      if (deactivating) {
        const staff = await User.find(
          {
            orgId: actor.orgId,
            vendorId: vendor._id,
            role: { $in: VENDOR_ROLES },
            status: 'active',
          },
          { _id: 1 },
        );
        const ids = staff.map((s) => s._id);
        if (ids.length > 0) {
          await User.updateMany({ orgId: actor.orgId, _id: { $in: ids } }, { status: 'disabled' });
          await revokeSessions(ids, 'disabled', now());
        }
      }
      return vendorView(vendor, await timezoneOf(actor.orgId), now());
    },

    /**
     * "Pause new orders": the kitchen is overwhelmed (or out of gas).
     * Orders already placed carry on; only NEW checkouts are refused (Phase 6).
     */
    async setPaused(actor, vendorId, paused) {
      const vendor = await Vendor.findOne({ _id: vendorId, orgId: actor.orgId });
      if (!vendor) throw notFound();
      if (actor.role !== ROLES.ORG_ADMIN && !worksAt(actor, vendor._id)) throw notFound();
      vendor.ordersPaused = paused;
      await vendor.save();
      return vendorView(vendor, await timezoneOf(actor.orgId), now());
    },
  };
}

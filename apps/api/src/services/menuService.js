import { ROLES, VENDOR_ROLES } from '@trayline/shared';
import { MenuItem, Org, PatientPass, Vendor } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { localParts } from '../lib/openingHours.js';

// ─────────────────────────────────────────────────────────────────────────────
// Menu items + stock.
//
//   org_admin       → manage any vendor's menu
//   vendor_manager  → manage their own vendor's menu
//   kitchen_staff   → only mark items available/sold out and adjust stock
//                     (e.g. after walk-in counter sales), own vendor only
//   everyone        → read the menu of active vendors
//
// DAILY STOCK, lazily: we don't run a midnight job. When an item is read and its
// stock was last refilled on an EARLIER local day (org timezone), it's refilled
// to dailyStock right then. A conditional update makes the refill happen once
// even if many people open the menu at the same moment.
// ─────────────────────────────────────────────────────────────────────────────

const notFound = () =>
  new AppError({ status: 404, code: 'ITEM_NOT_FOUND', message: 'Menu item not found' });
const vendorNotFound = () =>
  new AppError({ status: 404, code: 'VENDOR_NOT_FOUND', message: 'Vendor not found' });

/** Can this staff member manage this vendor's menu? (admins: any vendor in their org) */
const manages = (actor, vendorId) =>
  actor.role === ROLES.ORG_ADMIN || actor.vendorId?.toString() === vendorId.toString();

/**
 * Refill stock if the last refill was on an earlier local day. Mutates `item`.
 * Exported for Phase 6 (checkout refreshes stock before decrementing it).
 */
export async function refreshDailyStock(item, timezone, now, session = undefined) {
  if (item.dailyStock === null) return item; // unlimited: nothing to refill
  const today = localParts(now, timezone).date;
  const lastRefill = item.stockResetAt ? localParts(item.stockResetAt, timezone).date : null;
  if (lastRefill === today && item.stockLeft !== null) return item;

  // Only the first request to see "yesterday's stock" performs the refill.
  await MenuItem.updateOne(
    { _id: item._id, orgId: item.orgId, stockResetAt: item.stockResetAt ?? null },
    { $set: { stockLeft: item.dailyStock, stockResetAt: now } },
    { session },
  );
  item.stockLeft = item.dailyStock;
  item.stockResetAt = now;
  return item;
}

function itemView(item, dietCode) {
  const soldOut = !item.isAvailable || item.stockLeft === 0;
  return {
    id: item._id.toString(),
    vendorId: item.vendorId.toString(),
    name: item.name,
    description: item.description,
    pricePaise: item.pricePaise,
    imageUrl: item.imageUrl ?? null,
    category: item.category,
    isVeg: item.isVeg,
    tags: item.tags,
    suitableDiets: item.suitableDiets,
    dailyStock: item.dailyStock,
    stockLeft: item.stockLeft, // null = unlimited
    isAvailable: item.isAvailable,
    soldOut,
    // Only for hospital patients: may THEY order it? (enforced again at checkout)
    ...(dietCode && {
      suitableForMe: dietCode !== 'nil_by_mouth' && item.suitableDiets.includes(dietCode),
    }),
  };
}

/** @param {{ now?: () => Date }} [deps] */
export function createMenuService({ now = () => new Date() } = {}) {
  async function timezoneOf(orgId) {
    return (await Org.findById(orgId, { timezone: 1 })).timezone;
  }

  async function dietCodeOf(actor) {
    if (actor.kind !== 'patient') return null;
    const pass = await PatientPass.findOne({ orgId: actor.orgId, userId: actor.id, active: true });
    return pass?.dietCode ?? null;
  }

  async function findItemForStaff(actor, itemId) {
    const item = await MenuItem.findOne({ _id: itemId, orgId: actor.orgId });
    if (!item || !manages(actor, item.vendorId)) throw notFound();
    return item;
  }

  return {
    /** The menu of one vendor, as the CURRENT user sees it. */
    async listForVendor(actor, vendorId) {
      const vendor = await Vendor.findOne({ _id: vendorId, orgId: actor.orgId });
      const isStaff = actor.role === ROLES.ORG_ADMIN || VENDOR_ROLES.includes(actor.role);
      if (!vendor || (!vendor.isActive && !isStaff)) throw vendorNotFound();

      const [items, tz, dietCode] = await Promise.all([
        MenuItem.find({ orgId: actor.orgId, vendorId }).sort({ category: 1, name: 1 }),
        timezoneOf(actor.orgId),
        dietCodeOf(actor),
      ]);
      const at = now();
      await Promise.all(items.map((i) => refreshDailyStock(i, tz, at)));
      return items.map((i) => itemView(i, dietCode));
    },

    async create(actor, input) {
      if (!manages(actor, input.vendorId)) throw vendorNotFound();
      if (!(await Vendor.exists({ _id: input.vendorId, orgId: actor.orgId }))) {
        throw vendorNotFound();
      }
      const item = await MenuItem.create({
        ...input,
        orgId: actor.orgId,
        stockLeft: input.dailyStock, // a new item starts the day full
        stockResetAt: input.dailyStock === null ? undefined : now(),
      });
      return itemView(item);
    },

    async update(actor, itemId, changes) {
      const item = await findItemForStaff(actor, itemId);
      item.set(changes);
      // Changing the daily limit refills today's stock to the new limit.
      if ('dailyStock' in changes) {
        item.stockLeft = changes.dailyStock;
        item.stockResetAt = changes.dailyStock === null ? undefined : now();
      }
      await item.save();
      return itemView(item);
    },

    async remove(actor, itemId) {
      const item = await findItemForStaff(actor, itemId);
      // Safe: past orders keep their own snapshot of name and price.
      await MenuItem.deleteOne({ _id: item._id, orgId: actor.orgId });
    },

    /** Kitchen: "sold out" / "back on". */
    async setAvailability(actor, itemId, isAvailable) {
      const item = await findItemForStaff(actor, itemId);
      item.isAvailable = isAvailable;
      await item.save();
      return itemView(item);
    },

    /** Kitchen: correct today's count (e.g. the counter sold 5 to walk-in customers). */
    async setStockLeft(actor, itemId, stockLeft) {
      const item = await findItemForStaff(actor, itemId);
      if (item.dailyStock === null) {
        throw new AppError({
          status: 400,
          code: 'UNLIMITED_ITEM',
          message: 'This item has no daily stock limit',
        });
      }
      item.stockLeft = Math.min(stockLeft, item.dailyStock);
      item.stockResetAt = now();
      await item.save();
      return itemView(item);
    },
  };
}

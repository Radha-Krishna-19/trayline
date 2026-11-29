import mongoose from 'mongoose';
import { ORDER_STATUS as S, ROLES, VENDOR_ROLES } from '@trayline/shared';
import { MenuItem, Order, SlotBooking, User } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { canTransition, UNDOABLE } from '../lib/orderStateMachine.js';
import { MAX_OTP_ATTEMPTS, otpMatches, pickupOtp } from '../lib/pickupOtp.js';

// ─────────────────────────────────────────────────────────────────────────────
// After checkout: the kitchen flow, cancelling, pickup with OTP, expiry.
//
// Every status change is ATOMIC: "change PLACED → PREPARING only if it is still
// PLACED". Two cooks tapping the same ticket at once → one wins, the other gets
// 409, and history never records a jump that didn't happen.
// ─────────────────────────────────────────────────────────────────────────────

export const UNDO_WINDOW_MS = 10_000;
export const EXPIRE_AFTER_MS = 30 * 60_000; // READY but not collected 30 min after the slot

const notFound = () =>
  new AppError({ status: 404, code: 'ORDER_NOT_FOUND', message: 'Order not found' });
const badTransition = (from, to) =>
  new AppError({
    status: 409,
    code: 'INVALID_TRANSITION',
    message: `An order that is ${from} can't become ${to}`,
  });

const isStaff = (actor) => actor.role === ROLES.ORG_ADMIN || VENDOR_ROLES.includes(actor.role);

/** Which orders may this actor see? (org scope always; then by role) */
function scopeFilter(actor) {
  const filter = { orgId: actor.orgId };
  if (actor.role === ROLES.ORG_ADMIN) return filter;
  if (VENDOR_ROLES.includes(actor.role)) return { ...filter, vendorId: actor.vendorId };
  if (actor.role === ROLES.FRONT_DESK) return { ...filter, placedBy: actor.id }; // orders they placed for patients
  return { ...filter, customerId: actor.id }; // customers: their own only
}

/**
 * @param {{ env: { JWT_ACCESS_SECRET: string }, now?: () => Date }} deps
 */
export function createOrderService({ env, realtime, now = () => new Date() }) {
  const otpSecret = env.JWT_ACCESS_SECRET;

  /** Customer view includes the pickup OTP once READY; staff views never do. */
  function view(order, actor) {
    const v = {
      id: order._id.toString(),
      vendorId: order.vendorId.toString(),
      customerId: order.customerId.toString(),
      placedBy: order.placedBy.toString(),
      items: order.items.map(({ menuItemId, name, pricePaise, qty }) => ({
        menuItemId: menuItemId.toString(),
        name,
        pricePaise,
        qty,
      })),
      totalPaise: order.totalPaise,
      slotStart: order.slotStart,
      note: order.note ?? null,
      status: order.status,
      statusHistory: order.statusHistory.map(({ status, at, reason, undo }) => ({
        status,
        at,
        reason: reason ?? null,
        undo: Boolean(undo),
      })),
      payment: { method: order.payment.method, status: order.payment.status },
      createdAt: order.createdAt,
    };
    const ownsIt = order.customerId.equals(actor.id) || order.placedBy.equals(actor.id);
    if (order.status === S.READY && ownsIt && !isStaff(actor)) {
      v.pickupOtp = pickupOtp(order._id.toString(), otpSecret);
    }
    return v;
  }

  /** Tell live screens (after the change is saved), then answer the caller. */
  function published(order, actor) {
    realtime?.orderChanged(order);
    return view(order, actor);
  }

  async function findScoped(actor, orderId) {
    const order = await Order.findOne({ _id: orderId, ...scopeFilter(actor) });
    if (!order) throw notFound();
    return order;
  }

  /**
   * Atomic transition: only succeeds if the order is STILL in `from`.
   * @returns the updated order
   */
  async function transition(actor, order, to, { reason, undo, extra = {}, session } = {}) {
    const updated = await Order.findOneAndUpdate(
      { _id: order._id, orgId: actor.orgId, status: order.status },
      {
        $set: { status: to, ...extra },
        $push: { statusHistory: { status: to, by: actor.id, at: now(), reason, undo } },
      },
      { returnDocument: 'after', session },
    );
    if (!updated)
      throw new AppError({
        status: 409,
        code: 'ORDER_CHANGED',
        message: 'This order was just updated by someone else',
      });
    return updated;
  }

  /** Give back what a cancelled order had taken: its slot place and its stock. */
  async function release(order, session) {
    await SlotBooking.updateOne(
      {
        orgId: order.orgId,
        vendorId: order.vendorId,
        slotStart: order.slotStart,
        count: { $gt: 0 },
      },
      { $inc: { count: -1 } },
      { session },
    );
    for (const line of order.items) {
      // Pipeline update: stockLeft = min(stockLeft + qty, dailyStock); unlimited items untouched.
      await MenuItem.updateOne(
        { _id: line.menuItemId, orgId: order.orgId, stockLeft: { $ne: null } },
        [{ $set: { stockLeft: { $min: [{ $add: ['$stockLeft', line.qty] }, '$dailyStock'] } } }],
        { session, updatePipeline: true }, // Mongoose 9 makes pipeline updates opt-in
      );
    }
  }

  /** READY orders nobody collected in time become EXPIRED (no-show). Run lazily on reads. */
  async function expireStale(orgId) {
    const cutoff = new Date(now().getTime() - EXPIRE_AFTER_MS);
    const stale = await Order.find(
      { orgId, status: S.READY, slotStart: { $lt: cutoff } },
      { _id: 1, customerId: 1 },
    );
    for (const o of stale) {
      const expired = await Order.findOneAndUpdate(
        { _id: o._id, orgId, status: S.READY },
        {
          $set: { status: S.EXPIRED },
          $push: {
            statusHistory: { status: S.EXPIRED, at: now(), reason: 'not collected in time' },
          },
        },
        { returnDocument: 'after' },
      );
      if (expired) {
        realtime?.orderChanged(expired);
        await User.updateOne({ _id: o.customerId, orgId }, { $inc: { noShowCount: 1 } });
      }
    }
  }

  return {
    view,

    async list(actor, { status, vendorId }) {
      await expireStale(actor.orgId);
      const filter = scopeFilter(actor);
      if (status) filter.status = status;
      if (vendorId && actor.role === ROLES.ORG_ADMIN) filter.vendorId = vendorId;
      const orders = await Order.find(filter).sort({ slotStart: 1, createdAt: 1 }).limit(200);
      return orders.map((o) => view(o, actor));
    },

    async mine(actor) {
      await expireStale(actor.orgId);
      const orders = await Order.find(scopeFilter(actor)).sort({ createdAt: -1 }).limit(50);
      return orders.map((o) => view(o, actor));
    },

    async get(actor, orderId) {
      await expireStale(actor.orgId);
      return view(await findScoped(actor, orderId), actor);
    },

    /** Kitchen: PLACED → PREPARING → READY. */
    async advance(actor, orderId, to) {
      const order = await findScoped(actor, orderId);
      if (!isStaff(actor) || !canTransition(order.status, to, 'staff'))
        throw badTransition(order.status, to);
      return published(await transition(actor, order, to), actor);
    },

    /** Undo a kitchen mis-tap within 10 seconds (same person, last step only). */
    async undo(actor, orderId) {
      const order = await findScoped(actor, orderId);
      const last = order.statusHistory.at(-1);
      const back = UNDOABLE[order.status];
      const recent = last && now().getTime() - last.at.getTime() <= UNDO_WINDOW_MS;
      if (!isStaff(actor) || !back || !recent || !last.by?.equals(actor.id) || last.undo) {
        throw new AppError({ status: 409, code: 'CANNOT_UNDO', message: 'Nothing to undo' });
      }
      return published(await transition(actor, order, back, { undo: true }), actor);
    },

    /** Customer (only while PLACED) or staff (PLACED/PREPARING). Gives back slot + stock. */
    async cancel(actor, orderId, { reason }) {
      const order = await findScoped(actor, orderId);
      const who = isStaff(actor) ? 'staff' : 'customer';
      if (!canTransition(order.status, S.CANCELLED, who))
        throw badTransition(order.status, S.CANCELLED);
      if (who === 'staff' && !reason) {
        throw new AppError({
          status: 400,
          code: 'REASON_REQUIRED',
          message: 'Staff must give a reason to cancel',
        });
      }
      let updated;
      await mongoose.connection.transaction(async (session) => {
        updated = await transition(actor, order, S.CANCELLED, { reason, session });
        await release(order, session);
      });
      return published(updated, actor);
    },

    /** Pickup: staff types the OTP the customer shows. Limited attempts. */
    async collect(actor, orderId, { otp }) {
      const order = await findScoped(actor, orderId);
      if (!isStaff(actor) || order.status !== S.READY)
        throw badTransition(order.status, S.COLLECTED);
      // Claim ONE attempt atomically BEFORE checking the code ("attempts < 5, then +1"
      // in a single step). Checking first and counting afterwards let 40 parallel
      // guesses all be checked; now at most 5 guesses are ever compared.
      const claimed = await Order.findOneAndUpdate(
        {
          _id: order._id,
          orgId: actor.orgId,
          status: S.READY,
          otpAttempts: { $lt: MAX_OTP_ATTEMPTS },
        },
        { $inc: { otpAttempts: 1 } },
      );
      if (!claimed) {
        throw new AppError({
          status: 423,
          code: 'OTP_LOCKED',
          message: 'Too many wrong codes. Use a manager override.',
        });
      }
      if (!otpMatches(order._id.toString(), otpSecret, otp)) {
        throw new AppError({ status: 400, code: 'WRONG_OTP', message: 'That code is not right' });
      }
      return published(
        await transition(actor, order, S.COLLECTED, { extra: { 'payment.status': 'paid' } }),
        actor,
      );
    },

    /** Customer's phone died: hand over without OTP, with a REQUIRED reason (audit trail). */
    async collectOverride(actor, orderId, { reason }) {
      const order = await findScoped(actor, orderId);
      if (
        ![ROLES.ORG_ADMIN, ROLES.VENDOR_MANAGER].includes(actor.role) ||
        order.status !== S.READY
      ) {
        throw new AppError({
          status: 403,
          code: 'FORBIDDEN',
          message: 'Only a manager can hand over without the code',
        });
      }
      return published(
        await transition(actor, order, S.COLLECTED, {
          reason: `override: ${reason}`,
          extra: { 'payment.status': 'paid' },
        }),
        actor,
      );
    },
  };
}

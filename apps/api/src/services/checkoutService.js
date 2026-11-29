import mongoose from 'mongoose';
import { ORDER_STATUS, ROLES } from '@trayline/shared';
import { MenuItem, Order, Org, PatientPass, SlotBooking, User, Vendor } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { isBookableSlot, upcomingSlots } from '../lib/slots.js';
import { ACTIVE_STATUSES } from '../lib/orderStateMachine.js';
import { refreshDailyStock } from './menuService.js';

// ─────────────────────────────────────────────────────────────────────────────
// CHECKOUT: the most important code in Trayline.
//
// One cart can hold items from several vendors → one order per vendor.
// For EACH vendor order, inside ONE transaction:
//   1. the pickup slot must still have room     → atomic "count < capacity" + 1
//   2. every item must still be in stock         → atomic "stockLeft >= qty" − qty
//   3. the order is created with a PRICE SNAPSHOT from the database
// If anything fails (slot full, last dosa gone, diet not allowed…), the whole
// transaction is rolled back: no half-booked slot, no lost stock, no order.
//
// Idempotency: the client sends an Idempotency-Key header. Retrying the same
// checkout (double-tap, flaky network) returns the SAME orders, never new ones.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_ACTIVE_ORDERS = 3;

const conflict = (code, message, details) => new AppError({ status: 409, code, message, details });

/** A failure inside the transaction that should abort it with this client error. */
class CheckoutError extends AppError {}

/**
 * @param {{ now?: () => Date }} [deps]
 */
export function createCheckoutService({
  now = () => new Date(),
  allowTestPayments = true,
  realtime,
} = {}) {
  /** Who is the customer, and what may they order? Handles "ward staff for a patient". */
  async function resolveCustomer(actor, input) {
    if (input.forPatientId) {
      if (![ROLES.FRONT_DESK, ROLES.ORG_ADMIN].includes(actor.role)) {
        throw new AppError({
          status: 403,
          code: 'FORBIDDEN',
          message: "You can't order for others",
        });
      }
      const patient = await User.findOne({
        _id: input.forPatientId,
        orgId: actor.orgId,
        kind: 'patient',
        status: 'active',
      });
      if (!patient) {
        throw new AppError({
          status: 404,
          code: 'PATIENT_NOT_FOUND',
          message: 'Patient not found',
        });
      }
      return patient;
    }
    if (actor.role !== ROLES.CUSTOMER) {
      throw new AppError({
        status: 403,
        code: 'FORBIDDEN',
        message: 'Only customers place orders',
      });
    }
    const user = await User.findOne({ _id: actor.id, orgId: actor.orgId });
    if (user.kind === 'member' && !user.emailVerified) {
      throw new AppError({
        status: 403,
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Verify your email before your first order',
      });
    }
    return user;
  }

  /** A patient's diet code (set by clinical staff), or null for everyone else. */
  async function dietCodeFor(customer, at) {
    if (customer.kind !== 'patient') return null;
    const pass = await PatientPass.findOne({
      orgId: customer.orgId,
      userId: customer._id,
      active: true,
      dischargeAt: { $gt: at },
    });
    if (!pass)
      throw new AppError({
        status: 403,
        code: 'PASS_INACTIVE',
        message: 'Patient pass is not active',
      });
    if (pass.dietCode === 'nil_by_mouth') {
      throw new AppError({
        status: 403,
        code: 'NIL_BY_MOUTH',
        message:
          'This patient may not eat or drink right now (nil by mouth). Please ask the nurse.',
      });
    }
    return pass.dietCode;
  }

  /**
   * Price and check one vendor's part of the cart. Used by both quote (no writes)
   * and checkout (inside the transaction). Throws CheckoutError on a problem.
   */
  async function priceVendorOrder({ orgId, timezone, vendorOrder, dietCode, at, session }) {
    const vendor = await Vendor.findOne({ _id: vendorOrder.vendorId, orgId }).session(
      session ?? null,
    );
    if (!vendor?.isActive)
      throw new CheckoutError({
        status: 404,
        code: 'VENDOR_NOT_FOUND',
        message: 'Vendor not found',
      });
    if (vendor.ordersPaused) {
      throw new CheckoutError({
        status: 409,
        code: 'VENDOR_PAUSED',
        message: `${vendor.name} isn't taking orders right now`,
      });
    }
    const slotStart = new Date(vendorOrder.slotStart);
    if (!isBookableSlot(vendor, slotStart, at, timezone)) {
      throw new CheckoutError({
        status: 409,
        code: 'SLOT_UNAVAILABLE',
        message: 'That pickup time is no longer available',
      });
    }

    const ids = vendorOrder.items.map((l) => l.menuItemId);
    const items = await MenuItem.find({ orgId, vendorId: vendor._id, _id: { $in: ids } }).session(
      session ?? null,
    );
    const byId = new Map(items.map((i) => [i._id.toString(), i]));
    const lines = [];
    const problems = [];
    for (const line of vendorOrder.items) {
      const item = byId.get(line.menuItemId);
      if (!item || !item.isAvailable) {
        problems.push({ menuItemId: line.menuItemId, problem: 'unavailable' });
        continue;
      }
      await refreshDailyStock(item, timezone, at, session);
      if (item.stockLeft !== null && item.stockLeft < line.qty) {
        problems.push({
          menuItemId: line.menuItemId,
          name: item.name,
          problem: 'not_enough_stock',
          stockLeft: item.stockLeft,
        });
      }
      if (dietCode && !item.suitableDiets.includes(dietCode)) {
        problems.push({
          menuItemId: line.menuItemId,
          name: item.name,
          problem: 'not_suitable_for_diet',
        });
      }
      // PRICE SNAPSHOT: from the database, never from the client.
      lines.push({
        item,
        menuItemId: item._id,
        name: item.name,
        pricePaise: item.pricePaise,
        qty: line.qty,
      });
    }
    if (problems.length > 0) {
      throw new CheckoutError({
        status: 409,
        code: problems.some((p) => p.problem === 'not_suitable_for_diet')
          ? 'DIET_NOT_SUITABLE'
          : 'ITEMS_UNAVAILABLE',
        message: 'Some items in your cart changed. Please review them.',
        details: problems,
      });
    }
    const totalPaise = lines.reduce((sum, l) => sum + l.pricePaise * l.qty, 0);
    return { vendor, slotStart, lines, totalPaise };
  }

  const publicLines = (lines) =>
    lines.map(({ menuItemId, name, pricePaise, qty }) => ({
      menuItemId: menuItemId.toString(),
      name,
      pricePaise,
      qty,
    }));

  return {
    /** Bookable pickup slots for today, with remaining capacity. */
    async slots(actor, vendorId) {
      const [vendor, org] = await Promise.all([
        Vendor.findOne({ _id: vendorId, orgId: actor.orgId, isActive: true }),
        Org.findById(actor.orgId, { timezone: 1 }),
      ]);
      if (!vendor)
        throw new AppError({ status: 404, code: 'VENDOR_NOT_FOUND', message: 'Vendor not found' });
      const slots = upcomingSlots(vendor, now(), org.timezone);
      const booked = await SlotBooking.find({
        orgId: actor.orgId,
        vendorId: vendor._id,
        slotStart: { $in: slots.map((s) => s.start) },
      });
      const counts = new Map(booked.map((b) => [b.slotStart.getTime(), b.count]));
      return {
        ordersPaused: vendor.ordersPaused,
        slots: slots.map((s) => {
          const remaining = vendor.slotCapacity - (counts.get(s.start.getTime()) ?? 0);
          return {
            start: s.start,
            end: s.end,
            remaining,
            available: remaining > 0 && !vendor.ordersPaused,
          };
        }),
      };
    },

    /**
     * QUOTE: check and price the cart WITHOUT ordering. The app shows this
     * ("price changed", "sold out", "not for your diet") before the customer confirms.
     */
    async quote(actor, input) {
      const at = now();
      const customer = await resolveCustomer(actor, input);
      const [org, dietCode] = await Promise.all([
        Org.findById(actor.orgId),
        dietCodeFor(customer, at),
      ]);
      const orders = [];
      for (const vendorOrder of input.orders) {
        const priced = await priceVendorOrder({
          orgId: actor.orgId,
          timezone: org.timezone,
          vendorOrder,
          dietCode,
          at,
        });
        orders.push({
          vendorId: priced.vendor._id.toString(),
          slotStart: priced.slotStart,
          items: publicLines(priced.lines),
          totalPaise: priced.totalPaise,
        });
      }
      return { orders, totalPaise: orders.reduce((s, o) => s + o.totalPaise, 0) };
    },

    /** CHECKOUT. Returns { orders, replayed }. */
    async checkout(actor, input, idempotencyKey) {
      const at = now();
      const customer = await resolveCustomer(actor, input);

      // 1. Same key already used by this customer → return those orders (no duplicates).
      const previous = await Order.find({
        orgId: actor.orgId,
        customerId: customer._id,
        idempotencyKey,
      });
      if (previous.length > 0) return { orders: previous, replayed: true };

      // 2. Payment method rules.
      if (input.paymentMethod === 'patient_account' && customer.kind !== 'patient') {
        throw new AppError({
          status: 400,
          code: 'PAYMENT_NOT_ALLOWED',
          message: 'Only patients can bill to a patient account',
        });
      }

      // 3. Test payments are a demo feature: switched off in production.
      if (input.paymentMethod === 'test_payment' && !allowTestPayments) {
        throw new AppError({
          status: 400,
          code: 'PAYMENT_NOT_ALLOWED',
          message: 'Test payments are disabled here',
        });
      }

      const [org, dietCode] = await Promise.all([
        Org.findById(actor.orgId),
        dietCodeFor(customer, at),
      ]);
      const created = [];
      let replayed = false;
      try {
        await mongoose.connection.transaction(async (session) => {
          created.length = 0; // the driver may retry the whole callback on a transient error

          // Abuse limit: max 3 active orders. Checked INSIDE the transaction, after
          // "touching" the customer's own record: two checkouts by the same customer
          // at the same moment now both write that record, MongoDB reports a write
          // conflict, one transaction retries, and its retry SEES the other's orders.
          // (A count before the transaction let 8 parallel checkouts all pass.)
          await User.updateOne(
            { _id: customer._id, orgId: actor.orgId },
            { $inc: { checkoutSeq: 1 } },
            { session },
          );
          // A double-tap that waited for its twin: hand back the twin's orders.
          const twin = await Order.find({
            orgId: actor.orgId,
            customerId: customer._id,
            idempotencyKey,
          }).session(session);
          replayed = twin.length > 0;
          if (replayed) {
            created.push(...twin);
            return;
          }
          const active = await Order.countDocuments({
            orgId: actor.orgId,
            customerId: customer._id,
            status: { $in: ACTIVE_STATUSES },
          }).session(session);
          if (active + input.orders.length > MAX_ACTIVE_ORDERS) {
            throw new CheckoutError({
              status: 409,
              code: 'TOO_MANY_ACTIVE_ORDERS',
              message: `You can have at most ${MAX_ACTIVE_ORDERS} active orders`,
            });
          }
          for (const vendorOrder of input.orders) {
            const priced = await priceVendorOrder({
              orgId: actor.orgId,
              timezone: org.timezone,
              vendorOrder,
              dietCode,
              at,
              session,
            });

            // a) Book the slot: +1 ONLY IF count < capacity (atomic). If the slot is
            //    full the filter doesn't match, the upsert tries to INSERT a second
            //    counter for the same slot, and the unique index refuses → "full".
            await SlotBooking.findOneAndUpdate(
              {
                orgId: actor.orgId,
                vendorId: priced.vendor._id,
                slotStart: priced.slotStart,
                count: { $lt: priced.vendor.slotCapacity },
              },
              { $inc: { count: 1 } },
              { upsert: true, session, returnDocument: 'after' },
            );

            // b) Take the stock: −qty ONLY IF enough is left (atomic, per item).
            for (const line of priced.lines) {
              if (line.item.stockLeft === null) continue; // unlimited
              const taken = await MenuItem.updateOne(
                { _id: line.menuItemId, orgId: actor.orgId, stockLeft: { $gte: line.qty } },
                { $inc: { stockLeft: -line.qty } },
                { session },
              );
              if (taken.modifiedCount === 0) {
                throw new CheckoutError({
                  status: 409,
                  code: 'ITEMS_UNAVAILABLE',
                  message: `${line.name} just sold out`,
                  details: [
                    {
                      menuItemId: line.menuItemId.toString(),
                      name: line.name,
                      problem: 'not_enough_stock',
                    },
                  ],
                });
              }
            }

            // c) The order, with the price snapshot.
            const [order] = await Order.create(
              [
                {
                  orgId: actor.orgId,
                  vendorId: priced.vendor._id,
                  customerId: customer._id,
                  placedBy: actor.id,
                  items: publicLines(priced.lines),
                  totalPaise: priced.totalPaise,
                  slotStart: priced.slotStart,
                  note: vendorOrder.note,
                  status: ORDER_STATUS.PLACED,
                  statusHistory: [{ status: ORDER_STATUS.PLACED, by: actor.id, at }],
                  idempotencyKey,
                  payment: {
                    method: input.paymentMethod,
                    // Mock gateway: a "test payment" succeeds instantly (v1, SPEC §4.12).
                    status: input.paymentMethod === 'test_payment' ? 'paid' : 'pending',
                  },
                },
              ],
              { session },
            );
            created.push(order);
          }
        });
      } catch (err) {
        if (err instanceof CheckoutError) throw err;
        if (err.code === 11000 && /SlotBooking|slotStart/i.test(err.message)) {
          throw conflict('SLOT_FULL', 'That pickup time just filled up. Please pick another.');
        }
        if (err.code === 11000 && /idempotencyKey/.test(err.message)) {
          // Two identical requests raced: the other one won. Return its orders.
          const winner = await Order.find({
            orgId: actor.orgId,
            customerId: customer._id,
            idempotencyKey,
          });
          return { orders: winner, replayed: true };
        }
        throw err;
      }
      if (!replayed) created.forEach((order) => realtime?.orderChanged(order));
      return { orders: created, replayed };
    },
  };
}

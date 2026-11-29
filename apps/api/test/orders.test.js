import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { ORDER_STATUS as S } from '@trayline/shared';
import { Org, User, Vendor, MenuItem, Order, SlotBooking } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { zonedToUtc } from '../src/lib/zonedTime.js';
import { upcomingSlots } from '../src/lib/slots.js';
import { canTransition } from '../src/lib/orderStateMachine.js';
import { pickupOtp, otpMatches } from '../src/lib/pickupOtp.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();

// A controllable clock: Tuesday 1 Dec 2026, 09:00 IST (03:30 UTC).
let nowMs = Date.parse('2026-12-01T03:30:00Z');
const clock = () => new Date(nowMs);
const { app, env } = buildTestApp({ clock });
const IST = 'Asia/Kolkata';
const PASSWORD = 'correct-horse-battery';
const ist = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return zonedToUtc('2026-12-01', h * 60 + m, IST).toISOString();
};

const send = (agent, method, url, body, headers = {}) => {
  let r = agent[method](url).set('Origin', ORIGIN);
  for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
  return r.send(body);
};
let keySeq = 0;
const newKey = () => `test-key-${Date.now()}-${(keySeq += 1)}`;
const checkout = (agent, body, key = newKey()) =>
  send(agent, 'post', '/api/v1/orders/checkout', body, { 'Idempotency-Key': key });

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
let amrita, hospital, dosa, tiny, ward;
let masala, vada, tinyItem, idli, sweet;
let cook, manager, desk;
let userSeq = 0;

async function makeUser(org, over = {}) {
  userSeq += 1;
  return User.create({
    orgId: org._id,
    name: `User ${userSeq}`,
    email: `u${userSeq}@${org.slug}.test`,
    passwordHash: await hashPassword(PASSWORD, 4),
    joinedVia: 'seed',
    emailVerified: true,
    ...over,
  });
}
async function loginAs(u, org) {
  const agent = request.agent(app);
  const res = await send(agent, 'post', '/api/v1/auth/login', {
    orgSlug: org.slug,
    email: u.email,
    password: PASSWORD,
  });
  expect(res.status).toBe(200);
  return agent;
}
const newStudent = async () => loginAs(await makeUser(amrita), amrita);
const cart = (vendor, lines, slot = ist('09:20'), payment = 'counter', extra = {}) => ({
  orders: [
    {
      vendorId: vendor._id.toString(),
      slotStart: slot,
      items: lines.map(([item, qty]) => ({ menuItemId: item._id.toString(), qty })),
    },
  ],
  paymentMethod: payment,
  ...extra,
});

async function admitPatient(dietCode) {
  const d = await loginAs(desk, hospital);
  const res = await send(d, 'post', '/api/v1/patient-passes', {
    uhid: `P-${Date.now()}-${(userSeq += 1)}`,
    name: 'Patient',
    ward: 'W1',
    bed: 'B1',
    dietCode,
    dischargeAt: new Date(Date.now() + 5 * 864e5).toISOString(),
  });
  const phone = request.agent(app);
  const login = await send(phone, 'post', '/api/v1/auth/patient-pass', {
    token: res.body.link.split('/').pop(),
  });
  return { phone, patientId: login.body.user.id };
}

beforeAll(async () => {
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  [amrita, hospital] = await Org.create([
    { name: 'Amrita', slug: 'amrita', type: 'college', status: 'active' },
    { name: 'City Hospital', slug: 'city-hospital', type: 'hospital', status: 'active' },
  ]);
  const hours = EVERY_DAY.map((day) => ({ day, open: '08:00', close: '22:00' }));
  [dosa, tiny, ward] = await Vendor.create([
    { orgId: amrita._id, name: 'Dosa Corner', slug: 'dosa', hours, slotCapacity: 50 },
    { orgId: amrita._id, name: 'Tiny Stall', slug: 'tiny', hours, slotCapacity: 1 },
    { orgId: hospital._id, name: 'Ward Kitchen', slug: 'ward', hours, slotCapacity: 50 },
  ]);
  const item = (org, vendor, name, price, over = {}) => ({
    orgId: org._id,
    vendorId: vendor._id,
    name,
    pricePaise: price,
    category: 'Food',
    isVeg: true,
    ...over,
  });
  [masala, vada, tinyItem, idli, sweet] = await MenuItem.create([
    item(amrita, dosa, 'Masala Dosa', 6000),
    item(amrita, dosa, 'Vada', 2500, { dailyStock: 1, stockLeft: 1, stockResetAt: clock() }),
    item(amrita, tiny, 'Tea', 1000),
    item(hospital, ward, 'Idli', 3000, { suitableDiets: ['normal', 'diabetic'] }),
    item(hospital, ward, 'Gulab Jamun', 4000, { suitableDiets: ['normal'] }),
  ]);
  cook = await makeUser(amrita, { role: 'kitchen_staff', vendorId: dosa._id });
  manager = await makeUser(amrita, { role: 'vendor_manager', vendorId: dosa._id });
  desk = await makeUser(hospital, { role: 'front_desk' });
});

// ─── Pure logic ─────────────────────────────────────────────────────────────
describe('time, slots, state machine, OTP (pure logic)', () => {
  it('local India time → UTC instant', () => {
    expect(zonedToUtc('2026-12-01', 12 * 60 + 30, IST).toISOString()).toBe(
      '2026-12-01T07:00:00.000Z',
    );
  });

  it('slots start after the lead time, on slot boundaries', () => {
    const slots = upcomingSlots(dosa, clock(), IST);
    expect(slots[0].start.toISOString()).toBe(ist('09:20')); // 09:00 + 15 min lead → 09:20
    expect(slots.at(-1).start.toISOString()).toBe(ist('21:50'));
  });

  it('a night window that opened yesterday still offers slots after midnight', () => {
    const night = {
      hours: [{ day: 1, open: '22:00', close: '06:00' }],
      holidays: [],
      slotMinutes: 30,
      minLeadMinutes: 0,
    };
    const at = new Date('2026-11-30T20:00:00Z'); // Tue 01:30 IST
    expect(upcomingSlots(night, at, IST).map((s) => s.start.toISOString())[0]).toBe(
      '2026-11-30T20:00:00.000Z',
    );
  });

  it('state machine: allowed and refused transitions', () => {
    expect(canTransition(S.PLACED, S.PREPARING, 'staff')).toBe(true);
    expect(canTransition(S.PLACED, S.READY, 'staff')).toBe(false); // no skipping
    expect(canTransition(S.PREPARING, S.CANCELLED, 'customer')).toBe(false);
    expect(canTransition(S.COLLECTED, S.PLACED, 'staff')).toBe(false); // final
    expect(canTransition(S.READY, S.EXPIRED, 'system')).toBe(true);
  });

  it('pickup OTP: 4 digits, stable per order, different across orders', () => {
    const a = pickupOtp('order-a', 'secret');
    expect(a).toMatch(/^\d{4}$/);
    expect(pickupOtp('order-a', 'secret')).toBe(a);
    expect(otpMatches('order-a', 'secret', a)).toBe(true);
    expect(otpMatches('order-a', 'secret', '12')).toBe(false);
  });
});

// ─── Checkout ───────────────────────────────────────────────────────────────
describe('checkout', () => {
  it('slots endpoint lists today with remaining capacity', async () => {
    const s = await newStudent();
    const res = await s.get(`/api/v1/orders/slots?vendorId=${dosa._id}`);
    expect(res.body.slots[0]).toMatchObject({ remaining: 50, available: true });
  });

  it('quote prices from the DATABASE, without ordering', async () => {
    const s = await newStudent();
    const res = await send(s, 'post', '/api/v1/orders/quote', cart(dosa, [[masala, 2]]));
    expect(res.body.totalPaise).toBe(12000);
    expect(await Order.countDocuments({ orgId: amrita._id })).toBe(0);
  });

  it('happy path: order PLACED with a price snapshot, slot booked', async () => {
    const s = await newStudent();
    const res = await checkout(s, cart(dosa, [[masala, 2]]));
    expect(res.status).toBe(201);
    const [o] = res.body.orders;
    expect(o).toMatchObject({ status: 'PLACED', totalPaise: 12000 });
    expect(o.items[0]).toMatchObject({ name: 'Masala Dosa', pricePaise: 6000, qty: 2 });
    const booking = await SlotBooking.findOne({
      orgId: amrita._id,
      vendorId: dosa._id,
      slotStart: new Date(ist('09:20')),
    });
    expect(booking.count).toBeGreaterThanOrEqual(1);
  });

  it('IDEMPOTENCY: the same key twice returns the SAME order, never a second one', async () => {
    const s = await newStudent();
    const key = newKey();
    const first = await checkout(s, cart(dosa, [[masala, 1]]), key);
    const again = await checkout(s, cart(dosa, [[masala, 1]]), key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(again.body.orders[0].id).toBe(first.body.orders[0].id);
  });

  it('IDEMPOTENCY under a double-tap: two identical requests at once → one order', async () => {
    const s = await newStudent();
    const key = newKey();
    const results = await Promise.all([
      checkout(s, cart(dosa, [[masala, 1]]), key),
      checkout(s, cart(dosa, [[masala, 1]]), key),
    ]);
    const ids = new Set(results.flatMap((r) => r.body.orders.map((o) => o.id)));
    expect(ids.size).toBe(1);
  });

  it('requires an Idempotency-Key header', async () => {
    const s = await newStudent();
    const res = await send(s, 'post', '/api/v1/orders/checkout', cart(dosa, [[masala, 1]]));
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('RACE on the last slot place: two students at once → exactly one gets it', async () => {
    const [a, b] = await Promise.all([newStudent(), newStudent()]);
    const results = await Promise.all([
      checkout(a, cart(tiny, [[tinyItem, 1]])),
      checkout(b, cart(tiny, [[tinyItem, 1]])),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409).body.error.code).toBe('SLOT_FULL');
  });

  it('RACE on the last vada: two students at once → exactly one gets it, stock never negative', async () => {
    const [a, b] = await Promise.all([newStudent(), newStudent()]);
    const results = await Promise.all([
      checkout(a, cart(dosa, [[vada, 1]])),
      checkout(b, cart(dosa, [[vada, 1]])),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const stored = await MenuItem.findOne({ _id: vada._id, orgId: amrita._id });
    expect(stored.stockLeft).toBe(0);
  });

  it('refuses a slot that is not a real slot, or too soon to cook', async () => {
    const s = await newStudent();
    expect((await checkout(s, cart(dosa, [[masala, 1]], ist('09:23')))).body.error.code).toBe(
      'SLOT_UNAVAILABLE',
    );
    expect((await checkout(s, cart(dosa, [[masala, 1]], ist('09:10')))).body.error.code).toBe(
      'SLOT_UNAVAILABLE',
    );
  });

  it('a paused kitchen refuses new orders', async () => {
    await Vendor.updateOne({ _id: dosa._id, orgId: amrita._id }, { ordersPaused: true });
    const s = await newStudent();
    const res = await checkout(s, cart(dosa, [[masala, 1]]));
    await Vendor.updateOne({ _id: dosa._id, orgId: amrita._id }, { ordersPaused: false });
    expect(res.body.error.code).toBe('VENDOR_PAUSED');
  });

  it('max 3 active orders per customer', async () => {
    const s = await newStudent();
    for (let i = 0; i < 3; i += 1)
      expect((await checkout(s, cart(dosa, [[masala, 1]]))).status).toBe(201);
    expect((await checkout(s, cart(dosa, [[masala, 1]]))).body.error.code).toBe(
      'TOO_MANY_ACTIVE_ORDERS',
    );
  });

  it('an unverified email cannot order yet; staff cannot order as customers', async () => {
    const unverified = await loginAs(await makeUser(amrita, { emailVerified: false }), amrita);
    expect((await checkout(unverified, cart(dosa, [[masala, 1]]))).body.error.code).toBe(
      'EMAIL_NOT_VERIFIED',
    );
    const c = await loginAs(cook, amrita);
    expect((await checkout(c, cart(dosa, [[masala, 1]]))).status).toBe(403);
  });

  it('price tampering: a client-sent price is rejected outright', async () => {
    const s = await newStudent();
    const body = cart(dosa, [[masala, 1]]);
    body.orders[0].items[0].pricePaise = 1;
    expect((await checkout(s, body)).status).toBe(400);
  });

  it("IDOR: ordering from another org's vendor → 404", async () => {
    const s = await newStudent();
    expect((await checkout(s, cart(ward, [[idli, 1]]))).status).toBe(404);
  });
});

// ─── Hospital rules ─────────────────────────────────────────────────────────
describe('hospital: diet codes and ordering on behalf', () => {
  it('a diabetic patient cannot order a sweet (server-enforced), but can order idli', async () => {
    const { phone } = await admitPatient('diabetic');
    const bad = await checkout(phone, cart(ward, [[sweet, 1]], ist('09:20'), 'patient_account'));
    expect(bad.body.error.code).toBe('DIET_NOT_SUITABLE');
    const ok = await checkout(phone, cart(ward, [[idli, 1]], ist('09:20'), 'patient_account'));
    expect(ok.status).toBe(201);
  });

  it('nil-by-mouth blocks all ordering', async () => {
    const { phone } = await admitPatient('nil_by_mouth');
    expect((await checkout(phone, cart(ward, [[idli, 1]]))).body.error.code).toBe('NIL_BY_MOUTH');
  });

  it('only patients may bill to a patient account', async () => {
    const s = await newStudent();
    expect(
      (await checkout(s, cart(dosa, [[masala, 1]], ist('09:20'), 'patient_account'))).body.error
        .code,
    ).toBe('PAYMENT_NOT_ALLOWED');
  });

  it('ward desk orders FOR a bed-bound patient: diet still enforced, audit shows who placed it', async () => {
    const { patientId } = await admitPatient('diabetic');
    const d = await loginAs(desk, hospital);
    const bad = await checkout(
      d,
      cart(ward, [[sweet, 1]], ist('09:20'), 'patient_account', { forPatientId: patientId }),
    );
    expect(bad.body.error.code).toBe('DIET_NOT_SUITABLE');
    const ok = await checkout(
      d,
      cart(ward, [[idli, 1]], ist('09:20'), 'patient_account', { forPatientId: patientId }),
    );
    expect(ok.status).toBe(201);
    expect(ok.body.orders[0]).toMatchObject({
      customerId: patientId,
      placedBy: desk._id.toString(),
    });
  });
});

// ─── Kitchen flow ───────────────────────────────────────────────────────────
describe('kitchen flow, OTP pickup, cancel, undo, expiry', () => {
  async function placeOrder() {
    const s = await newStudent();
    const res = await checkout(s, cart(dosa, [[masala, 1]]));
    return { s, id: res.body.orders[0].id };
  }

  it('PLACED → PREPARING → READY; customer sees the OTP, staff never do; right OTP → COLLECTED + paid', async () => {
    const { s, id } = await placeOrder();
    const c = await loginAs(cook, amrita);
    expect(
      (await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'PREPARING' })).body.order
        .status,
    ).toBe('PREPARING');
    expect(
      (await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'READY' })).body.order.status,
    ).toBe('READY');

    const mine = await s.get(`/api/v1/orders/${id}`);
    expect(mine.body.order.pickupOtp).toMatch(/^\d{4}$/);
    const staffView = await c.get(`/api/v1/orders/${id}`);
    expect(staffView.body.order.pickupOtp).toBeUndefined();

    const wrong = String((Number(mine.body.order.pickupOtp) + 1) % 10000).padStart(4, '0');
    expect(
      (await send(c, 'post', `/api/v1/orders/${id}/collect`, { otp: wrong })).body.error.code,
    ).toBe('WRONG_OTP');
    const done = await send(c, 'post', `/api/v1/orders/${id}/collect`, {
      otp: mine.body.order.pickupOtp,
    });
    expect(done.body.order).toMatchObject({ status: 'COLLECTED', payment: { status: 'paid' } });
  });

  it('no skipping steps (PLACED → READY refused); customers cannot move orders', async () => {
    const { s, id } = await placeOrder();
    const c = await loginAs(cook, amrita);
    expect(
      (await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'READY' })).body.error.code,
    ).toBe('INVALID_TRANSITION');
    expect(
      (await send(s, 'post', `/api/v1/orders/${id}/status`, { status: 'PREPARING' })).status,
    ).toBe(403);
  });

  it("a customer can't see someone else's order; another stall's cook can't either (404)", async () => {
    const { id } = await placeOrder();
    const other = await newStudent();
    expect((await other.get(`/api/v1/orders/${id}`)).status).toBe(404);
    const tinyCook = await loginAs(
      await makeUser(amrita, { role: 'kitchen_staff', vendorId: tiny._id }),
      amrita,
    );
    expect((await tinyCook.get(`/api/v1/orders/${id}`)).status).toBe(404);
  });

  it('undo a mis-tap within 10 s, but not after', async () => {
    const { id } = await placeOrder();
    const c = await loginAs(cook, amrita);
    await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'PREPARING' });
    const undone = await send(c, 'post', `/api/v1/orders/${id}/undo`);
    expect(undone.body.order.status).toBe('PLACED');

    await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'PREPARING' });
    nowMs += 11_000;
    const late = await send(c, 'post', `/api/v1/orders/${id}/undo`);
    nowMs -= 11_000;
    expect(late.body.error.code).toBe('CANNOT_UNDO');
  });

  it('customer cancels while PLACED → slot place and stock are given back', async () => {
    await MenuItem.updateOne({ _id: vada._id, orgId: amrita._id }, { stockLeft: 1 });
    const s = await newStudent();
    const placed = await checkout(s, cart(dosa, [[vada, 1]], ist('10:00')));
    const id = placed.body.orders[0].id;
    const slot = () =>
      SlotBooking.findOne({
        orgId: amrita._id,
        vendorId: dosa._id,
        slotStart: new Date(ist('10:00')),
      });
    const before = (await slot()).count;

    const res = await send(s, 'post', `/api/v1/orders/${id}/cancel`, {});
    expect(res.body.order.status).toBe('CANCELLED');
    expect((await slot()).count).toBe(before - 1);
    expect((await MenuItem.findOne({ _id: vada._id, orgId: amrita._id })).stockLeft).toBe(1);
  });

  it('customer cannot cancel once cooking started; staff must give a reason', async () => {
    const { s, id } = await placeOrder();
    const c = await loginAs(cook, amrita);
    await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'PREPARING' });
    expect((await send(s, 'post', `/api/v1/orders/${id}/cancel`, {})).body.error.code).toBe(
      'INVALID_TRANSITION',
    );
    expect((await send(c, 'post', `/api/v1/orders/${id}/cancel`, {})).body.error.code).toBe(
      'REASON_REQUIRED',
    );
    expect(
      (await send(c, 'post', `/api/v1/orders/${id}/cancel`, { reason: 'out of batter' })).body.order
        .status,
    ).toBe('CANCELLED');
  });

  it('5 wrong OTPs lock the order; a manager override with a reason hands it over (audited)', async () => {
    const { id } = await placeOrder();
    const c = await loginAs(cook, amrita);
    await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'PREPARING' });
    await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'READY' });
    const real = pickupOtp(id, env.JWT_ACCESS_SECRET);
    const wrong = String((Number(real) + 1) % 10000).padStart(4, '0');
    for (let i = 0; i < 5; i += 1)
      await send(c, 'post', `/api/v1/orders/${id}/collect`, { otp: wrong });
    expect(
      (await send(c, 'post', `/api/v1/orders/${id}/collect`, { otp: real })).body.error.code,
    ).toBe('OTP_LOCKED');

    expect(
      (await send(c, 'post', `/api/v1/orders/${id}/collect-override`, { reason: 'phone died' }))
        .status,
    ).toBe(403);
    const m = await loginAs(manager, amrita);
    const res = await send(m, 'post', `/api/v1/orders/${id}/collect-override`, {
      reason: 'phone died, ID checked',
    });
    expect(res.body.order.status).toBe('COLLECTED');
    expect(res.body.order.statusHistory.at(-1).reason).toMatch(/override: phone died/);
  });

  it('READY but never collected → EXPIRED after the window, and counted as a no-show', async () => {
    const student = await makeUser(amrita);
    const s = await loginAs(student, amrita);
    const placed = await checkout(s, cart(dosa, [[masala, 1]], ist('09:30')));
    const id = placed.body.orders[0].id;
    const c = await loginAs(cook, amrita);
    await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'PREPARING' });
    await send(c, 'post', `/api/v1/orders/${id}/status`, { status: 'READY' });

    nowMs += 2 * 60 * 60_000; // two hours later
    const res = await s.get(`/api/v1/orders/${id}`);
    nowMs -= 2 * 60 * 60_000;
    expect(res.body.order.status).toBe('EXPIRED');
    expect((await User.findOne({ _id: student._id, orgId: amrita._id })).noShowCount).toBe(1);
  });
});

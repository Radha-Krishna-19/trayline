// Regression tests for claims that were only half true before:
//   1. "sign out" must end access NOW, not when the 15-minute token expires
//   2. the FIRST bookings of an empty slot, arriving together, must all fit
//   3. a double-tap that fills the last active-order place is a replay, not an error
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { Org, User, Vendor, MenuItem, Order, SlotBooking } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { zonedToUtc } from '../src/lib/zonedTime.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();
const nowMs = Date.parse('2026-12-01T03:30:00Z'); // Tue 09:00 IST
const { app, mailer } = buildTestApp({ clock: () => new Date(nowMs) });
const PASSWORD = 'correct-horse-battery';
let org, vendor, item;
let seq = 0;

const post = (agent, url, body, key) => {
  const r = agent.post(url).set('Origin', ORIGIN);
  return (key ? r.set('Idempotency-Key', key) : r).send(body);
};
async function student() {
  seq += 1;
  const user = await User.create({
    orgId: org._id,
    name: `S${seq}`,
    email: `s${seq}@sess.test`,
    passwordHash: await hashPassword(PASSWORD, 4),
    joinedVia: 'seed',
    emailVerified: true,
  });
  const agent = request.agent(app);
  const login = await post(agent, '/api/v1/auth/login', {
    orgSlug: 'sess-org',
    email: user.email,
    password: PASSWORD,
  });
  // A stolen COPY of the access cookie: clearing the browser's cookie doesn't remove it.
  const stolen = login.headers['set-cookie'].find((c) => c.startsWith('tl_access=')).split(';')[0];
  return { user, agent, stolen };
}
const me = (cookie) => request(app).get('/api/v1/auth/me').set('Cookie', cookie);
const cart = (hhmm) => ({
  orders: [
    {
      vendorId: vendor._id.toString(),
      slotStart: zonedToUtc('2026-12-01', hhmm, 'Asia/Kolkata').toISOString(),
      items: [{ menuItemId: item._id.toString(), qty: 1 }],
    },
  ],
  paymentMethod: 'counter',
});
const checkout = (agent, hhmm, key) => post(agent, '/api/v1/orders/checkout', cart(hhmm), key);

beforeAll(async () => {
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  org = await Org.create({ name: 'Sess', slug: 'sess-org', type: 'college', status: 'active' });
  vendor = await Vendor.create({
    orgId: org._id,
    name: 'V',
    slug: 'v1',
    slotCapacity: 50,
    hours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '08:00', close: '22:00' })),
  });
  item = await MenuItem.create({
    orgId: org._id,
    vendorId: vendor._id,
    name: 'Dosa',
    pricePaise: 6000,
    category: 'c',
    isVeg: true,
  });
});

describe('sign-out ends access immediately, even for a copied access token', () => {
  it('logout', async () => {
    const { agent, stolen } = await student();
    expect((await me(stolen)).status).toBe(200);
    await post(agent, '/api/v1/auth/logout');
    expect((await me(stolen)).status).toBe(401);
  });

  it('logout-all', async () => {
    const { agent, stolen } = await student();
    await post(agent, '/api/v1/auth/logout-all');
    expect((await me(stolen)).status).toBe(401);
  });

  it('password reset', async () => {
    const { user, stolen } = await student();
    await post(request(app), '/api/v1/auth/forgot-password', {
      orgSlug: 'sess-org',
      email: user.email,
    });
    const token = mailer.outbox.at(-1).text.match(/token=([A-Za-z0-9_-]{43})/)[1];
    await post(request(app), '/api/v1/auth/reset-password', {
      token,
      password: 'violet-lantern-ocean',
    });
    expect((await me(stolen)).status).toBe(401);
  });

  it('a normal refresh does NOT sign anyone out', async () => {
    const { agent, stolen } = await student();
    expect((await post(agent, '/api/v1/auth/refresh')).status).toBe(200);
    expect((await me(stolen)).status).toBe(200);
  });
});

describe('checkout edge cases', () => {
  it('12 different students book an EMPTY slot at the same moment: all 12 fit (capacity 50)', async () => {
    const students = await Promise.all(Array.from({ length: 12 }, student));
    const results = await Promise.all(
      students.map(({ agent }, i) => checkout(agent, 12 * 60, `empty-slot-${i}`)),
    );
    expect(results.map((r) => r.body.error?.code ?? r.status)).toEqual(Array(12).fill(201));
    const slot = await SlotBooking.findOne({
      orgId: org._id,
      vendorId: vendor._id,
      slotStart: zonedToUtc('2026-12-01', 12 * 60, 'Asia/Kolkata'),
    });
    expect(slot.count).toBe(12);
  });

  it('double-tap on the 3rd (last allowed) order replays it instead of failing', async () => {
    const { user, agent } = await student();
    await checkout(agent, 13 * 60, 'third-a-key');
    await checkout(agent, 13 * 60, 'third-b-key');
    const taps = await Promise.all([1, 2, 3].map(() => checkout(agent, 13 * 60, 'third-c-key')));
    expect(taps.map((r) => r.body.error?.code ?? 'ok')).toEqual(['ok', 'ok', 'ok']);
    expect(new Set(taps.map((r) => r.body.orders[0].id)).size).toBe(1);
    expect(await Order.countDocuments({ orgId: org._id, customerId: user._id })).toBe(3);
  });
});

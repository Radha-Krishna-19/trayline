import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import request from 'supertest';
import mongoose from 'mongoose';
import { io as connect } from 'socket.io-client';
import { Org, User, Vendor, MenuItem } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { zonedToUtc } from '../src/lib/zonedTime.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();
const nowMs = Date.parse('2026-12-01T03:30:00Z'); // Tue 09:00 IST
const { app, realtime } = buildTestApp({
  clock: () => new Date(nowMs),
  realtimeOptions: { maxPerUser: 2, recheckMs: 100 },
});
const PASSWORD = 'correct-horse-battery';
const server = createServer(app);
const sockets = [];
let url, org, otherOrg, dosa, north, item;
let seq = 0;

async function login(inOrg, over = {}) {
  seq += 1;
  const user = await User.create({
    orgId: inOrg._id,
    name: 'U',
    email: `u${seq}@rt.test`,
    passwordHash: await hashPassword(PASSWORD, 4),
    joinedVia: 'seed',
    emailVerified: true,
    ...over,
  });
  const agent = request.agent(app);
  const res = await agent
    .post('/api/v1/auth/login')
    .set('Origin', ORIGIN)
    .send({ orgSlug: inOrg.slug, email: user.email, password: PASSWORD });
  expect(res.status).toBe(200);
  const cookie = res.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
  return { user, agent, cookie };
}

function open({ cookie = '', origin = ORIGIN } = {}) {
  const socket = connect(url, {
    path: '/api/socket.io',
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    extraHeaders: { Cookie: cookie, Origin: origin },
  });
  socket.heard = [];
  socket.on('order:changed', (e) => socket.heard.push(e));
  sockets.push(socket);
  return socket;
}
const outcome = (socket, ...events) =>
  Promise.race(events.map((e) => new Promise((resolve) => socket.once(e, () => resolve(e)))));
async function listen(who) {
  const socket = open(who);
  expect(await outcome(socket, 'ready', 'connect_error', 'disconnect')).toBe('ready');
  return socket;
}
async function placeOrder(agent) {
  seq += 1;
  const res = await agent
    .post('/api/v1/orders/checkout')
    .set('Origin', ORIGIN)
    .set('Idempotency-Key', `rt-key-${seq}-abc`)
    .send({
      orders: [
        {
          vendorId: dosa._id.toString(),
          slotStart: zonedToUtc('2026-12-01', 600, 'Asia/Kolkata').toISOString(),
          items: [{ menuItemId: item._id.toString(), qty: 1 }],
        },
      ],
      paymentMethod: 'counter',
    });
  expect(res.status).toBe(201);
  return res.body.orders[0].id;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

beforeAll(async () => {
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  [org, otherOrg] = await Org.create([
    { name: 'A', slug: 'rt-a', type: 'college', status: 'active' },
    { name: 'B', slug: 'rt-b', type: 'college', status: 'active' },
  ]);
  const hours = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '08:00', close: '22:00' }));
  [dosa, north] = await Vendor.create([
    { orgId: org._id, name: 'Dosa', slug: 'dosa', hours },
    { orgId: org._id, name: 'North', slug: 'north', hours },
  ]);
  item = await MenuItem.create({
    orgId: org._id,
    vendorId: dosa._id,
    name: 'Dosa',
    pricePaise: 6000,
    category: 'c',
    isVeg: true,
  });
  realtime.attach(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${server.address().port}`;
});
afterEach(() => sockets.splice(0).forEach((s) => s.disconnect()));
afterAll(() => realtime.close());

describe('connecting', () => {
  it('refuses a connection without a login, or from another website', async () => {
    expect(await outcome(open(), 'ready', 'connect_error')).toBe('connect_error');
    const { cookie } = await login(org);
    const evil = open({ cookie, origin: 'https://evil.example' });
    expect(await outcome(evil, 'ready', 'connect_error')).toBe('connect_error');
  });

  it('limits connections per user, and frees a place when one closes', async () => {
    const who = await login(org);
    const first = await listen(who);
    await listen(who);
    expect(await outcome(open(who), 'ready', 'disconnect')).toBe('disconnect');
    first.disconnect();
    await settle();
    await listen(who);
  });
});

describe('who hears an order', () => {
  it('its kitchen, its customer and its org admin do; nobody else does', async () => {
    const customer = await login(org);
    const cook = await login(org, { role: 'kitchen_staff', vendorId: dosa._id });
    const insiders = [customer, cook, await login(org, { role: 'org_admin' })];
    const outsiders = [
      await login(org),
      await login(org, { role: 'kitchen_staff', vendorId: north._id }),
      await login(otherOrg, { role: 'org_admin' }),
    ];
    const [inside, outside] = await Promise.all(
      [insiders, outsiders].map((group) => Promise.all(group.map(listen))),
    );

    const id = await placeOrder(customer.agent);
    for (const status of ['PREPARING', 'READY']) {
      await cook.agent.post(`/api/v1/orders/${id}/status`).set('Origin', ORIGIN).send({ status });
    }
    await settle();

    for (const socket of inside) {
      expect(socket.heard.map((e) => e.status)).toEqual(['PLACED', 'PREPARING', 'READY']);
    }
    for (const socket of outside) expect(socket.heard).toEqual([]);
    expect(Object.keys(inside[0].heard[0]).sort()).toEqual(['orderId', 'status', 'vendorId']);
  });
});

describe('losing access closes the live connection', () => {
  it('logout', async () => {
    const who = await login(org);
    const socket = await listen(who);
    await who.agent.post('/api/v1/auth/logout').set('Origin', ORIGIN);
    expect(await outcome(socket, 'disconnect')).toBe('disconnect');
  });

  it('account disabled', async () => {
    const who = await login(org);
    const socket = await listen(who);
    await User.updateOne({ _id: who.user._id, orgId: org._id }, { status: 'disabled' });
    expect(await outcome(socket, 'disconnect')).toBe('disconnect');
  });

  it('moved to another vendor (must reconnect into the new room)', async () => {
    const who = await login(org, { role: 'kitchen_staff', vendorId: dosa._id });
    const socket = await listen(who);
    await User.updateOne({ _id: who.user._id, orgId: org._id }, { vendorId: north._id });
    expect(await outcome(socket, 'disconnect')).toBe('disconnect');
  });
});

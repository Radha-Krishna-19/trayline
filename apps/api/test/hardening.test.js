// Regression tests for the Phase 4 hardening review. Each test reproduces a
// weakness that was PROVEN before the fix, so it can never quietly come back.
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import express from 'express';
import mongoose from 'mongoose';
import { registerSchema } from '@trayline/shared';
import { Org, User } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();
const PASSWORD = 'correct-horse-battery';
let hospital;

beforeAll(async () => {
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  hospital = await Org.create({ name: 'H', slug: 'h-review', type: 'hospital', status: 'active' });
  await User.create({
    orgId: hospital._id,
    name: 'Desk',
    email: 'desk@h-review.org',
    role: 'front_desk',
    passwordHash: await hashPassword(PASSWORD, 4),
    joinedVia: 'seed',
  });
});

describe('H1: a patient asking to delete their account', () => {
  it('gets a clear 409, not a server crash', async () => {
    const { app } = buildTestApp();
    const desk = request.agent(app);
    await desk
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ orgSlug: 'h-review', email: 'desk@h-review.org', password: PASSWORD });
    const pass = await desk
      .post('/api/v1/patient-passes')
      .set('Origin', ORIGIN)
      .send({
        uhid: 'REV-1',
        name: 'Patient',
        ward: 'W1',
        bed: 'B1',
        dietCode: 'normal',
        dischargeAt: new Date(Date.now() + 864e5).toISOString(),
      });
    const phone = request.agent(app);
    await phone
      .post('/api/v1/auth/patient-pass')
      .set('Origin', ORIGIN)
      .send({ token: pass.body.link.split('/').pop() });

    const res = await phone
      .delete('/api/v1/auth/account')
      .set('Origin', ORIGIN)
      .send({ password: 'anything-at-all', confirm: 'DELETE' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PATIENT_ACCOUNT');
  });
});

describe('H2: password guessing from many IPs', () => {
  it('locks the ACCOUNT after 5 failures, whichever IP the guesses come from', async () => {
    const { app } = buildTestApp({
      envOverrides: { TRUST_PROXY: '1' }, // read client IPs from X-Forwarded-For, like on Render
      authLimits: { auth: 1000, refresh: 1000, perAccount: 5 },
    });
    const guess = (i, password = `wrong-guess-${i}`) =>
      request(app)
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', `10.0.0.${i}`) // a different IP every time (a botnet)
        .send({ orgSlug: 'h-review', email: 'desk@h-review.org', password });

    const statuses = [];
    for (let i = 1; i <= 6; i += 1) statuses.push((await guess(i)).status);
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);

    // Even the RIGHT password is refused until the window passes.
    const real = await guess(99, PASSWORD);
    expect(real.status).toBe(429);
    expect(real.body.error.code).toBe('ACCOUNT_RATE_LIMITED');
  });

  it('other accounts are unaffected', async () => {
    const { app } = buildTestApp({ authLimits: { auth: 1000, refresh: 1000, perAccount: 1 } });
    const attempt = (email) =>
      request(app)
        .post('/api/v1/auth/login')
        .set('Origin', ORIGIN)
        .send({ orgSlug: 'h-review', email, password: 'wrong-guess-x' });
    await attempt('victim@h-review.org');
    expect((await attempt('victim@h-review.org')).status).toBe(429);
    expect((await attempt('someone.else@h-review.org')).status).toBe(401);
  });

  it('forgot-password cannot be used to email-bomb one person', async () => {
    const { app } = buildTestApp({ authLimits: { auth: 1000, refresh: 1000, perAccount: 3 } });
    const ask = () =>
      request(app)
        .post('/api/v1/auth/forgot-password')
        .set('Origin', ORIGIN)
        .send({ orgSlug: 'h-review', email: 'desk@h-review.org' });
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await ask()).status);
    expect(statuses).toEqual([202, 202, 202, 429]);
  });
});

describe('M1: bcrypt ignores everything after 72 bytes', () => {
  const base = { orgSlug: 'a-b', name: 'N', email: 'n@x.com', acceptPrivacy: true };

  it('refuses passwords longer than 72 bytes', () => {
    expect(() => registerSchema.parse({ ...base, password: 'a'.repeat(73) })).toThrow(/72 bytes/);
    expect(() => registerSchema.parse({ ...base, password: 'a'.repeat(72) })).not.toThrow();
  });

  it('counts BYTES, not characters ("₹" is 3 bytes)', () => {
    expect(() => registerSchema.parse({ ...base, password: '₹'.repeat(25) })).toThrow(/72 bytes/);
  });
});

describe('L1: database validation errors', () => {
  it('become a 400, not a 500', async () => {
    const mini = express();
    mini.get('/cast', async () => {
      await User.findOne({ _id: 'not-an-id', orgId: hospital._id });
    });
    mini.use(errorHandler({ NODE_ENV: 'production' }));
    const res = await request(mini).get('/cast');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

// ─── Phase 5+6 review: race conditions proven with parallel requests ───────
describe('Phase 5+6 races', async () => {
  const { Vendor, MenuItem, Order } = await import('../src/models/index.js');
  const { zonedToUtc } = await import('../src/lib/zonedTime.js');
  const { pickupOtp } = await import('../src/lib/pickupOtp.js');
  const nowMs = Date.parse('2026-12-01T03:30:00Z'); // Tue 09:00 IST
  const { app, env } = buildTestApp({ clock: () => new Date(nowMs) });
  let org, vendor, item, student, cook;

  beforeAll(async () => {
    org = await Org.create({ name: 'Race', slug: 'race-org', type: 'college', status: 'active' });
    vendor = await Vendor.create({
      orgId: org._id,
      name: 'V',
      slug: 'v1',
      slotCapacity: 100,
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
    const mk = (email, extra = {}) =>
      hashPassword(PASSWORD, 4).then((passwordHash) =>
        User.create({
          orgId: org._id,
          name: email,
          email,
          passwordHash,
          joinedVia: 'seed',
          emailVerified: true,
          ...extra,
        }),
      );
    student = await mk('student@race.test');
    cook = await mk('cook@race.test', { role: 'kitchen_staff', vendorId: vendor._id });
  });

  const login = async (u) => {
    const a = request.agent(app);
    await a
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ orgSlug: 'race-org', email: u.email, password: PASSWORD });
    return a;
  };

  it('8 parallel checkouts with different keys → still at most 3 active orders', async () => {
    const s = await login(student);
    const slot = zonedToUtc('2026-12-01', 9 * 60 + 20, 'Asia/Kolkata').toISOString();
    const body = {
      orders: [
        {
          vendorId: vendor._id.toString(),
          slotStart: slot,
          items: [{ menuItemId: item._id.toString(), qty: 1 }],
        },
      ],
      paymentMethod: 'counter',
    };
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        s
          .post('/api/v1/orders/checkout')
          .set('Origin', ORIGIN)
          .set('Idempotency-Key', `race-key-${i}-abc`)
          .send(body),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(await Order.countDocuments({ orgId: org._id, customerId: student._id })).toBe(3);
  });

  it('40 parallel OTP guesses → at most 5 are ever checked, then locked', async () => {
    const order = await Order.findOne({ orgId: org._id, customerId: student._id });
    await Order.updateOne({ _id: order._id, orgId: org._id }, { status: 'READY' });
    const real = pickupOtp(order._id.toString(), env.JWT_ACCESS_SECRET);
    const wrong = Array.from({ length: 40 }, (_, i) => String(i).padStart(4, '0')).filter(
      (g) => g !== real,
    );
    const c = await login(cook);
    const results = await Promise.all(
      wrong.map((otp) =>
        c.post(`/api/v1/orders/${order._id}/collect`).set('Origin', ORIGIN).send({ otp }),
      ),
    );
    expect(results.filter((r) => r.body.error?.code === 'WRONG_OTP').length).toBeLessThanOrEqual(5);
    expect((await Order.findOne({ _id: order._id, orgId: org._id })).otpAttempts).toBe(5);
    // Even the right code is refused now: a manager override is needed.
    const right = await c
      .post(`/api/v1/orders/${order._id}/collect`)
      .set('Origin', ORIGIN)
      .send({ otp: real });
    expect(right.body.error.code).toBe('OTP_LOCKED');
  });

  it('test payments are refused when switched off (production default)', async () => {
    const { app: prodLike } = buildTestApp({
      clock: () => new Date(nowMs),
      envOverrides: { ALLOW_TEST_PAYMENTS: 'false' },
    });
    const a = request.agent(prodLike);
    await a
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ orgSlug: 'race-org', email: cook.email, password: PASSWORD });
    const s = request.agent(prodLike);
    const other = await hashPassword(PASSWORD, 4).then((passwordHash) =>
      User.create({
        orgId: org._id,
        name: 'P',
        email: 'payer@race.test',
        passwordHash,
        joinedVia: 'seed',
        emailVerified: true,
      }),
    );
    await s
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ orgSlug: 'race-org', email: other.email, password: PASSWORD });
    const slot = zonedToUtc('2026-12-01', 9 * 60 + 30, 'Asia/Kolkata').toISOString();
    const res = await s
      .post('/api/v1/orders/checkout')
      .set('Origin', ORIGIN)
      .set('Idempotency-Key', 'test-pay-key-1')
      .send({
        orders: [
          {
            vendorId: vendor._id.toString(),
            slotStart: slot,
            items: [{ menuItemId: item._id.toString(), qty: 1 }],
          },
        ],
        paymentMethod: 'test_payment',
      });
    expect(res.body.error.code).toBe('PAYMENT_NOT_ALLOWED');
  });
});

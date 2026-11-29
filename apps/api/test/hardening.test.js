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

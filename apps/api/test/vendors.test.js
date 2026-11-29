import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { Org, User, Vendor } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();
const { app } = buildTestApp();
const PASSWORD = 'correct-horse-battery';

const send = (agent, method, url, body) => agent[method](url).set('Origin', ORIGIN).send(body);

let amrita, hospital, dosa, north, closedStall, hospitalVendor;
let admin, dosaManager, dosaCook, northCook, student;

async function user(org, email, role, vendor) {
  return User.create({
    orgId: org._id,
    name: role,
    email,
    role,
    vendorId: vendor?._id,
    passwordHash: await hashPassword(PASSWORD, 4),
    joinedVia: 'seed',
    emailVerified: true,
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

beforeAll(async () => {
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  [amrita, hospital] = await Org.create([
    { name: 'Amrita', slug: 'amrita', type: 'college', status: 'active' },
    { name: 'City Hospital', slug: 'city-hospital', type: 'hospital', status: 'active' },
  ]);
  [dosa, north, closedStall, hospitalVendor] = await Vendor.create([
    { orgId: amrita._id, name: 'Dosa Corner', slug: 'dosa-corner' },
    { orgId: amrita._id, name: 'North Bites', slug: 'north-bites' },
    { orgId: amrita._id, name: 'Old Juice Bar', slug: 'old-juice', isActive: false },
    { orgId: hospital._id, name: 'Ward Kitchen', slug: 'ward-kitchen' },
  ]);
  admin = await user(amrita, 'admin@amrita.edu', 'org_admin');
  dosaManager = await user(amrita, 'mgr@amrita.edu', 'vendor_manager', dosa);
  dosaCook = await user(amrita, 'cook@amrita.edu', 'kitchen_staff', dosa);
  northCook = await user(amrita, 'ncook@amrita.edu', 'kitchen_staff', north);
  student = await user(amrita, 'student@amrita.edu', 'customer');
});

describe('reading vendors', () => {
  it('customers see only ACTIVE vendors, with live open/accepting flags', async () => {
    const s = await loginAs(student, amrita);
    const res = await s.get('/api/v1/vendors');
    const slugs = res.body.vendors.map((v) => v.slug);
    expect(slugs).toEqual(expect.arrayContaining(['dosa-corner', 'north-bites']));
    expect(slugs).not.toContain('old-juice');
    expect(res.body.vendors[0]).toHaveProperty('openNow');
    expect(res.body.vendors[0]).toHaveProperty('acceptingOrders');
  });

  it('an inactive vendor looks MISSING to a customer (404), but staff can see it', async () => {
    const s = await loginAs(student, amrita);
    expect((await s.get(`/api/v1/vendors/${closedStall._id}`)).status).toBe(404);
    const a = await loginAs(admin, amrita);
    expect((await a.get(`/api/v1/vendors/${closedStall._id}`)).status).toBe(200);
  });

  it("IDOR: another org's vendor is a 404, never 403", async () => {
    const s = await loginAs(student, amrita);
    expect((await s.get(`/api/v1/vendors/${hospitalVendor._id}`)).status).toBe(404);
    const list = await s.get('/api/v1/vendors');
    expect(list.body.vendors.map((v) => v.slug)).not.toContain('ward-kitchen');
  });

  it('a vendor with no opening hours is not open and not accepting orders', async () => {
    const s = await loginAs(student, amrita);
    const res = await s.get(`/api/v1/vendors/${dosa._id}`);
    expect(res.body.vendor).toMatchObject({ openNow: false, acceptingOrders: false });
  });
});

describe('creating and editing', () => {
  it('org admin creates a vendor with overnight hours', async () => {
    const a = await loginAs(admin, amrita);
    const res = await send(a, 'post', '/api/v1/vendors', {
      name: 'Night Chai',
      slug: 'night-chai',
      hours: [{ day: 1, open: '22:00', close: '02:00' }],
      fssaiLicence: '12345678901234',
    });
    expect(res.status).toBe(201);
    expect(res.body.vendor).toMatchObject({ slug: 'night-chai', slotMinutes: 10 });
  });

  it('duplicate slug in the same org → 409', async () => {
    const a = await loginAs(admin, amrita);
    const res = await send(a, 'post', '/api/v1/vendors', { name: 'Dup', slug: 'dosa-corner' });
    expect(res.body.error.code).toBe('SLUG_TAKEN');
  });

  it('only org admins create vendors', async () => {
    const m = await loginAs(dosaManager, amrita);
    expect((await send(m, 'post', '/api/v1/vendors', { name: 'X', slug: 'x-stall' })).status).toBe(
      403,
    );
  });

  it('vendor manager edits OWN vendor; another stall looks missing (404)', async () => {
    const m = await loginAs(dosaManager, amrita);
    const own = await send(m, 'patch', `/api/v1/vendors/${dosa._id}`, { slotCapacity: 25 });
    expect(own.body.vendor.slotCapacity).toBe(25);
    const other = await send(m, 'patch', `/api/v1/vendors/${north._id}`, { slotCapacity: 1 });
    expect(other.status).toBe(404);
  });

  it('vendor manager cannot open/close the vendor; slug can never change', async () => {
    const m = await loginAs(dosaManager, amrita);
    expect(
      (await send(m, 'patch', `/api/v1/vendors/${dosa._id}`, { isActive: false })).status,
    ).toBe(403);
    const a = await loginAs(admin, amrita);
    expect(
      (await send(a, 'patch', `/api/v1/vendors/${dosa._id}`, { slug: 'renamed' })).status,
    ).toBe(400);
  });

  it('a kitchen cook cannot edit vendor details', async () => {
    const c = await loginAs(dosaCook, amrita);
    expect(
      (await send(c, 'patch', `/api/v1/vendors/${dosa._id}`, { slotCapacity: 1 })).status,
    ).toBe(403);
  });
});

describe('pause new orders', () => {
  it('a cook can pause and resume their OWN kitchen', async () => {
    const c = await loginAs(dosaCook, amrita);
    const paused = await send(c, 'post', `/api/v1/vendors/${dosa._id}/pause`);
    expect(paused.body.vendor).toMatchObject({ ordersPaused: true, acceptingOrders: false });
    const resumed = await send(c, 'post', `/api/v1/vendors/${dosa._id}/resume`);
    expect(resumed.body.vendor.ordersPaused).toBe(false);
  });

  it("a cook cannot pause SOMEONE ELSE's kitchen (404)", async () => {
    const c = await loginAs(northCook, amrita);
    expect((await send(c, 'post', `/api/v1/vendors/${dosa._id}/pause`)).status).toBe(404);
  });

  it('customers cannot pause anything', async () => {
    const s = await loginAs(student, amrita);
    expect((await send(s, 'post', `/api/v1/vendors/${dosa._id}/pause`)).status).toBe(403);
  });
});

describe('deactivating a vendor', () => {
  it('closes the stall AND disables its staff, signing them out', async () => {
    const stall = await Vendor.create({
      orgId: amrita._id,
      name: 'Chaat Cart',
      slug: 'chaat-cart',
    });
    const cook = await user(amrita, 'chaat@amrita.edu', 'kitchen_staff', stall);
    const cookAgent = await loginAs(cook, amrita);

    const a = await loginAs(admin, amrita);
    const res = await send(a, 'patch', `/api/v1/vendors/${stall._id}`, { isActive: false });
    expect(res.body.vendor.isActive).toBe(false);
    expect((await cookAgent.get('/api/v1/auth/me')).status).toBe(401);
    expect((await User.findOne({ _id: cook._id, orgId: amrita._id })).status).toBe('disabled');
  });
});

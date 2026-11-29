import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { Org, User, Vendor, MenuItem, PatientPass } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { refreshDailyStock } from '../src/services/menuService.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();
const { app } = buildTestApp();
const PASSWORD = 'correct-horse-battery';
const send = (agent, method, url, body) => agent[method](url).set('Origin', ORIGIN).send(body);

let amrita, hospital, privateCollege, dosa, north, ward;
let dosaManager, dosaCook, northCook, student, desk;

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
const newItem = (vendor, over = {}) => ({
  vendorId: vendor._id.toString(),
  name: 'Masala Dosa',
  pricePaise: 6000,
  category: 'Dosa',
  isVeg: true,
  ...over,
});

beforeAll(async () => {
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  [amrita, hospital, privateCollege] = await Org.create([
    { name: 'Amrita', slug: 'amrita', type: 'college', status: 'active' },
    { name: 'City Hospital', slug: 'city-hospital', type: 'hospital', status: 'active' },
    {
      name: 'Private College',
      slug: 'private-college',
      type: 'college',
      status: 'active',
      publicBrowsing: false,
    },
  ]);
  [dosa, north, ward] = await Vendor.create([
    { orgId: amrita._id, name: 'Dosa Corner', slug: 'dosa-corner' },
    { orgId: amrita._id, name: 'North Bites', slug: 'north-bites' },
    { orgId: hospital._id, name: 'Ward Kitchen', slug: 'ward-kitchen' },
  ]);
  dosaManager = await user(amrita, 'mgr@amrita.edu', 'vendor_manager', dosa);
  dosaCook = await user(amrita, 'cook@amrita.edu', 'kitchen_staff', dosa);
  northCook = await user(amrita, 'ncook@amrita.edu', 'kitchen_staff', north);
  student = await user(amrita, 'student@amrita.edu', 'customer');
  desk = await user(hospital, 'desk@city.org', 'front_desk');
});

describe('managing the menu', () => {
  it('vendor manager adds items to OWN vendor; another vendor looks missing', async () => {
    const m = await loginAs(dosaManager, amrita);
    const ok = await send(m, 'post', '/api/v1/menu-items', newItem(dosa, { dailyStock: 50 }));
    expect(ok.status).toBe(201);
    expect(ok.body.item).toMatchObject({ stockLeft: 50, soldOut: false });
    const other = await send(m, 'post', '/api/v1/menu-items', newItem(north));
    expect(other.status).toBe(404);
  });

  it('price tampering in the menu itself: floats and zero prices are refused', async () => {
    const m = await loginAs(dosaManager, amrita);
    expect(
      (await send(m, 'post', '/api/v1/menu-items', newItem(dosa, { pricePaise: 60.5 }))).status,
    ).toBe(400);
    expect(
      (await send(m, 'post', '/api/v1/menu-items', newItem(dosa, { pricePaise: 0 }))).status,
    ).toBe(400);
  });

  it('PATCH changes only what was sent (no defaults sneaking in)', async () => {
    const m = await loginAs(dosaManager, amrita);
    const { body } = await send(
      m,
      'post',
      '/api/v1/menu-items',
      newItem(dosa, { name: 'Ghee Roast', tags: ['dairy'], description: 'Crispy' }),
    );
    const res = await send(m, 'patch', `/api/v1/menu-items/${body.item.id}`, { pricePaise: 7500 });
    expect(res.body.item).toMatchObject({
      pricePaise: 7500,
      tags: ['dairy'],
      description: 'Crispy',
    });
  });

  it('a cook can mark sold out and adjust stock, but cannot change prices', async () => {
    const m = await loginAs(dosaManager, amrita);
    const { body } = await send(
      m,
      'post',
      '/api/v1/menu-items',
      newItem(dosa, { name: 'Vada', dailyStock: 20 }),
    );
    const id = body.item.id;
    const c = await loginAs(dosaCook, amrita);

    const out = await send(c, 'post', `/api/v1/menu-items/${id}/availability`, {
      isAvailable: false,
    });
    expect(out.body.item.soldOut).toBe(true);
    const counted = await send(c, 'post', `/api/v1/menu-items/${id}/stock`, { stockLeft: 5 });
    expect(counted.body.item.stockLeft).toBe(5);
    expect((await send(c, 'patch', `/api/v1/menu-items/${id}`, { pricePaise: 1 })).status).toBe(
      403,
    );
  });

  it("a cook from another stall can't touch this stall's items (404)", async () => {
    const m = await loginAs(dosaManager, amrita);
    const { body } = await send(m, 'post', '/api/v1/menu-items', newItem(dosa, { name: 'Upma' }));
    const nc = await loginAs(northCook, amrita);
    const res = await send(nc, 'post', `/api/v1/menu-items/${body.item.id}/availability`, {
      isAvailable: false,
    });
    expect(res.status).toBe(404);
  });

  it('stock can never be set above the daily limit', async () => {
    const m = await loginAs(dosaManager, amrita);
    const { body } = await send(
      m,
      'post',
      '/api/v1/menu-items',
      newItem(dosa, { name: 'Pongal', dailyStock: 10 }),
    );
    const res = await send(m, 'post', `/api/v1/menu-items/${body.item.id}/stock`, {
      stockLeft: 99,
    });
    expect(res.body.item.stockLeft).toBe(10);
  });
});

describe('reading the menu', () => {
  it('customers see the menu with sold-out flags; IDOR on another org vendor → 404', async () => {
    const s = await loginAs(student, amrita);
    const res = await s.get(`/api/v1/menu-items?vendorId=${dosa._id}`);
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items[0]).not.toHaveProperty('suitableForMe'); // not a patient
    expect((await s.get(`/api/v1/menu-items?vendorId=${ward._id}`)).status).toBe(404);
  });

  it('a hospital patient sees which items suit THEIR diet code', async () => {
    await MenuItem.create([
      {
        orgId: hospital._id,
        vendorId: ward._id,
        name: 'Idli',
        pricePaise: 3000,
        category: 'Breakfast',
        isVeg: true,
        suitableDiets: ['normal', 'diabetic', 'soft'],
      },
      {
        orgId: hospital._id,
        vendorId: ward._id,
        name: 'Gulab Jamun',
        pricePaise: 4000,
        category: 'Sweets',
        isVeg: true,
        suitableDiets: ['normal'],
      },
    ]);
    const d = await loginAs(desk, hospital);
    const pass = await send(d, 'post', '/api/v1/patient-passes', {
      uhid: 'MENU-1',
      name: 'Patient',
      ward: 'W1',
      bed: 'B1',
      dietCode: 'diabetic',
      dischargeAt: new Date(Date.now() + 864e5).toISOString(),
    });
    const phone = request.agent(app);
    await send(phone, 'post', '/api/v1/auth/patient-pass', {
      token: pass.body.link.split('/').pop(),
    });

    const menu = await phone.get(`/api/v1/menu-items?vendorId=${ward._id}`);
    const byName = Object.fromEntries(menu.body.items.map((i) => [i.name, i.suitableForMe]));
    expect(byName).toEqual({ Idli: true, 'Gulab Jamun': false });
    expect(await PatientPass.countDocuments({ orgId: hospital._id })).toBe(1);
  });
});

describe('daily stock refill (lazy, timezone-aware)', () => {
  it('refills on the first read of a NEW local day, and only once', async () => {
    const item = await MenuItem.create({
      orgId: amrita._id,
      vendorId: dosa._id,
      name: 'Kesari',
      pricePaise: 3000,
      category: 'Sweets',
      isVeg: true,
      dailyStock: 30,
      stockLeft: 2,
      stockResetAt: new Date('2026-12-01T06:00:00Z'), // 1 Dec, 11:30 IST
    });
    const sameDay = new Date('2026-12-01T15:00:00Z'); // 1 Dec, 20:30 IST
    await refreshDailyStock(item, 'Asia/Kolkata', sameDay);
    expect(item.stockLeft).toBe(2); // same local day: no refill

    const nextDay = new Date('2026-12-01T19:00:00Z'); // 2 Dec, 00:30 IST (still 1 Dec in UTC!)
    const [a, b] = await Promise.all([
      refreshDailyStock(
        await MenuItem.findOne({ _id: item._id, orgId: amrita._id }),
        'Asia/Kolkata',
        nextDay,
      ),
      refreshDailyStock(
        await MenuItem.findOne({ _id: item._id, orgId: amrita._id }),
        'Asia/Kolkata',
        nextDay,
      ),
    ]);
    expect(a.stockLeft).toBe(30);
    expect(b.stockLeft).toBe(30);
    const stored = await MenuItem.findOne({ _id: item._id, orgId: amrita._id });
    expect(stored.stockLeft).toBe(30);
  });

  it('unlimited items (dailyStock null) are never touched', async () => {
    const item = await MenuItem.create({
      orgId: amrita._id,
      vendorId: dosa._id,
      name: 'Tea',
      pricePaise: 1000,
      category: 'Drinks',
      isVeg: true,
    });
    await refreshDailyStock(item, 'Asia/Kolkata', new Date());
    expect(item.stockLeft).toBeNull();
  });
});

describe('public QR menu (no login)', () => {
  it('shows an active, public org vendor menu with a verified org name', async () => {
    const res = await request(app).get('/api/v1/public/orgs/amrita/vendors/dosa-corner');
    expect(res.status).toBe(200);
    expect(res.body.org).toEqual({
      name: 'Amrita',
      slug: 'amrita',
      type: 'college',
      verified: true,
    });
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.allergenNote).toMatch(/provided by the vendor/);
  });

  it('never exposes stock counts, staff or internal ids beyond the item id', async () => {
    const res = await request(app).get('/api/v1/public/orgs/amrita/vendors/dosa-corner');
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/stockLeft|dailyStock|orgId|vendorId|email/);
  });

  it('lists the org vendors', async () => {
    const res = await request(app).get('/api/v1/public/orgs/amrita');
    expect(res.body.vendors.map((v) => v.slug)).toEqual(['dosa-corner', 'north-bites']);
  });

  it('hospitals (public browsing off by default) and private orgs look missing (404)', async () => {
    expect((await request(app).get('/api/v1/public/orgs/city-hospital')).status).toBe(404);
    expect((await request(app).get('/api/v1/public/orgs/private-college')).status).toBe(404);
    expect((await request(app).get('/api/v1/public/orgs/no-such-org')).status).toBe(404);
    expect(privateCollege.publicBrowsing).toBe(false);
  });

  it('a pending (unapproved) org is never shown publicly', async () => {
    await Org.create({ name: 'Fake Amrita', slug: 'fake-amrita', type: 'college' }); // pending
    expect((await request(app).get('/api/v1/public/orgs/fake-amrita')).status).toBe(404);
  });
});

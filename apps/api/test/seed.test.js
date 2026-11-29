import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { Org, Vendor, MenuItem } from '../src/models/index.js';
import { seedDemoData, clearDemoData } from '../src/db/seedDemoData.js';
import { useTestDb } from './setup/db.js';

useTestDb();

beforeAll(async () => {
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
});

describe('seedDemoData', () => {
  it('creates 2 orgs, 4 vendors, 12 menu items and 8 users', async () => {
    expect(await seedDemoData({ bcryptRounds: 4 })).toEqual({
      orgs: 2,
      vendors: 4,
      items: 12,
      users: 8,
    });
  });

  it('each org only sees its own "dosa-corner" and its own menu', async () => {
    const amrita = await Org.findOne({ slug: 'amrita-cbe' });
    const hospital = await Org.findOne({ slug: 'city-hospital' });

    const aDosa = await Vendor.findOne({ orgId: amrita._id, slug: 'dosa-corner' });
    const hDosa = await Vendor.findOne({ orgId: hospital._id, slug: 'dosa-corner' });
    expect(aDosa._id.equals(hDosa._id)).toBe(false);

    const hospitalMenu = await MenuItem.find({ orgId: hospital._id }).lean();
    expect(hospitalMenu.map((i) => i.name)).not.toContain('Chicken Biryani');
    expect(hospital.publicBrowsing).toBe(false);
  });

  it('clearDemoData removes everything again', async () => {
    await clearDemoData();
    expect(await Org.countDocuments({})).toBe(0);
    expect(await Vendor.countDocuments({}).setOptions({ allTenants: true })).toBe(0);
  });
});

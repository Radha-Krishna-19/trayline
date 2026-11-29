import { Org, Vendor, MenuItem } from '../models/index.js';

// Demo data for local development: one college and one hospital, so tenant
// isolation can be seen with real-looking data. Users come in Phase 4 (they
// need real password hashing first).

const MON_TO_SAT = [1, 2, 3, 4, 5, 6];
const hours = (open, close) => MON_TO_SAT.map((day) => ({ day, open, close }));

const DEMO = [
  {
    org: {
      name: 'Amrita Coimbatore',
      slug: 'amrita-cbe',
      type: 'college',
      allowedEmailDomains: ['cb.students.amrita.edu'],
    },
    vendors: [
      {
        vendor: {
          name: 'Dosa Corner',
          slug: 'dosa-corner',
          description: 'Crisp dosas and filter coffee.',
          hours: hours('07:30', '20:00'),
        },
        items: [
          ['Masala Dosa', 6000, 'Dosa', true, []],
          ['Ghee Roast', 7000, 'Dosa', true, ['dairy']],
          ['Egg Dosa', 6500, 'Dosa', false, ['egg']],
          ['Filter Coffee', 2000, 'Drinks', true, ['dairy']],
        ],
      },
      {
        vendor: {
          name: 'North Bites',
          slug: 'north-bites',
          description: 'Rotis, curries and chaat.',
          hours: hours('11:30', '21:00'),
          slotCapacity: 15,
        },
        items: [
          ['Paneer Butter Masala + 2 Roti', 12000, 'Meals', true, ['dairy']],
          ['Chicken Biryani', 15000, 'Meals', false, ['spicy']],
          ['Pani Puri', 4000, 'Chaat', true, ['jain']],
        ],
      },
    ],
  },
  {
    org: { name: 'City Hospital', slug: 'city-hospital', type: 'hospital' },
    vendors: [
      {
        // Same slug as Amrita's vendor ON PURPOSE: proves slugs are unique per org.
        vendor: {
          name: 'Dosa Corner',
          slug: 'dosa-corner',
          description: 'Light, low-oil meals.',
          hours: hours('07:00', '19:00'),
        },
        items: [
          ['Plain Idli (2)', 3000, 'Breakfast', true, ['vegan']],
          ['Vegetable Upma', 3500, 'Breakfast', true, ['gluten']],
          ['Curd Rice', 4500, 'Meals', true, ['dairy']],
        ],
      },
    ],
  },
];

/**
 * Insert the demo orgs, vendors and menu items. Assumes Mongoose is connected.
 * @returns {Promise<{ orgs: number, vendors: number, items: number }>}
 */
export async function seedDemoData() {
  const counts = { orgs: 0, vendors: 0, items: 0 };

  for (const { org, vendors } of DEMO) {
    const createdOrg = await Org.create(org);
    counts.orgs += 1;

    for (const { vendor, items } of vendors) {
      const createdVendor = await Vendor.create({ ...vendor, orgId: createdOrg._id });
      counts.vendors += 1;

      await MenuItem.create(
        items.map(([name, pricePaise, category, isVeg, tags]) => ({
          orgId: createdOrg._id,
          vendorId: createdVendor._id,
          name,
          pricePaise,
          category,
          isVeg,
          tags,
        })),
      );
      counts.items += items.length;
    }
  }
  return counts;
}

/** Remove everything the seed creates (only used with --reset, never in production). */
export async function clearDemoData() {
  await Promise.all(
    [MenuItem, Vendor].map(
      (Model) => Model.deleteMany({}).setOptions({ allTenants: true }), // explicit: wipe ALL orgs
    ),
  );
  await Org.deleteMany({});
}

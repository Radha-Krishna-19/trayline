import { Org, Vendor, MenuItem, User, RefreshToken } from '../models/index.js';
import { hashPassword } from '../lib/password.js';

// Demo data for LOCAL DEVELOPMENT ONLY (the seed script refuses production):
// one college and one hospital, so tenant isolation can be seen with real-looking data.

/** Every demo user's password. Dev only; never used for a real account. */
export const DEMO_PASSWORD = 'Trayline-demo-2026!';

const MON_TO_SAT = [1, 2, 3, 4, 5, 6];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const hours = (open, close, days = MON_TO_SAT) => days.map((day) => ({ day, open, close }));

// Menu rows: [name, pricePaise, category, isVeg, tags, suitableDiets]
const DEMO = [
  {
    org: {
      name: 'Amrita Coimbatore',
      slug: 'amrita-cbe',
      type: 'college',
      status: 'active',
      allowedEmailDomains: ['cb.students.amrita.edu', 'cb.amrita.edu'],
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
        staff: [
          ['Dosa Corner Manager', 'dosa.manager@cb.amrita.edu', 'vendor_manager'],
          ['Dosa Corner Kitchen', 'dosa.kitchen@cb.amrita.edu', 'kitchen_staff'],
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
        staff: [],
      },
    ],
    users: [
      ['Amrita Canteen Admin', 'admin@cb.amrita.edu', 'org_admin'],
      ['Ravi Kumar', 'ravi@cb.students.amrita.edu', 'customer'],
    ],
  },
  {
    org: {
      name: 'City Hospital',
      slug: 'city-hospital',
      type: 'hospital',
      status: 'active',
      allowedEmailDomains: ['cityhospital.org'],
    },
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
          ['Plain Idli (2)', 3000, 'Breakfast', true, ['vegan'], ['normal', 'diabetic', 'soft']],
          ['Vegetable Upma', 3500, 'Breakfast', true, ['gluten'], ['normal', 'diabetic']],
          ['Curd Rice', 4500, 'Meals', true, ['dairy'], ['normal', 'soft', 'low_salt']],
        ],
        staff: [['Hospital Kitchen', 'kitchen@cityhospital.org', 'kitchen_staff']],
      },
      {
        // 24-hour canteen: the window runs past midnight (22:00 → 06:00).
        vendor: {
          name: 'Night Canteen',
          slug: 'night-canteen',
          description: 'Open through the night for staff and attendants.',
          hours: [...hours('06:00', '22:00', EVERY_DAY), ...hours('22:00', '06:00', EVERY_DAY)],
        },
        items: [
          ['Tea', 1500, 'Drinks', true, ['dairy'], ['normal', 'diabetic', 'liquid']],
          ['Vegetable Sandwich', 5000, 'Snacks', true, ['gluten', 'dairy'], ['normal']],
        ],
        staff: [],
      },
    ],
    users: [
      ['City Hospital Admin', 'admin@cityhospital.org', 'org_admin'],
      ['Ward 3 Front Desk', 'desk.ward3@cityhospital.org', 'front_desk'],
      ['Nurse Priya', 'priya@cityhospital.org', 'customer'],
    ],
  },
];

/**
 * Insert the demo orgs, vendors, menu items and users. Assumes Mongoose is connected.
 * @param {{ bcryptRounds?: number }} [options] low rounds keep tests fast
 * @returns {Promise<{ orgs: number, vendors: number, items: number, users: number }>}
 */
export async function seedDemoData({ bcryptRounds = 12 } = {}) {
  const counts = { orgs: 0, vendors: 0, items: 0, users: 0 };
  const passwordHash = await hashPassword(DEMO_PASSWORD, bcryptRounds);
  const userDoc = (orgId, [name, email, role], vendorId) => ({
    orgId,
    name,
    email,
    role,
    vendorId,
    passwordHash,
    joinedVia: 'seed',
    emailVerified: true,
    consentAt: new Date(),
  });

  for (const { org, vendors, users } of DEMO) {
    const createdOrg = await Org.create(org);
    counts.orgs += 1;

    for (const { vendor, items, staff } of vendors) {
      const createdVendor = await Vendor.create({ ...vendor, orgId: createdOrg._id });
      counts.vendors += 1;

      await MenuItem.create(
        items.map(([name, pricePaise, category, isVeg, tags, suitableDiets = ['normal']]) => ({
          orgId: createdOrg._id,
          vendorId: createdVendor._id,
          name,
          pricePaise,
          category,
          isVeg,
          tags,
          suitableDiets,
        })),
      );
      counts.items += items.length;

      await User.create(staff.map((s) => userDoc(createdOrg._id, s, createdVendor._id)));
      counts.users += staff.length;
    }

    await User.create(users.map((u) => userDoc(createdOrg._id, u)));
    counts.users += users.length;
  }
  return counts;
}

/** Remove everything the seed creates (only used with --reset, never in production). */
export async function clearDemoData() {
  // allTenants: an explicit, searchable "yes, wipe EVERY org" (dev seed only).
  await Promise.all(
    [MenuItem, Vendor, User].map((Model) => Model.deleteMany({}).setOptions({ allTenants: true })),
  );
  await Promise.all([Org.deleteMany({}), RefreshToken.deleteMany({})]);
}

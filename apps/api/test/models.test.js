import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { Org, User, Vendor, MenuItem, Order, SlotBooking, Invite } from '../src/models/index.js';
import { useTestDb } from './setup/db.js';

useTestDb();

let amrita;
let hospital;

beforeAll(async () => {
  // Build every unique index before testing duplicates.
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  [amrita, hospital] = await Org.create([
    { name: 'Amrita CBE', slug: 'amrita-cbe', type: 'college' },
    { name: 'City Hospital', slug: 'city-hospital', type: 'hospital' },
  ]);
});

describe('Org', () => {
  it('hospitals default to private menus, others to public', () => {
    expect(amrita.publicBrowsing).toBe(true);
    expect(hospital.publicBrowsing).toBe(false);
  });

  it('new orgs start pending; open sign-up defaults on for hospitals, off for colleges', () => {
    expect(amrita.status).toBe('pending');
    expect(amrita.openSignup).toBe(false);
    expect(hospital.openSignup).toBe(true);
  });

  it('domain matching is exact; open sign-up makes everyone else a visitor', () => {
    const org = new Org({ name: 'X', slug: 'x1', type: 'college' });
    org.allowedEmailDomains = ['cb.students.amrita.edu'];
    expect(org.selfSignupRoute('a@cb.students.amrita.edu')).toBe('domain');
    expect(org.selfSignupRoute('a@students.amrita.edu')).toBeNull();
    expect(org.selfSignupRoute('a@gmail.com')).toBeNull();
    org.openSignup = true;
    expect(org.selfSignupRoute('a@gmail.com')).toBe('open');
  });

  it('slug cannot be changed after creation (printed QR codes must keep working)', async () => {
    amrita.slug = 'renamed';
    await amrita.save();
    const fresh = await Org.findById(amrita._id);
    expect(fresh.slug).toBe('amrita-cbe');
  });

  it('slug is unique across the platform', async () => {
    await expect(Org.create({ name: 'Dup', slug: 'amrita-cbe', type: 'office' })).rejects.toThrow(
      /duplicate key/,
    );
  });
});

describe('Vendor', () => {
  it('same slug is allowed in two different orgs', async () => {
    await Vendor.create({ orgId: amrita._id, name: 'Dosa Corner', slug: 'dosa-corner' });
    await expect(
      Vendor.create({ orgId: hospital._id, name: 'Dosa Corner', slug: 'dosa-corner' }),
    ).resolves.toBeTruthy();
  });

  it('but not twice in the same org', async () => {
    await expect(
      Vendor.create({ orgId: amrita._id, name: 'Dosa Corner 2', slug: 'dosa-corner' }),
    ).rejects.toThrow(/duplicate key/);
  });
});

describe('User', () => {
  const base = {
    name: 'Ravi',
    email: 'ravi@x.com',
    passwordHash: 'hash-placeholder',
    joinedVia: 'seed',
  };

  it('same email may exist once per org', async () => {
    await User.create({ ...base, orgId: amrita._id });
    await User.create({ ...base, orgId: hospital._id });
    await expect(User.create({ ...base, orgId: amrita._id })).rejects.toThrow(/duplicate key/);
  });

  it('never returns passwordHash by default, nor in JSON', async () => {
    const u = await User.findOne({ orgId: amrita._id, email: 'ravi@x.com' });
    expect(u.passwordHash).toBeUndefined();
    const withHash = await User.findOne({ orgId: amrita._id, email: 'ravi@x.com' }).select(
      '+passwordHash',
    );
    expect(withHash.passwordHash).toBe('hash-placeholder');
    expect(JSON.stringify(withHash)).not.toContain('hash-placeholder');
  });

  it('patient accounts need no email or password; two of them do not collide', async () => {
    const patient = {
      orgId: hospital._id,
      name: 'Bed 12',
      kind: 'patient',
      joinedVia: 'patient_pass',
    };
    await User.create(patient);
    await expect(User.create({ ...patient, name: 'Bed 13' })).resolves.toBeTruthy();
  });

  it('members still need an email and a password', async () => {
    await expect(
      User.create({ orgId: amrita._id, name: 'No Email', joinedVia: 'seed' }),
    ).rejects.toThrow(/email/);
  });

  it('vendor staff must have a vendorId', async () => {
    await expect(
      User.create({ ...base, email: 'k@x.com', orgId: amrita._id, role: 'kitchen_staff' }),
    ).rejects.toThrow(/vendorId/);
  });
});

describe('MenuItem', () => {
  const item = () => ({
    orgId: amrita._id,
    vendorId: new mongoose.Types.ObjectId(),
    name: 'Masala Dosa',
    pricePaise: 6000,
    category: 'Dosa',
    isVeg: true,
  });

  it('stores prices as integer paise', async () => {
    const m = await MenuItem.create(item());
    expect(m.pricePaise).toBe(6000);
  });

  it('rejects a float price', async () => {
    await expect(MenuItem.create({ ...item(), pricePaise: 60.5 })).rejects.toThrow(/whole number/);
  });

  it('rejects unknown diet tags', async () => {
    await expect(MenuItem.create({ ...item(), tags: ['tasty'] })).rejects.toThrow();
  });
});

describe('Order', () => {
  const order = () => ({
    orgId: amrita._id,
    vendorId: new mongoose.Types.ObjectId(),
    customerId: new mongoose.Types.ObjectId(),
    placedBy: new mongoose.Types.ObjectId(),
    items: [
      { menuItemId: new mongoose.Types.ObjectId(), name: 'Masala Dosa', pricePaise: 6000, qty: 2 },
    ],
    totalPaise: 12000,
    slotStart: new Date('2026-12-01T07:00:00Z'),
    idempotencyKey: 'key-1',
    payment: { method: 'counter' },
  });

  it('starts as PLACED with payment pending', async () => {
    const o = await Order.create(order());
    expect(o.status).toBe('PLACED');
    expect(o.payment.status).toBe('pending');
  });

  it('same idempotency key + customer + vendor cannot create a second order', async () => {
    const first = order();
    await Order.create({ ...first, idempotencyKey: 'dup' });
    await expect(Order.create({ ...first, idempotencyKey: 'dup' })).rejects.toThrow(
      /duplicate key/,
    );
  });

  it('needs at least one item', async () => {
    await expect(Order.create({ ...order(), idempotencyKey: 'k3', items: [] })).rejects.toThrow(
      /at least one item/,
    );
  });
});

describe('SlotBooking', () => {
  it('one counter per vendor + slot', async () => {
    const s = { orgId: amrita._id, vendorId: new mongoose.Types.ObjectId(), slotStart: new Date() };
    await SlotBooking.create(s);
    await expect(SlotBooking.create(s)).rejects.toThrow(/duplicate key/);
  });
});

describe('Invite', () => {
  it('can never grant platform_admin', async () => {
    await expect(
      Invite.create({
        orgId: amrita._id,
        role: 'platform_admin',
        tokenHash: 'h',
        expiresAt: new Date(),
        createdBy: new mongoose.Types.ObjectId(),
      }),
    ).rejects.toThrow(/role/);
  });
});

describe('every tenant model is guarded', () => {
  it.each([User, Vendor, MenuItem, Order, SlotBooking, Invite].map((m) => [m.modelName, m]))(
    '%s throws on a query without orgId',
    async (_name, Model) => {
      await expect(Model.find({})).rejects.toThrow(/without an exact orgId/);
    },
  );
});

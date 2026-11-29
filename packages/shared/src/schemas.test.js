import { describe, it, expect } from 'vitest';
import {
  orgCreateSchema,
  registerSchema,
  vendorCreateSchema,
  menuItemCreateSchema,
  checkoutSchema,
  otpVerifySchema,
} from './index.js';

const ID = '665f1b2c3d4e5f6a7b8c9d0e';

describe('orgCreateSchema', () => {
  it('accepts a valid org and fills defaults', () => {
    const org = orgCreateSchema.parse({ name: 'Amrita CBE', slug: 'amrita-cbe', type: 'college' });
    expect(org).toMatchObject({ timezone: 'Asia/Kolkata', allowedEmailDomains: [] });
  });

  it('lowercases email domains and rejects bad ones', () => {
    const org = orgCreateSchema.parse({
      name: 'A',
      slug: 'a1',
      type: 'college',
      allowedEmailDomains: ['CB.Students.Amrita.EDU'],
    });
    expect(org.allowedEmailDomains).toEqual(['cb.students.amrita.edu']);
    expect(() =>
      orgCreateSchema.parse({
        name: 'A',
        slug: 'a1',
        type: 'college',
        allowedEmailDomains: ['@x'],
      }),
    ).toThrow();
  });

  it('refuses public email providers as an org domain', () => {
    expect(() =>
      orgCreateSchema.parse({
        name: 'A',
        slug: 'a1',
        type: 'college',
        allowedEmailDomains: ['gmail.com'],
      }),
    ).toThrow(/Public email providers/);
  });

  it('rejects unknown timezones, bad slugs and unknown fields', () => {
    const base = { name: 'A', slug: 'a1', type: 'college' };
    expect(() => orgCreateSchema.parse({ ...base, timezone: 'Mars/Base' })).toThrow();
    expect(() => orgCreateSchema.parse({ ...base, slug: 'Has Spaces' })).toThrow();
    expect(() => orgCreateSchema.parse({ ...base, ownerId: ID })).toThrow();
  });
});

describe('registerSchema', () => {
  const valid = {
    orgSlug: 'amrita-cbe',
    name: 'Ravi',
    email: ' Ravi@CB.Amrita.edu ',
    password: 'longenough1',
    acceptPrivacy: true,
  };

  it('normalises the email (trim + lowercase)', () => {
    expect(registerSchema.parse(valid).email).toBe('ravi@cb.amrita.edu');
  });

  it('requires explicit privacy consent', () => {
    expect(() => registerSchema.parse({ ...valid, acceptPrivacy: false })).toThrow();
    const { acceptPrivacy: _a, ...noConsent } = valid;
    expect(() => registerSchema.parse(noConsent)).toThrow();
  });

  it('rejects short passwords', () => {
    expect(() => registerSchema.parse({ ...valid, password: 'short' })).toThrow();
  });

  it('mass assignment: a client cannot choose its own role', () => {
    expect(() => registerSchema.parse({ ...valid, role: 'org_admin' })).toThrow();
  });
});

describe('vendorCreateSchema', () => {
  it('fills slot defaults (10-min slots, capacity 10, 15-min lead)', () => {
    const v = vendorCreateSchema.parse({ name: 'Dosa Corner', slug: 'dosa-corner' });
    expect(v).toMatchObject({ slotMinutes: 10, slotCapacity: 10, minLeadMinutes: 15 });
  });

  it('allows overnight hours but not a zero-length window', () => {
    expect(() =>
      vendorCreateSchema.parse({
        name: 'X',
        slug: 'x1',
        hours: [{ day: 1, open: '22:00', close: '06:00' }],
      }),
    ).not.toThrow(); // overnight window (24-hour hospital canteen)
    expect(() =>
      vendorCreateSchema.parse({
        name: 'X',
        slug: 'x1',
        hours: [{ day: 1, open: '09:00', close: '09:00' }],
      }),
    ).toThrow(/cannot be the same/);
  });
});

describe('menuItemCreateSchema', () => {
  const valid = {
    vendorId: ID,
    name: 'Masala Dosa',
    pricePaise: 6000,
    category: 'Dosa',
    isVeg: true,
  };

  it('accepts integer paise', () => {
    expect(menuItemCreateSchema.parse(valid).pricePaise).toBe(6000);
  });

  it('rejects float prices (money is never a float)', () => {
    expect(() => menuItemCreateSchema.parse({ ...valid, pricePaise: 60.5 })).toThrow();
  });

  it('rejects unknown diet tags and duplicates', () => {
    expect(() => menuItemCreateSchema.parse({ ...valid, tags: ['halal-ish'] })).toThrow();
    expect(() => menuItemCreateSchema.parse({ ...valid, tags: ['vegan', 'vegan'] })).toThrow();
  });
});

describe('checkoutSchema', () => {
  const order = {
    vendorId: ID,
    slotStart: '2026-12-01T12:30:00+05:30',
    items: [{ menuItemId: ID, qty: 2 }],
  };

  it('accepts a valid checkout', () => {
    expect(() => checkoutSchema.parse({ orders: [order], paymentMethod: 'counter' })).not.toThrow();
  });

  it('price tampering: the client cannot send prices', () => {
    expect(() =>
      checkoutSchema.parse({
        orders: [{ ...order, items: [{ menuItemId: ID, qty: 1, pricePaise: 1 }] }],
        paymentMethod: 'counter',
      }),
    ).toThrow();
  });

  it('rejects zero/huge quantities, duplicate lines and duplicate vendors', () => {
    const p = (o) => () => checkoutSchema.parse({ orders: o, paymentMethod: 'counter' });
    expect(p([{ ...order, items: [{ menuItemId: ID, qty: 0 }] }])).toThrow();
    expect(p([{ ...order, items: [{ menuItemId: ID, qty: 500 }] }])).toThrow();
    expect(p([{ ...order, items: [order.items[0], order.items[0]] }])).toThrow();
    expect(p([order, order])).toThrow();
  });
});

describe('otpVerifySchema', () => {
  it('accepts exactly 4 digits, keeping leading zeros', () => {
    expect(otpVerifySchema.parse({ otp: '0042' }).otp).toBe('0042');
    expect(() => otpVerifySchema.parse({ otp: '42' })).toThrow();
    expect(() => otpVerifySchema.parse({ otp: 4242 })).toThrow();
  });
});

describe('update (PATCH) schemas never fill in defaults', () => {
  it('changing one org field leaves every other field untouched', async () => {
    const { orgUpdateSchema, vendorUpdateSchema, menuItemUpdateSchema } =
      await import('./index.js');
    expect(orgUpdateSchema.parse({ openSignup: true })).toEqual({ openSignup: true });
    expect(vendorUpdateSchema.parse({ slotCapacity: 25 })).toEqual({ slotCapacity: 25 });
    expect(menuItemUpdateSchema.parse({ pricePaise: 6500 })).toEqual({ pricePaise: 6500 });
  });

  it('still validates, still refuses immutable fields and empty updates', async () => {
    const { orgUpdateSchema, vendorUpdateSchema } = await import('./index.js');
    expect(() => vendorUpdateSchema.parse({ slotCapacity: 0 })).toThrow();
    expect(() => vendorUpdateSchema.parse({ slug: 'renamed' })).toThrow();
    expect(() => orgUpdateSchema.parse({})).toThrow(/Nothing to update/);
  });
});

import { describe, it, expect } from 'vitest';
import { ROLES, ORDER_STATUS, ORG_TYPES } from './index.js';

describe('shared constants', () => {
  it('has exactly the six roles from SPEC §3', () => {
    expect(Object.values(ROLES)).toEqual([
      'platform_admin',
      'org_admin',
      'front_desk',
      'vendor_manager',
      'kitchen_staff',
      'customer',
    ]);
  });

  it('has exactly the six order statuses from SPEC §4.8', () => {
    expect(Object.values(ORDER_STATUS)).toEqual([
      'PLACED',
      'PREPARING',
      'READY',
      'COLLECTED',
      'CANCELLED',
      'EXPIRED',
    ]);
  });

  it('cannot be changed at runtime', () => {
    expect(Object.isFrozen(ROLES)).toBe(true);
    expect(Object.isFrozen(ORDER_STATUS)).toBe(true);
    expect(Object.isFrozen(ORG_TYPES)).toBe(true);
  });
});

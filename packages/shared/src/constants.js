// Values used by both the API and the web app. One source of truth (SPEC.md §3, §4.8).
// Object.freeze stops anyone from changing them at runtime by accident.

/** User roles, from most to least privileged. */
export const ROLES = Object.freeze({
  PLATFORM_ADMIN: 'platform_admin',
  ORG_ADMIN: 'org_admin',
  VENDOR_MANAGER: 'vendor_manager',
  KITCHEN_STAFF: 'kitchen_staff',
  CUSTOMER: 'customer',
});

/** Every status an order can be in. Allowed transitions are NOT defined here (Phase 6). */
export const ORDER_STATUS = Object.freeze({
  PLACED: 'PLACED',
  PREPARING: 'PREPARING',
  READY: 'READY',
  COLLECTED: 'COLLECTED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
});

/** Kinds of organisation (SPEC.md §5, Org.type). */
export const ORG_TYPES = Object.freeze([
  'college',
  'office',
  'hospital',
  'foodcourt',
  'event',
  'other',
]);

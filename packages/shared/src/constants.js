// Values used by both the API and the web app. One source of truth (SPEC.md §3, §4, §5).
// Object.freeze stops anyone from changing them at runtime by accident.

/** User roles, from most to least privileged. */
export const ROLES = Object.freeze({
  PLATFORM_ADMIN: 'platform_admin',
  ORG_ADMIN: 'org_admin',
  FRONT_DESK: 'front_desk', // hospitals: can only manage patient passes
  VENDOR_MANAGER: 'vendor_manager',
  KITCHEN_STAFF: 'kitchen_staff',
  CUSTOMER: 'customer',
});

/** Roles that belong to ONE vendor and must have a vendorId. */
export const VENDOR_ROLES = Object.freeze([ROLES.VENDOR_MANAGER, ROLES.KITCHEN_STAFF]);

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
  'restaurant',
  'event',
  'other',
]);

/** Org types where anyone may sign up by default (restaurants, and hospital visitors). */
export const OPEN_SIGNUP_TYPES = Object.freeze(['restaurant', 'foodcourt', 'event', 'hospital']);

/** Org lifecycle: new orgs wait for platform-admin approval. */
export const ORG_STATUS = Object.freeze({
  PENDING: 'pending',
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
});

/**
 * Public email providers. These can never be an org's "allowed domain",
 * otherwise anyone in the world could join a college as a student.
 */
export const PUBLIC_EMAIL_DOMAINS = Object.freeze([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'yahoo.co.in',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'rediffmail.com',
  'zoho.com',
  'yandex.com',
  'gmx.com',
  'mail.com',
]);

/** Hospital diet codes, set by clinical staff on a patient pass. Never a diagnosis. */
export const DIET_CODES = Object.freeze([
  'normal',
  'diabetic',
  'soft',
  'liquid',
  'low_salt',
  'renal',
  'nil_by_mouth',
]);

/** Allergen and diet tags on menu items (SPEC.md §4.2). */
export const DIET_TAGS = Object.freeze([
  'vegan',
  'jain',
  'gluten',
  'nuts',
  'dairy',
  'egg',
  'soy',
  'spicy',
]);

/** Payment is mocked in v1 (SPEC.md §4.12). */
export const PAYMENT_METHODS = Object.freeze(['counter', 'test_payment', 'patient_account']);
export const PAYMENT_STATUS = Object.freeze(['pending', 'paid', 'refunded']);

/** Limits shared by API validation and web forms. */
export const LIMITS = Object.freeze({
  MAX_ITEM_QTY: 20,
  MAX_ITEMS_PER_ORDER: 30,
  MAX_PRICE_PAISE: 10_000_00, // ₹10,000 per item: anything above is surely a typo
  PASSWORD_MIN: 10,
  PASSWORD_MAX: 128, // input cap (stops huge-payload abuse at login)
  PASSWORD_MAX_BYTES: 72, // bcrypt silently ignores everything after 72 bytes
});

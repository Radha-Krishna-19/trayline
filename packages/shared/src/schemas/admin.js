import { z } from 'zod';
import { ROLES, VENDOR_ROLES } from '../constants.js';
import { email, linkToken, name, objectId } from './common.js';
import { orgCreateSchema } from './org.js';
import { password } from './user.js';

// ─── Org applications (self-serve sign-up of a whole organisation) ─────────
/** A college/hospital/restaurant applies; it stays PENDING until a platform admin approves. */
export const orgApplicationSchema = z.strictObject({
  org: orgCreateSchema,
  admin: z.strictObject({
    name,
    email,
    password,
    acceptPrivacy: z.literal(true, { message: 'You must accept the privacy notice' }),
  }),
});

export const orgStatusQuerySchema = z.strictObject({
  status: z.enum(['pending', 'active', 'suspended']).optional(),
});

// ─── Invites ───────────────────────────────────────────────────────────────
/** Roles an invite can grant. Never platform_admin. */
const INVITABLE_ROLES = Object.values(ROLES).filter((r) => r !== ROLES.PLATFORM_ADMIN);

export const inviteCreateSchema = z
  .strictObject({
    role: z.enum(INVITABLE_ROLES),
    vendorId: objectId.optional(),
    // Optional: lock the invite to one email address (and email it to them).
    email: email.optional(),
    maxUses: z.number().int().min(1).max(500).default(1),
    expiresInHours: z
      .number()
      .int()
      .min(1)
      .max(24 * 30)
      .default(72),
  })
  .refine((i) => !VENDOR_ROLES.includes(i.role) || i.vendorId, {
    message: 'Vendor staff invites need a vendorId',
    path: ['vendorId'],
  })
  .refine((i) => VENDOR_ROLES.includes(i.role) || !i.vendorId, {
    message: 'Only vendor staff invites take a vendorId',
    path: ['vendorId'],
  })
  .refine((i) => !i.email || i.maxUses === 1, {
    message: 'An invite locked to one email can only be used once',
    path: ['maxUses'],
  });

export const inviteAcceptSchema = z.strictObject({
  token: linkToken,
  name,
  email,
  password,
  acceptPrivacy: z.literal(true, { message: 'You must accept the privacy notice' }),
});

// ─── User management ───────────────────────────────────────────────────────
export const userListQuerySchema = z.strictObject({
  role: z.enum(Object.values(ROLES)).optional(),
  status: z.enum(['active', 'disabled', 'deleted']).optional(),
  joinedVia: z.enum(['domain', 'open', 'invite', 'patient_pass', 'seed', 'org_signup']).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

/** What an admin may change about another user. Name/email belong to the user. */
export const userUpdateSchema = z
  .strictObject({
    role: z.enum(INVITABLE_ROLES).optional(),
    vendorId: objectId.nullable().optional(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .refine((u) => Object.keys(u).length > 0, { message: 'Nothing to update' });

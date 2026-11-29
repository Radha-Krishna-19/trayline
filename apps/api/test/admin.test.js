import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { Org, User, Vendor, Invite, RefreshToken, EmailToken } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { hashToken } from '../src/lib/tokens.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();
const { app, mailer } = buildTestApp();
const PASSWORD = 'correct-horse-battery';

const send = (target, method, url, body) =>
  (typeof target.listen === 'function' ? request(target) : target)
    [method](url)
    .set('Origin', ORIGIN)
    .send(body);

let platformOrg, amrita, hospital, dosa, hospitalVendor;
let platformAdmin, amritaAdmin, dosaManager, dosaCook, student;

async function user(org, overrides) {
  return User.create({
    orgId: org._id,
    name: 'Someone',
    passwordHash: await hashPassword(PASSWORD, 4),
    joinedVia: 'seed',
    emailVerified: true,
    ...overrides,
  });
}

async function loginAs(u, org) {
  const agent = request.agent(app);
  const res = await send(agent, 'post', '/api/v1/auth/login', {
    orgSlug: org.slug,
    email: u.email,
    password: PASSWORD,
  });
  expect(res.status, `login ${u.email}`).toBe(200);
  return agent;
}

const linkToken = (link) => link.split('/').pop();

beforeAll(async () => {
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  [platformOrg, amrita, hospital] = await Org.create([
    { name: 'Trayline Platform', slug: 'platform', type: 'other', status: 'active' },
    {
      name: 'Amrita',
      slug: 'amrita',
      type: 'college',
      status: 'active',
      allowedEmailDomains: ['cb.amrita.edu'],
    },
    { name: 'City Hospital', slug: 'city-hospital', type: 'hospital', status: 'active' },
  ]);
  [dosa, hospitalVendor] = await Vendor.create([
    { orgId: amrita._id, name: 'Dosa Corner', slug: 'dosa-corner' },
    { orgId: hospital._id, name: 'Ward Kitchen', slug: 'ward-kitchen' },
  ]);
  platformAdmin = await user(platformOrg, { email: 'me@trayline.dev', role: 'platform_admin' });
  amritaAdmin = await user(amrita, { email: 'admin@cb.amrita.edu', role: 'org_admin' });
  dosaManager = await user(amrita, {
    email: 'manager@cb.amrita.edu',
    role: 'vendor_manager',
    vendorId: dosa._id,
  });
  dosaCook = await user(amrita, {
    email: 'cook@cb.amrita.edu',
    role: 'kitchen_staff',
    vendorId: dosa._id,
  });
  student = await user(amrita, { email: 'student@cb.amrita.edu' });
});

beforeEach(() => {
  mailer.outbox.length = 0;
});

// ─── Org applications + platform approval ───────────────────────────────────
describe('org application → platform approval', () => {
  const application = (slug, over = {}) => ({
    org: { name: 'Spice Hub', slug, type: 'restaurant' },
    admin: {
      name: 'Owner',
      email: `owner@${slug}.in`,
      password: PASSWORD,
      acceptPrivacy: true,
    },
    ...over,
  });

  it('creates a PENDING org with its admin; nobody can log in until approved', async () => {
    const res = await send(app, 'post', '/api/v1/orgs/apply', application('spice-hub'));
    expect(res.status).toBe(201);
    expect(res.body.org.status).toBe('pending');
    expect(mailer.outbox[0].subject).toMatch(/verify/i);

    const login = await send(app, 'post', '/api/v1/auth/login', {
      orgSlug: 'spice-hub',
      email: 'owner@spice-hub.in',
      password: PASSWORD,
    });
    expect(login.status).toBe(401);
  });

  it('platform admin approves → the org admin is emailed and can log in', async () => {
    await send(app, 'post', '/api/v1/orgs/apply', application('chai-point'));
    const org = await Org.findOne({ slug: 'chai-point' });
    const pa = await loginAs(platformAdmin, platformOrg);

    const pending = await pa.get('/api/v1/platform/orgs?status=pending');
    expect(pending.body.orgs.map((o) => o.slug)).toContain('chai-point');
    expect(pending.body.orgs.map((o) => o.slug)).not.toContain('platform');

    mailer.outbox.length = 0;
    const res = await send(pa, 'post', `/api/v1/platform/orgs/${org._id}/approve`);
    expect(res.body.org.status).toBe('active');
    expect(mailer.outbox[0]).toMatchObject({ to: 'owner@chai-point.in' });

    const login = await send(app, 'post', '/api/v1/auth/login', {
      orgSlug: 'chai-point',
      email: 'owner@chai-point.in',
      password: PASSWORD,
    });
    expect(login.status).toBe(200);
  });

  it('suspending an org signs everyone out and blocks login; reactivating restores it', async () => {
    const org = await Org.create({
      name: 'Temp',
      slug: 'temp-cafe',
      type: 'restaurant',
      status: 'active',
    });
    const owner = await user(org, { email: 'o@temp.in', role: 'org_admin' });
    const ownerAgent = await loginAs(owner, org);
    const pa = await loginAs(platformAdmin, platformOrg);

    await send(pa, 'post', `/api/v1/platform/orgs/${org._id}/suspend`);
    expect((await send(ownerAgent, 'post', '/api/v1/auth/refresh')).status).toBe(401);
    expect(await RefreshToken.countDocuments({ orgId: org._id, revokedAt: null })).toBe(0);

    await send(pa, 'post', `/api/v1/platform/orgs/${org._id}/reactivate`);
    await loginAs(owner, org);
  });

  it('slug already taken → 409, and NO half-created admin (transaction)', async () => {
    const res = await send(app, 'post', '/api/v1/orgs/apply', application('amrita'));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLUG_TAKEN');
    expect(
      await User.countDocuments({ email: 'owner@amrita.in' }).setOptions({ allTenants: true }),
    ).toBe(0);
  });

  it('reserved slugs are refused (no fake "platform" or "admin" orgs)', async () => {
    const res = await send(app, 'post', '/api/v1/orgs/apply', application('admin'));
    expect(res.status).toBe(400);
  });

  it('only platform admins reach /platform (an org admin gets 403)', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    expect((await admin.get('/api/v1/platform/orgs')).status).toBe(403);
  });
});

// ─── Own org settings ───────────────────────────────────────────────────────
describe('/org settings (org admin)', () => {
  it('org admin can turn on visitor sign-up; slug cannot be sent', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const res = await send(admin, 'patch', '/api/v1/org', { openSignup: true });
    expect(res.body.org.openSignup).toBe(true);
    expect((await send(admin, 'patch', '/api/v1/org', { slug: 'new' })).status).toBe(400);
    await send(admin, 'patch', '/api/v1/org', { openSignup: false });
  });

  it('refuses gmail.com as a college domain', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const res = await send(admin, 'patch', '/api/v1/org', { allowedEmailDomains: ['gmail.com'] });
    expect(res.status).toBe(400);
  });

  it('a customer cannot touch org settings (403)', async () => {
    const s = await loginAs(student, amrita);
    expect((await s.get('/api/v1/org')).status).toBe(403);
  });
});

// ─── Invites ────────────────────────────────────────────────────────────────
describe('invites', () => {
  const accept = (token, email, name = 'New Staff') =>
    send(app, 'post', '/api/v1/invites/accept', {
      token,
      name,
      email,
      password: PASSWORD,
      acceptPrivacy: true,
    });

  it("org admin invites a cook → link accepted → user gets the INVITE's role and vendor", async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const res = await send(admin, 'post', '/api/v1/invites', {
      role: 'kitchen_staff',
      vendorId: dosa._id.toString(),
    });
    expect(res.status).toBe(201);
    expect(res.body.link).toMatch(/\/join\/[A-Za-z0-9_-]{43}$/);

    const accepted = await accept(linkToken(res.body.link), 'newcook@gmail.com');
    expect(accepted.status).toBe(201);
    const created = await User.findOne({ orgId: amrita._id, email: 'newcook@gmail.com' });
    expect(created).toMatchObject({
      role: 'kitchen_staff',
      joinedVia: 'invite',
      emailVerified: false,
    });
    expect(created.vendorId.equals(dosa._id)).toBe(true);
    expect(mailer.outbox.at(-1).subject).toMatch(/verify/i); // shared link → verify the email
  });

  it('only the hash of the invite token is stored', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const { body } = await send(admin, 'post', '/api/v1/invites', { role: 'customer' });
    const token = linkToken(body.link);
    const stored = await Invite.findOne({ orgId: amrita._id, tokenHash: hashToken(token) }).select(
      '+tokenHash',
    );
    expect(stored.tokenHash).not.toBe(token);
  });

  it('maxUses: a single-use invite works once', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const { body } = await send(admin, 'post', '/api/v1/invites', { role: 'customer' });
    const token = linkToken(body.link);
    expect((await accept(token, 'first@gmail.com')).status).toBe(201);
    const second = await accept(token, 'second@gmail.com');
    expect(second.status).toBe(400);
    expect(second.body.error.code).toBe('INVALID_INVITE');
  });

  it('RACE: two people accept the last seat at the same moment → exactly one wins', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const { body } = await send(admin, 'post', '/api/v1/invites', { role: 'customer' });
    const token = linkToken(body.link);
    const results = await Promise.all([
      accept(token, 'racer1@gmail.com'),
      accept(token, 'racer2@gmail.com'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
  });

  it('email-locked invite: emailed, wrong email refused, right email arrives verified', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const { body } = await send(admin, 'post', '/api/v1/invites', {
      role: 'org_admin',
      email: 'deputy@cb.amrita.edu',
    });
    expect(mailer.outbox.at(-1)).toMatchObject({ to: 'deputy@cb.amrita.edu' });
    const token = linkToken(body.link);
    expect((await accept(token, 'intruder@gmail.com')).body.error.code).toBe(
      'INVITE_EMAIL_MISMATCH',
    );
    expect((await accept(token, 'deputy@cb.amrita.edu')).status).toBe(201);
    const deputy = await User.findOne({ orgId: amrita._id, email: 'deputy@cb.amrita.edu' });
    expect(deputy).toMatchObject({ role: 'org_admin', emailVerified: true });
  });

  it('existing email → 409, and the seat is NOT used up (transaction rolled back)', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const { body } = await send(admin, 'post', '/api/v1/invites', { role: 'customer' });
    const token = linkToken(body.link);
    const res = await accept(token, student.email);
    expect(res.status).toBe(409);
    const invite = await Invite.findOne({ orgId: amrita._id, tokenHash: hashToken(token) });
    expect(invite.uses).toBe(0);
  });

  it('expired and revoked invites are refused', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const a = await send(admin, 'post', '/api/v1/invites', { role: 'customer' });
    const b = await send(admin, 'post', '/api/v1/invites', { role: 'customer' });
    await Invite.updateOne(
      { orgId: amrita._id, tokenHash: hashToken(linkToken(a.body.link)) },
      { expiresAt: new Date(Date.now() - 1000) },
    );
    expect((await send(admin, 'delete', `/api/v1/invites/${b.body.invite.id}`)).status).toBe(204);
    expect((await accept(linkToken(a.body.link), 'x1@gmail.com')).status).toBe(400);
    expect((await accept(linkToken(b.body.link), 'x2@gmail.com')).status).toBe(400);
  });

  it('vendor manager: may invite kitchen staff to OWN vendor only', async () => {
    const mgr = await loginAs(dosaManager, amrita);
    const ok = await send(mgr, 'post', '/api/v1/invites', {
      role: 'kitchen_staff',
      vendorId: dosa._id.toString(),
    });
    expect(ok.status).toBe(201);
    const otherRole = await send(mgr, 'post', '/api/v1/invites', { role: 'org_admin' });
    expect(otherRole.status).toBe(403);
    const otherVendor = await send(mgr, 'post', '/api/v1/invites', {
      role: 'kitchen_staff',
      vendorId: new mongoose.Types.ObjectId().toString(),
    });
    expect(otherVendor.status).toBe(403);
  });

  it("IDOR: an admin cannot invite staff to ANOTHER org's vendor (404, no leak)", async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const res = await send(admin, 'post', '/api/v1/invites', {
      role: 'kitchen_staff',
      vendorId: hospitalVendor._id.toString(),
    });
    expect(res.status).toBe(404);
  });

  it('platform_admin can never be granted by invite; customers cannot invite', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    expect((await send(admin, 'post', '/api/v1/invites', { role: 'platform_admin' })).status).toBe(
      400,
    );
    const s = await loginAs(student, amrita);
    expect((await send(s, 'post', '/api/v1/invites', { role: 'customer' })).status).toBe(403);
  });
});

// ─── User management ────────────────────────────────────────────────────────
describe('user management', () => {
  it('org admin lists users; vendor manager sees only their own vendor staff', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const all = await admin.get('/api/v1/users?limit=100');
    expect(all.body.total).toBeGreaterThan(3);
    expect(JSON.stringify(all.body)).not.toMatch(/passwordHash/);

    const mgr = await loginAs(dosaManager, amrita);
    const own = await mgr.get('/api/v1/users');
    expect(own.body.items.every((u) => u.vendorId === dosa._id.toString())).toBe(true);
    expect(own.body.items.map((u) => u.email)).not.toContain(student.email);
  });

  it('disabling a user signs them out everywhere, immediately', async () => {
    const victim = await user(amrita, { email: 'leaving@cb.amrita.edu' });
    const victimAgent = await loginAs(victim, amrita);
    const admin = await loginAs(amritaAdmin, amrita);

    const res = await send(admin, 'patch', `/api/v1/users/${victim._id}`, { status: 'disabled' });
    expect(res.body.user.status).toBe('disabled');
    expect((await victimAgent.get('/api/v1/auth/me')).status).toBe(401);
    expect((await send(victimAgent, 'post', '/api/v1/auth/refresh')).status).toBe(401);
  });

  it('promote to kitchen staff needs a vendor from THIS org', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const u = await user(amrita, { email: 'promote@cb.amrita.edu' });
    const noVendor = await send(admin, 'patch', `/api/v1/users/${u._id}`, {
      role: 'kitchen_staff',
    });
    expect(noVendor.body.error.code).toBe('VENDOR_REQUIRED');
    const foreign = await send(admin, 'patch', `/api/v1/users/${u._id}`, {
      role: 'kitchen_staff',
      vendorId: hospitalVendor._id.toString(),
    });
    expect(foreign.status).toBe(404);
    const ok = await send(admin, 'patch', `/api/v1/users/${u._id}`, {
      role: 'kitchen_staff',
      vendorId: dosa._id.toString(),
    });
    expect(ok.body.user).toMatchObject({ role: 'kitchen_staff', vendorId: dosa._id.toString() });
  });

  it('cannot change yourself here, nor a user of another org (404)', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    const self = await send(admin, 'patch', `/api/v1/users/${amritaAdmin._id}`, {
      status: 'disabled',
    });
    expect(self.body.error.code).toBe('CANNOT_CHANGE_SELF');
    const hospitalUser = await user(hospital, { email: 'nurse@cityhospital.org' });
    const other = await send(admin, 'patch', `/api/v1/users/${hospitalUser._id}`, {
      status: 'disabled',
    });
    expect(other.status).toBe(404);
  });

  it('vendor manager may disable their own cook, but not change roles or touch students', async () => {
    const mgr = await loginAs(dosaManager, amrita);
    const roleChange = await send(mgr, 'patch', `/api/v1/users/${dosaCook._id}`, {
      role: 'org_admin',
    });
    expect(roleChange.status).toBe(403);
    const studentChange = await send(mgr, 'patch', `/api/v1/users/${student._id}`, {
      status: 'disabled',
    });
    expect(studentChange.status).toBe(403);
    const ok = await send(mgr, 'patch', `/api/v1/users/${dosaCook._id}`, { status: 'disabled' });
    expect(ok.status).toBe(200);
  });

  it('disable-visitors switches off every open-sign-up visitor at once, nobody else', async () => {
    const visitors = await Promise.all(
      [1, 2].map((i) => user(amrita, { email: `parent${i}@gmail.com`, joinedVia: 'open' })),
    );
    const admin = await loginAs(amritaAdmin, amrita);
    const res = await send(admin, 'post', '/api/v1/users/disable-visitors');
    expect(res.body.disabled).toBe(2);
    for (const v of visitors) {
      expect((await User.findOne({ _id: v._id, orgId: amrita._id })).status).toBe('disabled');
    }
    expect((await User.findOne({ _id: student._id, orgId: amrita._id })).status).toBe('active');
  });
});

// Keep the email-token collection tidy for other files.
beforeAll(async () => {
  await EmailToken.init();
});

describe('regression: PATCH must not reset other fields', () => {
  it('turning on visitor sign-up keeps the college email domains and timezone', async () => {
    const admin = await loginAs(amritaAdmin, amrita);
    await send(admin, 'patch', '/api/v1/org', { openSignup: true });
    const org = await Org.findById(amrita._id);
    expect(org.allowedEmailDomains).toEqual(['cb.amrita.edu']);
    expect(org.timezone).toBe('Asia/Kolkata');
    await send(admin, 'patch', '/api/v1/org', { openSignup: false });
  });
});

import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { Org, User, RefreshToken, EmailToken } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { hashToken } from '../src/lib/tokens.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();
const { app, mailer } = buildTestApp();

const PASSWORD = 'correct-horse-battery';
const NEW_PASSWORD = 'violet-lantern-ocean';
let college;

const post = (target, url, body) =>
  (typeof target.listen === 'function' ? request(target) : target)
    .post(url)
    .set('Origin', ORIGIN)
    .send(body);

/** The token from the last email's link, e.g. ".../verify-email?token=abc" → "abc". */
const tokenFromLastEmail = () => mailer.outbox.at(-1).text.match(/token=([A-Za-z0-9_-]{43})/)[1];

async function makeUser(overrides = {}) {
  return User.create({
    orgId: college._id,
    name: 'Meena',
    email: `u${Math.random().toString(36).slice(2, 8)}@cb.students.amrita.edu`,
    passwordHash: await hashPassword(PASSWORD, 4),
    joinedVia: 'seed',
    emailVerified: true,
    ...overrides,
  });
}

async function loginAgent(user, password = PASSWORD) {
  const agent = request.agent(app);
  const res = await post(agent, '/api/v1/auth/login', {
    orgSlug: 'amrita',
    email: user.email,
    password,
  });
  expect(res.status).toBe(200);
  return agent;
}

beforeAll(async () => {
  await Promise.all([User.init(), EmailToken.init(), RefreshToken.init()]);
  college = await Org.create({
    name: 'Amrita',
    slug: 'amrita',
    type: 'college',
    status: 'active',
    allowedEmailDomains: ['cb.students.amrita.edu'],
  });
});

beforeEach(() => {
  mailer.outbox.length = 0;
});

// ─── Email verification ─────────────────────────────────────────────────────
describe('email verification', () => {
  const register = (email) =>
    post(app, '/api/v1/auth/register', {
      orgSlug: 'amrita',
      name: 'Arjun',
      email,
      password: PASSWORD,
      acceptPrivacy: true,
    });

  it('sign-up sends a verification link; clicking it verifies the email', async () => {
    await register('arjun@cb.students.amrita.edu');
    expect(mailer.outbox).toHaveLength(1);
    expect(mailer.outbox[0]).toMatchObject({
      to: 'arjun@cb.students.amrita.edu',
      subject: expect.stringMatching(/verify/i),
    });

    const res = await post(app, '/api/v1/auth/verify-email', { token: tokenFromLastEmail() });
    expect(res.status).toBe(200);
    const user = await User.findOne({ orgId: college._id, email: 'arjun@cb.students.amrita.edu' });
    expect(user.emailVerified).toBe(true);
  });

  it('only a HASH of the link token is stored', async () => {
    await register('hashcheck@cb.students.amrita.edu');
    const token = tokenFromLastEmail();
    expect(await EmailToken.findOne({ tokenHash: token })).toBeNull();
    expect(await EmailToken.findOne({ tokenHash: hashToken(token) })).not.toBeNull();
  });

  it('a link works only once', async () => {
    await register('once@cb.students.amrita.edu');
    const token = tokenFromLastEmail();
    expect((await post(app, '/api/v1/auth/verify-email', { token })).status).toBe(200);
    const again = await post(app, '/api/v1/auth/verify-email', { token });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_LINK');
  });

  it('an expired link is refused', async () => {
    await register('late@cb.students.amrita.edu');
    const token = tokenFromLastEmail();
    await EmailToken.updateOne(
      { tokenHash: hashToken(token) },
      { expiresAt: new Date(Date.now() - 1000) },
    );
    expect((await post(app, '/api/v1/auth/verify-email', { token })).status).toBe(400);
  });

  it('signing up with an existing email emails the REAL owner, not the requester', async () => {
    const owner = await makeUser();
    const res = await register(owner.email);
    expect(res.status).toBe(202);
    expect(mailer.outbox).toHaveLength(1);
    expect(mailer.outbox[0].to).toBe(owner.email);
    expect(mailer.outbox[0].subject).toMatch(/tried to sign up/);
  });

  it('resend: only the NEWEST link works', async () => {
    const user = await makeUser({ emailVerified: false });
    const agent = await loginAgent(user);
    await post(agent, '/api/v1/auth/resend-verification');
    const first = tokenFromLastEmail();
    await post(agent, '/api/v1/auth/resend-verification');
    const second = tokenFromLastEmail();

    expect((await post(app, '/api/v1/auth/verify-email', { token: first })).status).toBe(400);
    expect((await post(app, '/api/v1/auth/verify-email', { token: second })).status).toBe(200);
  });

  it('resend sends nothing to an already-verified user', async () => {
    const user = await makeUser();
    const agent = await loginAgent(user);
    expect((await post(agent, '/api/v1/auth/resend-verification')).status).toBe(202);
    expect(mailer.outbox).toHaveLength(0);
  });

  it('rejects a malformed token without touching the database', async () => {
    const res = await post(app, '/api/v1/auth/verify-email', { token: 'abc' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

// ─── Password reset ─────────────────────────────────────────────────────────
describe('password reset', () => {
  it('no enumeration: same answer for an existing and an unknown email; mail only to the real one', async () => {
    const user = await makeUser();
    const known = await post(app, '/api/v1/auth/forgot-password', {
      orgSlug: 'amrita',
      email: user.email,
    });
    const unknown = await post(app, '/api/v1/auth/forgot-password', {
      orgSlug: 'amrita',
      email: 'ghost@cb.students.amrita.edu',
    });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(known.body).toEqual(unknown.body);
    expect(mailer.outbox).toHaveLength(1);
    expect(mailer.outbox[0].to).toBe(user.email);
  });

  it('full flow: new password works, old one fails, every session is signed out', async () => {
    const user = await makeUser();
    const phone = await loginAgent(user);
    await post(app, '/api/v1/auth/forgot-password', { orgSlug: 'amrita', email: user.email });

    const res = await post(app, '/api/v1/auth/reset-password', {
      token: tokenFromLastEmail(),
      password: NEW_PASSWORD,
    });
    expect(res.status).toBe(200);

    // Old sessions are gone (someone who stole a session is kicked out too).
    expect((await post(phone, '/api/v1/auth/refresh')).status).toBe(401);
    const login = (password) =>
      post(app, '/api/v1/auth/login', { orgSlug: 'amrita', email: user.email, password });
    expect((await login(PASSWORD)).status).toBe(401);
    expect((await login(NEW_PASSWORD)).status).toBe(200);
    // And the user is told about it.
    expect(mailer.outbox.at(-1).subject).toMatch(/password was changed/);
  });

  it('a weak new password is refused WITHOUT using up the link', async () => {
    const user = await makeUser();
    await post(app, '/api/v1/auth/forgot-password', { orgSlug: 'amrita', email: user.email });
    const token = tokenFromLastEmail();

    const weak = await post(app, '/api/v1/auth/reset-password', {
      token,
      password: 'password123',
    });
    expect(weak.body.error.code).toBe('WEAK_PASSWORD');
    const ok = await post(app, '/api/v1/auth/reset-password', { token, password: NEW_PASSWORD });
    expect(ok.status).toBe(200);
  });

  it('a reset link cannot be used to verify an email (one purpose per token)', async () => {
    const user = await makeUser({ emailVerified: false });
    await post(app, '/api/v1/auth/forgot-password', { orgSlug: 'amrita', email: user.email });
    const res = await post(app, '/api/v1/auth/verify-email', { token: tokenFromLastEmail() });
    expect(res.status).toBe(400);
  });

  it('no reset email for a disabled account', async () => {
    const user = await makeUser({ status: 'disabled' });
    await post(app, '/api/v1/auth/forgot-password', { orgSlug: 'amrita', email: user.email });
    expect(mailer.outbox).toHaveLength(0);
  });
});

// ─── Delete my account ──────────────────────────────────────────────────────
describe('DELETE /auth/account', () => {
  const del = (agent, body) =>
    agent.delete('/api/v1/auth/account').set('Origin', ORIGIN).send(body);

  it('wipes personal data, keeps an anonymous record, signs out everywhere', async () => {
    const user = await makeUser();
    const agent = await loginAgent(user);
    const res = await del(agent, { password: PASSWORD, confirm: 'DELETE' });
    expect(res.status).toBe(204);

    const after = await User.findOne({ _id: user._id, orgId: college._id });
    expect(after).toMatchObject({ name: 'Deleted user', status: 'deleted' });
    expect(after.email).not.toBe(user.email);
    expect(after.email).toMatch(/@deleted\.invalid$/);
    expect(after.consentAt).toBeUndefined();

    expect((await post(agent, '/api/v1/auth/refresh')).status).toBe(401);
    const login = await post(app, '/api/v1/auth/login', {
      orgSlug: 'amrita',
      email: user.email,
      password: PASSWORD,
    });
    expect(login.status).toBe(401);
    expect(mailer.outbox.at(-1)).toMatchObject({ to: user.email });
  });

  it('needs the password and the word DELETE', async () => {
    const user = await makeUser();
    const agent = await loginAgent(user);
    expect((await del(agent, { password: 'wrong-password', confirm: 'DELETE' })).status).toBe(401);
    expect((await del(agent, { password: PASSWORD })).status).toBe(400);
    expect((await User.findOne({ _id: user._id, orgId: college._id })).status).toBe('active');
  });

  it('the LAST org admin cannot delete themselves (the org would be locked out)', async () => {
    const org = await Org.create({
      name: 'Solo Org',
      slug: 'solo-org',
      type: 'college',
      status: 'active',
      allowedEmailDomains: ['solo.edu'],
    });
    const admin = await User.create({
      orgId: org._id,
      name: 'Only Admin',
      email: 'admin@solo.edu',
      role: 'org_admin',
      passwordHash: await hashPassword(PASSWORD, 4),
      joinedVia: 'seed',
    });
    const agent = request.agent(app);
    await post(agent, '/api/v1/auth/login', {
      orgSlug: 'solo-org',
      email: admin.email,
      password: PASSWORD,
    });
    const res = await del(agent, { password: PASSWORD, confirm: 'DELETE' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LAST_ADMIN');
  });

  it('requires login and a same-site Origin', async () => {
    expect(
      (await request(app).delete('/api/v1/auth/account').set('Origin', ORIGIN).send({})).status,
    ).toBe(401);
    expect((await request(app).delete('/api/v1/auth/account').send({})).status).toBe(403);
  });
});

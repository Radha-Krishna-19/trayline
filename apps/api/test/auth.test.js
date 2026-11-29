import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import express from 'express';
import cookieParser from 'cookie-parser';
import { SignJWT } from 'jose';
import { Org, User, RefreshToken } from '../src/models/index.js';
import { authenticate } from '../src/middleware/authenticate.js';
import { requireRole } from '../src/middleware/requireRole.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { hashPassword } from '../src/lib/password.js';
import { hashToken } from '../src/lib/tokens.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();
const { app, env } = buildTestApp();

const PASSWORD = 'correct-horse-battery';
let college; // domain sign-up only
let restaurant; // open sign-up

/** POST with the Origin header a real browser would send from our web app. */
const post = (agentOrApp, url, body) =>
  // An Express app has .listen(); a supertest agent (which keeps cookies) doesn't.
  (typeof agentOrApp.listen === 'function' ? request(agentOrApp) : agentOrApp)
    .post(url)
    .set('Origin', ORIGIN)
    .send(body);

async function makeUser(org, overrides = {}) {
  return User.create({
    orgId: org._id,
    name: 'Test User',
    email: `user${Math.random().toString(36).slice(2, 8)}@cb.students.amrita.edu`,
    passwordHash: await hashPassword(PASSWORD, 4),
    joinedVia: 'seed',
    emailVerified: true,
    ...overrides,
  });
}

/** Log in with a cookie-keeping agent (like a browser). */
async function loginAgent(org, user) {
  const agent = request.agent(app);
  const res = await post(agent, '/api/v1/auth/login', {
    orgSlug: org.slug,
    email: user.email,
    password: PASSWORD,
  });
  expect(res.status).toBe(200);
  return { agent, res };
}

const cookieValue = (res, name) =>
  res.headers['set-cookie']
    ?.find((c) => c.startsWith(`${name}=`))
    ?.split(';')[0]
    .slice(name.length + 1);

beforeAll(async () => {
  await Promise.all([User.init(), Org.init(), RefreshToken.init()]);
  [college, restaurant] = await Org.create([
    {
      name: 'Amrita',
      slug: 'amrita',
      type: 'college',
      status: 'active',
      allowedEmailDomains: ['cb.students.amrita.edu'],
    },
    { name: 'Spice Hub', slug: 'spice-hub', type: 'restaurant', status: 'active' },
    { name: 'New Org', slug: 'new-org', type: 'office' }, // status defaults to pending
  ]);
});

// ─── Register ───────────────────────────────────────────────────────────────
describe('POST /auth/register', () => {
  const body = (over = {}) => ({
    orgSlug: 'amrita',
    name: 'Ravi Kumar',
    email: 'newstudent@cb.students.amrita.edu',
    password: PASSWORD,
    acceptPrivacy: true,
    ...over,
  });

  it('college email → 202, stored as a customer who joined by domain, password hashed', async () => {
    const res = await post(app, '/api/v1/auth/register', body());
    expect(res.status).toBe(202);
    const user = await User.findOne({
      orgId: college._id,
      email: 'newstudent@cb.students.amrita.edu',
    }).select('+passwordHash');
    expect(user).toMatchObject({ role: 'customer', joinedVia: 'domain', emailVerified: false });
    expect(user.consentAt).toBeInstanceOf(Date);
    expect(user.passwordHash).toMatch(/^\$2[aby]\$/); // a bcrypt hash, never the password
  });

  it('restaurant with open sign-up → anyone (gmail) can join, recorded as a visitor', async () => {
    const res = await post(
      app,
      '/api/v1/auth/register',
      body({ orgSlug: 'spice-hub', email: 'someone@gmail.com' }),
    );
    expect(res.status).toBe(202);
    const user = await User.findOne({ orgId: restaurant._id, email: 'someone@gmail.com' });
    expect(user.joinedVia).toBe('open');
  });

  it('college with a gmail address → 403 SIGNUP_NOT_ALLOWED', async () => {
    const res = await post(app, '/api/v1/auth/register', body({ email: 'outsider@gmail.com' }));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SIGNUP_NOT_ALLOWED');
  });

  it('org still pending approval → 404', async () => {
    const res = await post(app, '/api/v1/auth/register', body({ orgSlug: 'new-org' }));
    expect(res.status).toBe(404);
  });

  it('rejects a common password and one containing the email name', async () => {
    const common = await post(app, '/api/v1/auth/register', body({ password: 'password123' }));
    expect(common.body.error.code).toBe('WEAK_PASSWORD');
    const personal = await post(
      app,
      '/api/v1/auth/register',
      body({ email: 'meenakshi@cb.students.amrita.edu', password: 'meenakshi-2026!' }),
    );
    expect(personal.body.error.code).toBe('WEAK_PASSWORD');
  });

  it('requires ticking the privacy notice (DPDP consent)', async () => {
    const res = await post(app, '/api/v1/auth/register', body({ acceptPrivacy: false }));
    expect(res.status).toBe(400);
  });

  it('mass assignment: cannot sign up as org_admin', async () => {
    const res = await post(app, '/api/v1/auth/register', body({ role: 'org_admin' }));
    expect(res.status).toBe(400);
  });

  it('no enumeration: an existing email gets the SAME answer, and no second account', async () => {
    const first = await post(
      app,
      '/api/v1/auth/register',
      body({ email: 'dup@cb.students.amrita.edu' }),
    );
    const second = await post(
      app,
      '/api/v1/auth/register',
      body({ email: 'dup@cb.students.amrita.edu' }),
    );
    expect(second.status).toBe(first.status);
    expect(second.body).toEqual(first.body);
    expect(
      await User.countDocuments({ orgId: college._id, email: 'dup@cb.students.amrita.edu' }),
    ).toBe(1);
  });
});

// ─── Login ──────────────────────────────────────────────────────────────────
describe('POST /auth/login', () => {
  it('sets httpOnly, SameSite=Strict cookies and returns the safe user view', async () => {
    const user = await makeUser(college);
    const { res } = await loginAgent(college, user);
    expect(res.body.user).toMatchObject({ email: user.email, role: 'customer' });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$2[aby]\$/);

    const cookies = res.headers['set-cookie'].join('\n');
    expect(cookies).toMatch(/tl_access=[^;]+;.*Path=\/api;.*HttpOnly;.*SameSite=Strict/);
    expect(cookies).toMatch(/tl_refresh=[^;]+;.*Path=\/api\/v1\/auth;.*HttpOnly/);
  });

  it('wrong password and unknown email give the IDENTICAL error (no enumeration)', async () => {
    const user = await makeUser(college);
    const wrong = await post(app, '/api/v1/auth/login', {
      orgSlug: 'amrita',
      email: user.email,
      password: 'not-the-password',
    });
    const unknown = await post(app, '/api/v1/auth/login', {
      orgSlug: 'amrita',
      email: 'nobody@cb.students.amrita.edu',
      password: 'not-the-password',
    });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    const strip = ({ requestId: _r, ...rest }) => rest;
    expect(strip(wrong.body.error)).toEqual(strip(unknown.body.error));
    expect(wrong.body.error.message).toBe('Invalid email or password');
  });

  it('a disabled user cannot log in (same generic error)', async () => {
    const user = await makeUser(college, { status: 'disabled' });
    const res = await post(app, '/api/v1/auth/login', {
      orgSlug: 'amrita',
      email: user.email,
      password: PASSWORD,
    });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it("tenancy: org A's user cannot log in through org B", async () => {
    const user = await makeUser(college);
    const res = await post(app, '/api/v1/auth/login', {
      orgSlug: 'spice-hub',
      email: user.email,
      password: PASSWORD,
    });
    expect(res.status).toBe(401);
  });
});

// ─── Who am I (authenticate) ────────────────────────────────────────────────
describe('GET /auth/me (authenticate middleware)', () => {
  it('returns the user and their org with a valid cookie', async () => {
    const user = await makeUser(college);
    const { agent } = await loginAgent(college, user);
    const res = await agent.get('/api/v1/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.user.org).toMatchObject({ slug: 'amrita' });
  });

  it('401 UNAUTHENTICATED without a cookie', async () => {
    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('401 TOKEN_INVALID for a tampered token', async () => {
    const user = await makeUser(college);
    const { res } = await loginAgent(college, user);
    const token = cookieValue(res, 'tl_access');
    const tampered = token.slice(0, -3) + (token.endsWith('AAA') ? 'BBB' : 'AAA');
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', `tl_access=${tampered}`);
    expect(me.body.error.code).toBe('TOKEN_INVALID');
  });

  it('401 TOKEN_INVALID for a token signed with another secret, or with alg "none"', async () => {
    const user = await makeUser(college);
    const forged = await new SignJWT({ org: college._id.toString(), sid: 'some-session' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user._id.toString())
      .setIssuer('trayline-api')
      .setAudience('trayline-web')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('attacker-guessed-secret-attacker-guessed'));
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: user._id.toString(), org: college._id.toString() }),
    ).toString('base64url');

    for (const token of [forged, `${header}.${payload}.`]) {
      const me = await request(app).get('/api/v1/auth/me').set('Cookie', `tl_access=${token}`);
      expect(me.status).toBe(401);
      expect(me.body.error.code).toBe('TOKEN_INVALID');
    }
  });

  it('401 TOKEN_EXPIRED for an expired token (the web app then refreshes)', async () => {
    const user = await makeUser(college);
    const expired = await new SignJWT({ org: college._id.toString(), sid: 'some-session' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user._id.toString())
      .setIssuer('trayline-api')
      .setAudience('trayline-web')
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(new TextEncoder().encode(env.JWT_ACCESS_SECRET));
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', `tl_access=${expired}`);
    expect(me.body.error.code).toBe('TOKEN_EXPIRED');
  });

  it('disabling a user locks them out on the VERY NEXT request', async () => {
    const user = await makeUser(college);
    const { agent } = await loginAgent(college, user);
    await User.updateOne({ _id: user._id, orgId: college._id }, { status: 'disabled' });
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('suspending the org locks out its users immediately', async () => {
    const org = await Org.create({
      name: 'Temp',
      slug: 'temp-org',
      type: 'office',
      status: 'active',
    });
    const user = await makeUser(org);
    const { agent } = await loginAgent(org, user);
    await Org.updateOne({ _id: org._id }, { status: 'suspended' });
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('a role change shows up on the next request (role is read from the DB, not the token)', async () => {
    const user = await makeUser(college);
    const { agent } = await loginAgent(college, user);
    await User.updateOne({ _id: user._id, orgId: college._id }, { role: 'org_admin' });
    expect((await agent.get('/api/v1/auth/me')).body.user.role).toBe('org_admin');
  });
});

// ─── Refresh rotation + theft detection ─────────────────────────────────────
describe('POST /auth/refresh', () => {
  it('rotates: returns NEW tokens and kills the old refresh token', async () => {
    const user = await makeUser(college);
    const { agent, res: login } = await loginAgent(college, user);
    const oldRefresh = cookieValue(login, 'tl_refresh');

    const res = await post(agent, '/api/v1/auth/refresh');
    expect(res.status).toBe(200);
    const newRefresh = cookieValue(res, 'tl_refresh');
    expect(newRefresh).toBeTruthy();
    expect(newRefresh).not.toBe(oldRefresh);

    const old = await RefreshToken.findOne({ tokenHash: hashToken(oldRefresh) });
    expect(old.revokedReason).toBe('rotated');
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
  });

  it('two tabs refreshing at once: the late one is refused, but the session survives', async () => {
    const user = await makeUser(college);
    const { agent, res: login } = await loginAgent(college, user);
    const oldRefresh = cookieValue(login, 'tl_refresh');
    await post(agent, '/api/v1/auth/refresh'); // tab 1 rotates

    const tab2 = await post(app, '/api/v1/auth/refresh').set('Cookie', `tl_refresh=${oldRefresh}`);
    expect(tab2.status).toBe(401);
    // Within the grace window this is NOT treated as theft: tab 1's new token still works.
    expect((await post(agent, '/api/v1/auth/refresh')).status).toBe(200);
  });

  it('THEFT: reusing an old refresh token later revokes the whole family', async () => {
    const user = await makeUser(college);
    const { agent, res: login } = await loginAgent(college, user);
    const stolen = cookieValue(login, 'tl_refresh');
    await post(agent, '/api/v1/auth/refresh'); // the real user rotates

    // Pretend the rotation happened a minute ago (outside the grace window).
    await RefreshToken.updateOne(
      { tokenHash: hashToken(stolen) },
      { revokedAt: new Date(Date.now() - 60_000) },
    );
    const attacker = await post(app, '/api/v1/auth/refresh').set('Cookie', `tl_refresh=${stolen}`);
    expect(attacker.status).toBe(401);

    // The real user's newer token is dead too: everyone must log in again.
    expect((await post(agent, '/api/v1/auth/refresh')).status).toBe(401);
    const family = await RefreshToken.find({ userId: user._id });
    expect(family.every((t) => t.revokedAt)).toBe(true);
    expect(family.some((t) => t.revokedReason === 'reuse')).toBe(true);
  });

  it('401 without a refresh cookie, and clears cookies', async () => {
    const res = await post(app, '/api/v1/auth/refresh');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('SESSION_INVALID');
  });

  it('refused if the user was disabled since login', async () => {
    const user = await makeUser(college);
    const { agent } = await loginAgent(college, user);
    await User.updateOne({ _id: user._id, orgId: college._id }, { status: 'disabled' });
    expect((await post(agent, '/api/v1/auth/refresh')).status).toBe(401);
  });
});

// ─── Logout ─────────────────────────────────────────────────────────────────
describe('logout', () => {
  it('POST /auth/logout kills the refresh token and clears cookies', async () => {
    const user = await makeUser(college);
    const { agent } = await loginAgent(college, user);
    const res = await post(agent, '/api/v1/auth/logout');
    expect(res.status).toBe(204);
    expect(res.headers['set-cookie'].join(';')).toMatch(/tl_refresh=;/);
    expect((await post(agent, '/api/v1/auth/refresh')).status).toBe(401);
  });

  it('POST /auth/logout-all ends every device', async () => {
    const user = await makeUser(college);
    const phone = await loginAgent(college, user);
    const laptop = await loginAgent(college, user);
    expect((await post(laptop.agent, '/api/v1/auth/logout-all')).status).toBe(204);
    expect((await post(phone.agent, '/api/v1/auth/refresh')).status).toBe(401);
  });
});

// ─── CSRF (Origin check) ────────────────────────────────────────────────────
describe('CSRF origin check', () => {
  const creds = { orgSlug: 'amrita', email: 'x@cb.students.amrita.edu', password: 'whatever-123' };

  it('403 BAD_ORIGIN when a state-changing request has no Origin', async () => {
    const res = await request(app).post('/api/v1/auth/login').send(creds);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('BAD_ORIGIN');
  });

  it('403 when the request comes from another website', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://evil.example')
      .send(creds);
    expect(res.status).toBe(403);
  });

  it('falls back to the Referer header when Origin is missing', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Referer', `${ORIGIN}/login`)
      .send(creds);
    expect(res.status).toBe(401); // passed the CSRF check, failed the login (no such user)
  });

  it('GET requests are not affected', async () => {
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
  });
});

// ─── Roles ──────────────────────────────────────────────────────────────────
describe('requireRole()', () => {
  const adminApp = express();
  adminApp.use(cookieParser());
  adminApp.get('/admin-only', authenticate(env), requireRole('org_admin'), (_req, res) =>
    res.json({ ok: true }),
  );
  adminApp.use(errorHandler(env));

  it('403 FORBIDDEN for a customer, 200 for an org admin', async () => {
    const customer = await makeUser(college);
    const admin = await makeUser(college, { role: 'org_admin' });
    const tokenOf = async (u) => cookieValue((await loginAgent(college, u)).res, 'tl_access');

    const denied = await request(adminApp)
      .get('/admin-only')
      .set('Cookie', `tl_access=${await tokenOf(customer)}`);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('FORBIDDEN');

    const allowed = await request(adminApp)
      .get('/admin-only')
      .set('Cookie', `tl_access=${await tokenOf(admin)}`);
    expect(allowed.status).toBe(200);
  });

  it('refuses to be configured without roles', () => {
    expect(() => requireRole()).toThrow();
  });
});

// ─── Rate limit ─────────────────────────────────────────────────────────────
describe('login rate limit', () => {
  it('429 after too many attempts from one IP', async () => {
    const { app: strict } = buildTestApp({ authLimits: { auth: 2, refresh: 2 } });
    const attempt = () =>
      post(strict, '/api/v1/auth/login', {
        orgSlug: 'amrita',
        email: 'x@cb.students.amrita.edu',
        password: 'guess-guess-1',
      });
    await attempt();
    await attempt();
    const third = await attempt();
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('RATE_LIMITED');
  });
});

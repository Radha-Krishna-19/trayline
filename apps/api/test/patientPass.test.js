import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { Org, User, PatientPass, RefreshToken } from '../src/models/index.js';
import { hashPassword } from '../src/lib/password.js';
import { hashToken } from '../src/lib/tokens.js';
import { buildTestApp, ORIGIN } from './helpers.js';
import { useTestDb } from './setup/db.js';

useTestDb();
const { app } = buildTestApp();
const PASSWORD = 'correct-horse-battery';

const send = (target, method, url, body) =>
  (typeof target.listen === 'function' ? request(target) : target)
    [method](url)
    .set('Origin', ORIGIN)
    .send(body);

let hospital, otherHospital, college;
let desk, otherDesk, collegeAdmin, nurse;

const inDays = (d) => new Date(Date.now() + d * 24 * 3600 * 1000).toISOString();
const tokenOf = (link) => link.split('/').pop();
let uhidSeq = 0;
const newPatient = (over = {}) => ({
  uhid: `UH-${Date.now()}-${(uhidSeq += 1)}`,
  name: 'Lakshmi Devi',
  ward: 'Ward 3',
  bed: '12B',
  dietCode: 'diabetic',
  dischargeAt: inDays(5),
  ...over,
});

async function staff(org, email, role) {
  return User.create({
    orgId: org._id,
    name: role,
    email,
    role,
    passwordHash: await hashPassword(PASSWORD, 4),
    joinedVia: 'seed',
    emailVerified: true,
  });
}

async function loginAs(u, org) {
  const agent = request.agent(app);
  const res = await send(agent, 'post', '/api/v1/auth/login', {
    orgSlug: org.slug,
    email: u.email,
    password: PASSWORD,
  });
  expect(res.status).toBe(200);
  return agent;
}

/** A device scanning the QR: a fresh cookie jar. */
async function scan(token) {
  const device = request.agent(app);
  const res = await send(device, 'post', '/api/v1/auth/patient-pass', { token });
  return { device, res };
}

async function admit(over) {
  const deskAgent = await loginAs(desk, hospital);
  const res = await send(deskAgent, 'post', '/api/v1/patient-passes', newPatient(over));
  expect(res.status).toBe(201);
  return { deskAgent, pass: res.body.pass, token: tokenOf(res.body.link) };
}

beforeAll(async () => {
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
  [hospital, otherHospital, college] = await Org.create([
    { name: 'City Hospital', slug: 'city-hospital', type: 'hospital', status: 'active' },
    { name: 'Lake Hospital', slug: 'lake-hospital', type: 'hospital', status: 'active' },
    { name: 'Amrita', slug: 'amrita', type: 'college', status: 'active' },
  ]);
  desk = await staff(hospital, 'desk@city.org', 'front_desk');
  otherDesk = await staff(otherHospital, 'desk@lake.org', 'front_desk');
  collegeAdmin = await staff(college, 'admin@amrita.edu', 'org_admin');
  nurse = await staff(hospital, 'nurse@city.org', 'customer');
});

describe('admitting a patient', () => {
  it('front desk creates a pass → QR link; patient logs in by scanning, no email or password', async () => {
    const { pass, token } = await admit();
    expect(pass).toMatchObject({ ward: 'Ward 3', bed: '12B', dietCode: 'diabetic', active: true });

    const { device, res } = await scan(token);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ kind: 'patient', email: null, role: 'customer' });

    const me = await device.get('/api/v1/auth/me');
    expect(me.body.user.patient).toMatchObject({ ward: 'Ward 3', dietCode: 'diabetic' });
  });

  it('stores only the token hash, and never a diagnosis field', async () => {
    const { pass, token } = await admit();
    const stored = await PatientPass.findOne({ _id: pass.id, orgId: hospital._id }).select(
      '+tokenHash',
    );
    expect(stored.tokenHash).toBe(hashToken(token));
    expect(PatientPass.schema.path('diagnosis')).toBeUndefined();
  });

  it('one active pass per UHID per hospital; another hospital may use the same UHID', async () => {
    const { pass } = await admit({ uhid: 'SAME-001' });
    const deskAgent = await loginAs(desk, hospital);
    const dup = await send(
      deskAgent,
      'post',
      '/api/v1/patient-passes',
      newPatient({ uhid: 'SAME-001' }),
    );
    expect(dup.body.error.code).toBe('PASS_EXISTS');

    const lake = await loginAs(otherDesk, otherHospital);
    const elsewhere = await send(
      lake,
      'post',
      '/api/v1/patient-passes',
      newPatient({ uhid: 'SAME-001' }),
    );
    expect(elsewhere.status).toBe(201);
    expect(pass.id).not.toBe(elsewhere.body.pass.id);
  });

  it('refuses a discharge date in the past', async () => {
    const deskAgent = await loginAs(desk, hospital);
    const res = await send(
      deskAgent,
      'post',
      '/api/v1/patient-passes',
      newPatient({ dischargeAt: inDays(-1) }),
    );
    expect(res.status).toBe(400);
  });

  it('only hospitals have patient passes (a college admin gets 403)', async () => {
    const admin = await loginAs(collegeAdmin, college);
    const res = await send(admin, 'post', '/api/v1/patient-passes', newPatient());
    expect(res.body.error.code).toBe('NOT_A_HOSPITAL');
  });

  it('a nurse (customer) cannot manage passes; the front desk cannot manage users or invites', async () => {
    const n = await loginAs(nurse, hospital);
    expect((await n.get('/api/v1/patient-passes')).status).toBe(403);
    const d = await loginAs(desk, hospital);
    expect((await d.get('/api/v1/users')).status).toBe(403);
    expect((await send(d, 'post', '/api/v1/invites', { role: 'customer' })).status).toBe(403);
  });
});

describe('devices and reissue', () => {
  it('works on 2 devices (patient + attendant); a 3rd is refused', async () => {
    const { token } = await admit();
    expect((await scan(token)).res.status).toBe(200);
    expect((await scan(token)).res.status).toBe(200);
    const third = await scan(token);
    expect(third.res.status).toBe(409);
    expect(third.res.body.error.code).toBe('DEVICE_LIMIT');
  });

  it('reissue (lost card): old QR dead, old devices signed out, new QR works', async () => {
    const { deskAgent, pass, token } = await admit();
    const { device } = await scan(token);

    const re = await send(deskAgent, 'post', `/api/v1/patient-passes/${pass.id}/reissue`);
    expect(re.status).toBe(200);
    expect((await device.get('/api/v1/auth/me')).status).toBe(200); // access token lives ≤15 min…
    expect((await send(device, 'post', '/api/v1/auth/refresh')).status).toBe(401); // …but can't renew
    expect((await scan(token)).res.body.error.code).toBe('INVALID_PASS');
    expect((await scan(tokenOf(re.body.link))).res.status).toBe(200);
  });

  it("the patient's refresh token never outlives the discharge time", async () => {
    const dischargeAt = inDays(2); // sooner than the normal 7-day refresh life
    const { token } = await admit({ dischargeAt });
    const { res } = await scan(token);
    const patientId = res.body.user.id;
    const session = await RefreshToken.findOne({ userId: patientId });
    expect(session.expiresAt.getTime()).toBeLessThanOrEqual(new Date(dischargeAt).getTime());
  });
});

describe('discharge', () => {
  it('ending the pass signs the patient out everywhere and frees the UHID', async () => {
    const { deskAgent, pass, token } = await admit({ uhid: 'READMIT-9' });
    const { device } = await scan(token);

    expect((await send(deskAgent, 'post', `/api/v1/patient-passes/${pass.id}/end`)).status).toBe(
      204,
    );
    expect((await device.get('/api/v1/auth/me')).status).toBe(401);
    expect((await scan(token)).res.status).toBe(400);

    // Readmitted later: same UHID, new pass.
    const again = await send(
      deskAgent,
      'post',
      '/api/v1/patient-passes',
      newPatient({ uhid: 'READMIT-9' }),
    );
    expect(again.status).toBe(201);
  });

  it('once the discharge time passes, the patient is locked out on the next request', async () => {
    const { pass, token } = await admit();
    const { device } = await scan(token);
    await PatientPass.updateOne(
      { _id: pass.id, orgId: hospital._id },
      { dischargeAt: new Date(Date.now() - 1000) },
    );
    expect((await device.get('/api/v1/auth/me')).status).toBe(401);
    expect((await send(device, 'post', '/api/v1/auth/refresh')).status).toBe(401);
  });
});

describe('diet changes and lists', () => {
  it('desk changes the diet code (audited); the patient sees it on their next request', async () => {
    const { deskAgent, pass, token } = await admit({ dietCode: 'normal' });
    const { device } = await scan(token);
    const res = await send(deskAgent, 'patch', `/api/v1/patient-passes/${pass.id}`, {
      dietCode: 'nil_by_mouth',
    });
    expect(res.body.pass.dietCode).toBe('nil_by_mouth');
    const stored = await PatientPass.findOne({ _id: pass.id, orgId: hospital._id });
    expect(stored.dietUpdatedBy.equals(desk._id)).toBe(true);
    expect((await device.get('/api/v1/auth/me')).body.user.patient.dietCode).toBe('nil_by_mouth');
  });

  it("IDOR: another hospital's desk cannot see or change this hospital's pass (404)", async () => {
    const { pass } = await admit();
    const lake = await loginAs(otherDesk, otherHospital);
    const res = await send(lake, 'patch', `/api/v1/patient-passes/${pass.id}`, { bed: '1A' });
    expect(res.status).toBe(404);
    const list = await lake.get('/api/v1/patient-passes');
    expect(list.body.passes.map((p) => p.id)).not.toContain(pass.id);
  });

  it('the desk list never contains tokens', async () => {
    await admit();
    const deskAgent = await loginAs(desk, hospital);
    const list = await deskAgent.get('/api/v1/patient-passes');
    expect(list.body.passes.length).toBeGreaterThan(0);
    expect(JSON.stringify(list.body)).not.toMatch(/token/i);
  });
});

import mongoose from 'mongoose';
import { ROLES } from '@trayline/shared';
import { Org, PatientPass, RefreshToken, User } from '../models/index.js';
import { AppError } from '../lib/AppError.js';
import { hashToken, newRefreshToken as newRandomToken } from '../lib/tokens.js';
import { revokeSessions } from './sessions.js';

// ─────────────────────────────────────────────────────────────────────────────
// Patient passes (hospitals only). Managed by front_desk (or org_admin).
//
//   create  → a patient account (no email/password) + a pass with a QR link
//   reissue → new QR, old QR dead, every device signed out (lost/shared card)
//   end     → discharge: pass inactive, account disabled, signed out
//
// A patient can be logged in on at most MAX_DEVICES (e.g. their phone + an
// attendant's), and everything stops working at the discharge time.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_DEVICES = 2;

const notFound = () =>
  new AppError({ status: 404, code: 'PASS_NOT_FOUND', message: 'Patient pass not found' });
const invalidPass = () =>
  new AppError({
    status: 400,
    code: 'INVALID_PASS',
    message: 'This patient pass is not valid. Please ask the ward desk.',
  });

/** What the front desk sees. Never the token or its hash. */
function deskView(pass, user) {
  return {
    id: pass._id.toString(),
    userId: pass.userId.toString(),
    name: user?.name ?? null,
    uhid: pass.uhid,
    ward: pass.ward,
    bed: pass.bed,
    dietCode: pass.dietCode,
    dischargeAt: pass.dischargeAt,
    active: pass.active,
    endedAt: pass.endedAt ?? null,
    createdAt: pass.createdAt,
  };
}

/** Is this patient's pass still valid right now? Used on every request (authenticate). */
export async function hasActivePatientPass(user, now = new Date()) {
  return Boolean(
    await PatientPass.exists({
      orgId: user.orgId,
      userId: user._id,
      active: true,
      dischargeAt: { $gt: now },
    }),
  );
}

/** The patient's own view (for /auth/me): no UHID echo needed, just what the UI shows. */
export async function patientInfo(user) {
  const pass = await PatientPass.findOne({ orgId: user.orgId, userId: user._id, active: true });
  return pass
    ? { ward: pass.ward, bed: pass.bed, dietCode: pass.dietCode, dischargeAt: pass.dischargeAt }
    : null;
}

/**
 * @param {{ env: object, now?: () => Date }} deps
 */
export function createPatientPassService({ env, now = () => new Date() }) {
  const linkFor = (token) => `${env.WEB_URL}/p/${token}`;

  async function assertHospital(orgId) {
    const org = await Org.findById(orgId);
    if (org?.type !== 'hospital') {
      throw new AppError({
        status: 403,
        code: 'NOT_A_HOSPITAL',
        message: 'Patient passes are only for hospitals',
      });
    }
  }

  async function findPass(actor, passId) {
    const pass = await PatientPass.findOne({ _id: passId, orgId: actor.orgId });
    if (!pass) throw notFound();
    return pass;
  }

  return {
    /** Admit: create the patient account + pass together (transaction). */
    async create(actor, input) {
      await assertHospital(actor.orgId);
      const token = newRandomToken();
      let pass;
      let user;
      try {
        await mongoose.connection.transaction(async (session) => {
          [user] = await User.create(
            [
              {
                orgId: actor.orgId,
                kind: 'patient',
                name: input.name,
                role: ROLES.CUSTOMER,
                joinedVia: 'patient_pass',
              },
            ],
            { session },
          );
          [pass] = await PatientPass.create(
            [
              {
                orgId: actor.orgId,
                userId: user._id,
                uhid: input.uhid,
                ward: input.ward,
                bed: input.bed,
                dietCode: input.dietCode,
                dischargeAt: input.dischargeAt,
                tokenHash: hashToken(token),
                createdBy: actor.id,
                dietUpdatedBy: actor.id,
                dietUpdatedAt: now(),
              },
            ],
            { session },
          );
        });
      } catch (err) {
        if (err.code === 11000) {
          throw new AppError({
            status: 409,
            code: 'PASS_EXISTS',
            message: 'This patient already has an active pass. Reissue it instead.',
          });
        }
        throw err;
      }
      // The link (for the QR) is returned ONCE; only its hash is stored.
      return { pass: deskView(pass, user), link: linkFor(token) };
    },

    async list(actor, { active }) {
      await assertHospital(actor.orgId);
      const passes = await PatientPass.find({ orgId: actor.orgId, active })
        .sort({ ward: 1, bed: 1 })
        .limit(500);
      const users = await User.find({
        orgId: actor.orgId,
        _id: { $in: passes.map((p) => p.userId) },
      });
      const byId = new Map(users.map((u) => [u._id.toString(), u]));
      return passes.map((p) => deskView(p, byId.get(p.userId.toString())));
    },

    /** Move bed, change diet (clinical decision), extend the stay. */
    async update(actor, passId, changes) {
      const pass = await findPass(actor, passId);
      if (!pass.active) throw notFound();
      if (changes.dietCode && changes.dietCode !== pass.dietCode) {
        pass.dietUpdatedBy = actor.id;
        pass.dietUpdatedAt = now();
      }
      pass.set(changes);
      await pass.save();
      const user = await User.findOne({ _id: pass.userId, orgId: actor.orgId });
      return deskView(pass, user);
    },

    /** Lost or shared card: new QR, old one dead, all devices signed out. */
    async reissue(actor, passId) {
      const pass = await findPass(actor, passId);
      if (!pass.active) throw notFound();
      const token = newRandomToken();
      pass.tokenHash = hashToken(token);
      await pass.save();
      await revokeSessions(pass.userId, 'disabled', now());
      const user = await User.findOne({ _id: pass.userId, orgId: actor.orgId });
      return { pass: deskView(pass, user), link: linkFor(token) };
    },

    /** Discharge. The UHID is free for a future admission. */
    async end(actor, passId) {
      const pass = await findPass(actor, passId);
      if (!pass.active) return;
      pass.active = false;
      pass.endedAt = now();
      await pass.save();
      await User.updateOne({ _id: pass.userId, orgId: actor.orgId }, { status: 'disabled' });
      await revokeSessions(pass.userId, 'disabled', now());
    },

    /**
     * Scanning the QR. Returns the patient user + when their session must end.
     * The token is looked up across all orgs (the scanner isn't logged in yet).
     */
    async checkLogin({ token }) {
      const at = now();
      const pass = await PatientPass.findOne({
        tokenHash: hashToken(token),
        active: true,
        dischargeAt: { $gt: at },
      }).setOptions({ allTenants: true });
      if (!pass) throw invalidPass();

      const [org, user] = await Promise.all([
        Org.findById(pass.orgId),
        User.findOne({ _id: pass.userId, orgId: pass.orgId, status: 'active' }),
      ]);
      if (!org?.isActive || !user) throw invalidPass();

      // Each device = one live session family. Max 2 (patient + attendant).
      const families = await RefreshToken.distinct('family', {
        userId: user._id,
        revokedAt: null,
        expiresAt: { $gt: at },
      });
      if (families.length >= MAX_DEVICES) {
        throw new AppError({
          status: 409,
          code: 'DEVICE_LIMIT',
          message: `This pass is already in use on ${MAX_DEVICES} devices. Ask the ward desk to reissue it.`,
        });
      }
      return { user, org, sessionEndsAt: pass.dischargeAt };
    },
  };
}

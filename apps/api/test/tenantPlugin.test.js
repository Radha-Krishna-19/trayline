// The tenant guard, tested on a throwaway "Widget" model so these tests don't
// depend on the real models. Two orgs: A (Amrita) and B (City Hospital).
import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { tenantPlugin, TenantScopeError } from '../src/db/tenantPlugin.js';
import { useTestDb } from './setup/db.js';

useTestDb();

const widgetSchema = new mongoose.Schema({ name: String, qty: Number });
widgetSchema.plugin(tenantPlugin);
const Widget = mongoose.model('Widget', widgetSchema);

const orgA = new mongoose.Types.ObjectId();
const orgB = new mongoose.Types.ObjectId();
let aDosa;

beforeAll(async () => {
  await Widget.init(); // build indexes
  [aDosa] = await Widget.create([
    { orgId: orgA, name: 'dosa', qty: 1 },
    { orgId: orgA, name: 'idli', qty: 2 },
    { orgId: orgB, name: 'dosa', qty: 3 },
  ]);
});

describe('forgetting the org label → error (fail-closed)', () => {
  it.each([
    ['find', () => Widget.find({ name: 'dosa' })],
    ['findOne', () => Widget.findOne({ name: 'dosa' })],
    ['findById', () => Widget.findById(aDosa._id)],
    ['countDocuments', () => Widget.countDocuments({})],
    ['estimatedDocumentCount', () => Widget.estimatedDocumentCount()],
    ['distinct', () => Widget.distinct('name')],
    ['updateOne', () => Widget.updateOne({ name: 'dosa' }, { qty: 9 })],
    ['updateMany', () => Widget.updateMany({}, { qty: 9 })],
    ['findOneAndUpdate', () => Widget.findOneAndUpdate({ name: 'dosa' }, { qty: 9 })],
    ['deleteOne', () => Widget.deleteOne({ name: 'dosa' })],
    ['deleteMany', () => Widget.deleteMany({})],
  ])('%s without orgId throws TenantScopeError', async (_name, run) => {
    await expect(run()).rejects.toThrow(TenantScopeError);
  });

  it('rejects orgId operators that would match OTHER orgs', async () => {
    await expect(Widget.find({ orgId: { $ne: orgA } })).rejects.toThrow(TenantScopeError);
    await expect(Widget.find({ orgId: { $exists: true } })).rejects.toThrow(TenantScopeError);
    await expect(Widget.find({ orgId: { $in: [orgA, orgB] } })).rejects.toThrow(TenantScopeError);
    await expect(Widget.find({ orgId: null })).rejects.toThrow(TenantScopeError);
  });

  it('refuses to save a document without an orgId', async () => {
    await expect(Widget.create({ name: 'vada' })).rejects.toThrow(/orgId/);
  });

  it('nothing was changed or deleted by the blocked calls', async () => {
    expect(await Widget.countDocuments({ orgId: orgA })).toBe(2);
    expect(await Widget.countDocuments({ orgId: orgB })).toBe(1);
  });
});

describe('label given → only that org is visible', () => {
  it('find returns only org A documents', async () => {
    const docs = await Widget.find({ orgId: orgA }).lean();
    expect(docs).toHaveLength(2);
    expect(docs.every((d) => d.orgId.equals(orgA))).toBe(true);
  });

  it('accepts orgId as a string too (e.g. from a JWT)', async () => {
    expect(await Widget.countDocuments({ orgId: orgA.toString() })).toBe(2);
  });

  it("IDOR: org B asking for org A's document by _id gets null (→ 404, nothing leaks)", async () => {
    const doc = await Widget.findOne({ _id: aDosa._id, orgId: orgB });
    expect(doc).toBeNull();
  });

  it("IDOR: org B cannot update or delete org A's document", async () => {
    const upd = await Widget.updateOne({ _id: aDosa._id, orgId: orgB }, { qty: 0 });
    const del = await Widget.deleteOne({ _id: aDosa._id, orgId: orgB });
    expect(upd.matchedCount).toBe(0);
    expect(del.deletedCount).toBe(0);
    const still = await Widget.findOne({ _id: aDosa._id, orgId: orgA }).lean();
    expect(still.qty).toBe(1);
  });
});

describe('orgId can never change', () => {
  it.each([
    ['plain update', { orgId: orgB }],
    ['$set', { $set: { orgId: orgB } }],
    ['$unset', { $unset: { orgId: 1 } }],
  ])('blocks %s of orgId', async (_name, update) => {
    await expect(Widget.updateOne({ _id: aDosa._id, orgId: orgA }, update)).rejects.toThrow(
      /must not change orgId/,
    );
  });

  it('blocks an orgId change hidden inside an update PIPELINE', async () => {
    await expect(
      Widget.updateOne({ _id: aDosa._id, orgId: orgA }, [{ $set: { orgId: orgB } }], {
        updatePipeline: true,
      }),
    ).rejects.toThrow(/must not change orgId/);
  });

  it('ignores an orgId change made through doc.save() (immutable field)', async () => {
    const doc = await Widget.findOne({ _id: aDosa._id, orgId: orgA });
    doc.orgId = orgB;
    await doc.save();
    const fresh = await Widget.findOne({ _id: aDosa._id, orgId: orgA }).lean();
    expect(fresh).not.toBeNull();
  });
});

describe('aggregate()', () => {
  it('throws if the pipeline does not start with $match on orgId', async () => {
    await expect(Widget.aggregate([{ $group: { _id: '$name' } }])).rejects.toThrow(
      TenantScopeError,
    );
    await expect(
      Widget.aggregate([{ $sort: { qty: 1 } }, { $match: { orgId: orgA } }]),
    ).rejects.toThrow(TenantScopeError);
  });

  it('runs when the first stage matches one org', async () => {
    const out = await Widget.aggregate([
      { $match: { orgId: orgA } },
      { $group: { _id: null, total: { $sum: '$qty' } } },
    ]);
    expect(out[0].total).toBe(3); // 1 + 2, org B's 3 is NOT included
  });
});

describe('explicit escape hatch for platform-wide work', () => {
  it('allTenants option lets a query see every org', async () => {
    const all = await Widget.find({ name: 'dosa' }).setOptions({ allTenants: true });
    expect(all).toHaveLength(2);
  });

  it('allTenants works for aggregate too', async () => {
    const out = await Widget.aggregate([{ $count: 'n' }]).option({ allTenants: true });
    expect(out[0].n).toBe(3);
  });
});

describe('transactions (needed for race-safe checkout in Phase 6)', () => {
  it('rolls back every write if the transaction fails', async () => {
    await expect(
      mongoose.connection.transaction(async (session) => {
        await Widget.create([{ orgId: orgA, name: 'temp', qty: 1 }], { session });
        throw new Error('simulated failure');
      }),
    ).rejects.toThrow('simulated failure');
    expect(await Widget.countDocuments({ orgId: orgA, name: 'temp' })).toBe(0);
  });
});

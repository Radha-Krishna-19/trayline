import mongoose from 'mongoose';

// ─────────────────────────────────────────────────────────────────────────────
// Tenant plugin: the "fail-closed guard" for multi-tenancy (SPEC §2).
//
// Every org's data lives in the same collections, labelled with `orgId`.
// This plugin makes it IMPOSSIBLE to query a tenant model without saying
// which org you mean:
//
//   Vendor.find({ slug })                → throws TenantScopeError (bug caught in tests)
//   Vendor.find({ orgId, slug })         → runs, sees only that org's vendors
//   Vendor.findById(id)                  → throws (use findOne({ _id: id, orgId }))
//
// A record from another org is simply "not found" → the route returns 404,
// so we never even reveal that it exists.
// ─────────────────────────────────────────────────────────────────────────────

export class TenantScopeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TenantScopeError';
  }
}

// Every Mongoose query operation that reads, changes or deletes documents.
const QUERY_OPS = [
  'countDocuments',
  'deleteMany',
  'deleteOne',
  'distinct',
  'estimatedDocumentCount', // has no filter at all → always blocked
  'find',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'replaceOne',
  'updateMany',
  'updateOne',
];

/**
 * The orgId in a filter must be ONE exact org. Not missing, not null, and not an
 * operator like { $ne: x } or { $exists: true }, which would match OTHER orgs.
 */
function isExactOrgId(value) {
  if (value instanceof mongoose.Types.ObjectId) return true;
  return typeof value === 'string' && mongoose.isValidObjectId(value);
}

/** True if an update tries to change orgId (directly, inside any $operator, or in a pipeline stage). */
function touchesOrgId(update) {
  if (!update || typeof update !== 'object') return false;
  if (Array.isArray(update)) return update.some(touchesOrgId); // update pipeline: check every stage
  if ('orgId' in update) return true;
  return Object.entries(update).some(
    ([key, value]) => key.startsWith('$') && value && typeof value === 'object' && 'orgId' in value,
  );
}

/**
 * Escape hatch for the FEW places that must see every org (platform admin,
 * background jobs). It has to be asked for explicitly, so it's easy to search
 * the codebase for every use:  Model.find(filter).setOptions({ allTenants: true })
 */
const ALL_TENANTS = 'allTenants';

/** @param {mongoose.Schema} schema */
export function tenantPlugin(schema) {
  schema.add({
    orgId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Org',
      required: true,
      immutable: true, // a document can never move to another org
      index: true,
    },
  });

  schema.pre(QUERY_OPS, function guardQuery() {
    if (this.getOptions()[ALL_TENANTS]) return;

    const model = this.model.modelName;
    if (!isExactOrgId(this.getFilter().orgId)) {
      throw new TenantScopeError(`${model}.${this.op}() without an exact orgId filter`);
    }
    if (touchesOrgId(this.getUpdate())) {
      throw new TenantScopeError(`${model}.${this.op}() must not change orgId`);
    }
  });

  // Aggregation pipelines must START with { $match: { orgId: <one org> } },
  // so every later stage only ever sees one org's documents.
  schema.pre('aggregate', function guardAggregate() {
    if (this.options?.[ALL_TENANTS]) return;

    const first = this.pipeline()[0];
    if (!first?.$match || !isExactOrgId(first.$match.orgId)) {
      throw new TenantScopeError(
        `${this._model.modelName}.aggregate() must start with { $match: { orgId } }`,
      );
    }
  });
}

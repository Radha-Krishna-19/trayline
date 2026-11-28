import { AppError } from '../lib/AppError.js';

const PARTS = ['params', 'query', 'body'];

/**
 * Validate parts of the request against Zod schemas BEFORE the route handler runs.
 * Parsed (clean, typed) data goes on `req.valid`. Handlers read `req.valid.body`,
 * never the raw `req.body`.
 *
 * Use `z.strictObject(...)` in schemas so unknown fields are rejected (SPEC §6).
 *
 * @param {{ params?: import('zod').ZodType, query?: import('zod').ZodType, body?: import('zod').ZodType }} schemas
 */
export function validate(schemas) {
  return (req, _res, next) => {
    const valid = {};
    const details = [];

    for (const part of PARTS) {
      const schema = schemas[part];
      if (!schema) continue;

      const result = schema.safeParse(req[part]);
      if (result.success) {
        valid[part] = result.data;
      } else {
        for (const issue of result.error.issues) {
          details.push({ path: [part, ...issue.path].join('.'), message: issue.message });
        }
      }
    }

    if (details.length > 0) {
      return next(
        new AppError({
          status: 400,
          code: 'VALIDATION_ERROR',
          message: 'Invalid request',
          details,
        }),
      );
    }

    req.valid = valid;
    next();
  };
}

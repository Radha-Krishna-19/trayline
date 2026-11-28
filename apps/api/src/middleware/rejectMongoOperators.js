import { AppError } from '../lib/AppError.js';

// NoSQL injection guard. Input like { "email": { "$ne": null } } could turn a
// lookup into "match ANY email". So no key may start with "$" or contain ".".
// Zod strict schemas also reject unknown keys; this is a second layer of defence.

const MAX_DEPTH = 10;

/** @returns {boolean} true if any key (at any depth) is a Mongo operator or dotted path */
function hasForbiddenKey(value, depth = 0) {
  if (depth > MAX_DEPTH) return true; // absurdly nested input: reject it
  if (Array.isArray(value)) return value.some((item) => hasForbiddenKey(item, depth + 1));
  if (value === null || typeof value !== 'object') return false;

  return Object.entries(value).some(
    ([key, child]) => key.startsWith('$') || key.includes('.') || hasForbiddenKey(child, depth + 1),
  );
}

// Checks body and query. (Route params aren't parsed yet at app level, and their
// keys come from our own route definitions, not from the user.)
export function rejectMongoOperators(req, _res, next) {
  if (hasForbiddenKey(req.body) || hasForbiddenKey(req.query)) {
    return next(
      new AppError({
        status: 400,
        code: 'INVALID_INPUT',
        message: 'Request contains forbidden keys',
      }),
    );
  }
  next();
}

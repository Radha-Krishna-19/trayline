import { randomUUID } from 'node:crypto';

// Accept an incoming ID only if it looks safe (letters, digits, - and _; max 64 chars).
// Otherwise someone could inject junk or huge strings into our logs.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Give every request an ID, so one request's log lines can be found together
 * and a user can quote the ID in a bug report.
 */
export function requestId() {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    req.id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
    res.set('X-Request-Id', req.id);
    next();
  };
}

import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify, errors as joseErrors } from 'jose';

// ─────────────────────────────────────────────────────────────────────────────
// Two kinds of token (the "day pass" and the "renewal slip"):
//
//   ACCESS token  → a signed JWT, lives 15 min, sent on every request.
//                   Stateless: the server checks the signature, no DB lookup
//                   needed to trust WHO it is (we still reload the user, see authenticate.js).
//   REFRESH token → 256 random bits, lives 7 days, only used at /auth/refresh.
//                   Stateful: stored (hashed) in the DB, so it can be revoked.
// ─────────────────────────────────────────────────────────────────────────────

export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;

const ISSUER = 'trayline-api';
const AUDIENCE = 'trayline-web';

const keyCache = new Map();
function keyFor(secret) {
  if (!keyCache.has(secret)) keyCache.set(secret, new TextEncoder().encode(secret));
  return keyCache.get(secret);
}

/**
 * @param {{ userId: string, orgId: string, sessionId: string }} claims who, which org, which login
 * @param {string} secret JWT_ACCESS_SECRET
 */
export function signAccessToken({ userId, orgId, sessionId }, secret) {
  // Role is deliberately NOT trusted from the token: authenticate.js reads the
  // current role from the DB, so a demotion takes effect on the next request.
  return new SignJWT({ org: orgId, sid: sessionId })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ACCESS_TTL_SECONDS}s`)
    .sign(keyFor(secret));
}

/**
 * Verify signature, expiry, issuer, audience and algorithm.
 * @returns {Promise<{ userId: string, orgId: string, sessionId: string, expiresAt: Date }>}
 * @throws {TokenError} with code 'TOKEN_EXPIRED' or 'TOKEN_INVALID'
 */
export async function verifyAccessToken(token, secret) {
  try {
    const { payload } = await jwtVerify(token, keyFor(secret), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['HS256'], // never accept "alg: none" or a switched algorithm
    });
    if ([payload.sub, payload.org, payload.sid].some((c) => typeof c !== 'string')) {
      throw new TokenError('TOKEN_INVALID');
    }
    return {
      userId: payload.sub,
      orgId: payload.org,
      sessionId: payload.sid,
      expiresAt: new Date(payload.exp * 1000),
    };
  } catch (err) {
    if (err instanceof TokenError) throw err;
    throw new TokenError(err instanceof joseErrors.JWTExpired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID');
  }
}

export class TokenError extends Error {
  constructor(code) {
    super(code);
    this.name = 'TokenError';
    this.code = code;
  }
}

/** A new refresh token: 32 random bytes (256 bits), URL-safe. */
export function newRefreshToken() {
  return randomBytes(32).toString('base64url');
}

/**
 * SHA-256, not bcrypt: the token is already 256 random bits, so it can't be
 * guessed or dictionary-attacked; a fast hash is enough, and lets us look it up.
 */
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

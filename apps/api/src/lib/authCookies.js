import { ACCESS_TTL_SECONDS, REFRESH_TTL_SECONDS } from './tokens.js';

export const ACCESS_COOKIE = 'tl_access';
export const REFRESH_COOKIE = 'tl_refresh';
const REFRESH_PATH = '/api/v1/auth'; // the refresh token is only ever sent to auth routes

/**
 * httpOnly  → page JavaScript can't read the cookie (an injected script can't steal it)
 * secure    → only sent over HTTPS (off in local dev, which is plain http)
 * sameSite  → strict: never sent on requests started by another website (CSRF layer 1)
 */
function baseOptions(env) {
  return { httpOnly: true, secure: env.NODE_ENV === 'production', sameSite: 'strict' };
}

export function setAuthCookies(res, { accessToken, refreshToken }, env) {
  res.cookie(ACCESS_COOKIE, accessToken, {
    ...baseOptions(env),
    path: '/api',
    maxAge: ACCESS_TTL_SECONDS * 1000,
  });
  res.cookie(REFRESH_COOKIE, refreshToken, {
    ...baseOptions(env),
    path: REFRESH_PATH,
    maxAge: REFRESH_TTL_SECONDS * 1000,
  });
}

export function clearAuthCookies(res, env) {
  res.clearCookie(ACCESS_COOKIE, { ...baseOptions(env), path: '/api' });
  res.clearCookie(REFRESH_COOKIE, { ...baseOptions(env), path: REFRESH_PATH });
}

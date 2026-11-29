import { AppError } from '../lib/AppError.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** "https://a.com/page?x=1" → "https://a.com" (or null if it isn't a URL). */
function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * CSRF defence, layer 2 (layer 1 is SameSite=Strict cookies).
 *
 * CSRF = an evil website makes YOUR browser send a request to Trayline, and the
 * browser helpfully attaches your login cookies. Browsers always say where a
 * request came from in the Origin header, and a page can't fake it. So every
 * request that CHANGES something must come from one of our own origins.
 *
 * @param {{ CORS_ORIGINS: string[] }} env
 */
export function originCheck(env) {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();

    const origin = req.get('origin') ?? originOf(req.get('referer') ?? '');
    if (!origin || !env.CORS_ORIGINS.includes(origin)) {
      return next(
        new AppError({ status: 403, code: 'BAD_ORIGIN', message: 'Request origin not allowed' }),
      );
    }
    next();
  };
}

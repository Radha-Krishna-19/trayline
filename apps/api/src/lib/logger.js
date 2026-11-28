import pino from 'pino';

// Anything matching these paths is replaced with [REDACTED] before it is logged.
// Passwords, tokens, cookies and OTPs must never appear in logs (SPEC §6).
const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.refreshToken',
  '*.otp',
];

/**
 * Create the app-wide structured (JSON) logger.
 * @param {{ LOG_LEVEL: string, NODE_ENV: string }} env
 */
export function createLogger(env) {
  return pino({
    level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    // Human-readable colours in development only; production stays raw JSON for log tools.
    ...(env.NODE_ENV === 'development' && {
      transport: { target: 'pino-pretty', options: { colorize: true } },
    }),
  });
}

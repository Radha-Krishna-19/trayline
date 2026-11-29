import { z } from 'zod';

// Every environment variable the API reads is declared and validated here.
// If something is missing or wrong, the app refuses to start ("fail fast"),
// instead of crashing later in the middle of a request.

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  // Comma-separated list of browser origins allowed to call the API (CORS allowlist).
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url()).min(1)),
  // Number of reverse proxies in front of the app (Render = 1). Needed so
  // rate limiting sees the real client IP, not the proxy's IP.
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  // MongoDB connection string. Required everywhere except tests (they use an in-memory DB).
  MONGODB_URI: z
    .string()
    .regex(/^mongodb(\+srv)?:\/\//, 'must start with mongodb:// or mongodb+srv://')
    .optional(),
  // Signs the 15-minute access tokens. Long and random; never the same in two environments.
  JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
  // bcrypt work factor: each +1 doubles the time to hash (and to brute-force).
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
  // Where the web app lives: links in emails point here (verify email, reset password).
  WEB_URL: z.url().default('http://localhost:5173'),
  // Email sending (production only): Resend API key and the "From" address.
  RESEND_API_KEY: z.string().min(10).optional(),
  MAIL_FROM: z.string().min(3).default('Trayline <no-reply@localhost>'),
  // The fake "test payment" button (marks orders paid with no real money).
  // Defaults to ON outside production and OFF in production (see loadEnv).
  ALLOW_TEST_PAYMENTS: z.enum(['true', 'false']).optional(),
});

// Used ONLY when NODE_ENV=test, so tests run without real secrets.
const TEST_JWT_SECRET = 'test-only-secret-test-only-secret-0123456789';

/**
 * Validate and freeze the environment.
 * @param {Record<string, string | undefined>} source usually `process.env`
 * @returns {Readonly<z.infer<typeof EnvSchema>>}
 */
export function loadEnv(source = process.env) {
  // In production, never fall back to the localhost default origin.
  if (source.NODE_ENV === 'production' && !source.CORS_ORIGINS) {
    throw new Error('Invalid environment variables:\n✖ CORS_ORIGINS is required in production');
  }

  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  const env = result.data;
  const isTest = env.NODE_ENV === 'test';
  const missing = ['MONGODB_URI', 'JWT_ACCESS_SECRET'].filter((key) => !isTest && !env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Invalid environment variables:\n${missing.map((k) => `✖ ${k} is required`).join('\n')}`,
    );
  }
  if (env.NODE_ENV === 'production' && (!env.RESEND_API_KEY || !source.MAIL_FROM)) {
    throw new Error(
      'Invalid environment variables:\n✖ RESEND_API_KEY and MAIL_FROM are required in production',
    );
  }
  if (env.NODE_ENV === 'production') {
    const problems = [];
    // Behind Render's proxy every request comes from the proxy's IP unless we trust it:
    // rate limits would then lump ALL users together.
    if (env.TRUST_PROXY < 1) problems.push('TRUST_PROXY must be at least 1 behind a proxy');
    if (!env.WEB_URL.startsWith('https://')) problems.push('WEB_URL must use https');
    if (env.CORS_ORIGINS.some((o) => !o.startsWith('https://'))) {
      problems.push('CORS_ORIGINS must all use https');
    }
    if (problems.length > 0) {
      const list = problems.map((p) => `✖ ${p}`).join('\n');
      throw new Error(`Invalid environment variables:\n${list}`);
    }
  }
  if (env.NODE_ENV === 'production' && env.BCRYPT_ROUNDS < 12) {
    throw new Error(
      'Invalid environment variables:\n✖ BCRYPT_ROUNDS must be at least 12 in production',
    );
  }
  return Object.freeze({
    ...env,
    ALLOW_TEST_PAYMENTS: env.ALLOW_TEST_PAYMENTS
      ? env.ALLOW_TEST_PAYMENTS === 'true'
      : env.NODE_ENV !== 'production',
    JWT_ACCESS_SECRET: env.JWT_ACCESS_SECRET ?? (isTest ? TEST_JWT_SECRET : undefined),
  });
}

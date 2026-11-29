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
});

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
  if (result.data.NODE_ENV !== 'test' && !result.data.MONGODB_URI) {
    throw new Error('Invalid environment variables:\n✖ MONGODB_URI is required');
  }
  return Object.freeze(result.data);
}

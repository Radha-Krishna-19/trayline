import { describe, it, expect } from 'vitest';
import { loadEnv } from '../src/config/env.js';

// A fake but well-formed URI, so tests never need a real database password.
const URI = 'mongodb://localhost:27017/trayline';
const SECRET = 'x'.repeat(32);
// Everything production needs (all fake values).
const PROD_BASE = {
  NODE_ENV: 'production',
  MONGODB_URI: URI,
  JWT_ACCESS_SECRET: SECRET,
  CORS_ORIGINS: 'https://trayline.app',
  RESEND_API_KEY: 're_fake_key_for_tests',
  MAIL_FROM: 'Trayline <no-reply@trayline.app>',
  TRUST_PROXY: '1',
  WEB_URL: 'https://trayline.app',
};

describe('loadEnv', () => {
  it('applies safe defaults for local development', () => {
    const env = loadEnv({ MONGODB_URI: URI, JWT_ACCESS_SECRET: SECRET });
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 4000,
      LOG_LEVEL: 'info',
      CORS_ORIGINS: ['http://localhost:5173'],
      TRUST_PROXY: 0,
      MONGODB_URI: URI,
    });
  });

  it('turns strings into the right types', () => {
    const env = loadEnv({
      MONGODB_URI: URI,
      JWT_ACCESS_SECRET: SECRET,
      PORT: '8080',
      CORS_ORIGINS: 'https://a.com, https://b.com',
      TRUST_PROXY: '1',
    });
    expect(env.PORT).toBe(8080);
    expect(env.CORS_ORIGINS).toEqual(['https://a.com', 'https://b.com']);
    expect(env.TRUST_PROXY).toBe(1);
  });

  it('refuses to start with an invalid PORT', () => {
    expect(() => loadEnv({ MONGODB_URI: URI, JWT_ACCESS_SECRET: SECRET, PORT: 'abc' })).toThrow(
      /PORT/,
    );
    expect(() => loadEnv({ MONGODB_URI: URI, JWT_ACCESS_SECRET: SECRET, PORT: '70000' })).toThrow(
      /PORT/,
    );
  });

  it('refuses a CORS origin that is not a URL', () => {
    expect(() =>
      loadEnv({ MONGODB_URI: URI, JWT_ACCESS_SECRET: SECRET, CORS_ORIGINS: 'not-a-url' }),
    ).toThrow(/CORS_ORIGINS/);
  });

  it('requires CORS_ORIGINS explicitly in production', () => {
    expect(() =>
      loadEnv({ NODE_ENV: 'production', MONGODB_URI: URI, JWT_ACCESS_SECRET: SECRET }),
    ).toThrow(/CORS_ORIGINS is required/);
    expect(() => loadEnv(PROD_BASE)).not.toThrow();
  });

  it('requires MONGODB_URI outside tests, and checks its format', () => {
    expect(() => loadEnv({})).toThrow(/MONGODB_URI is required/);
    expect(() => loadEnv({ MONGODB_URI: 'postgres://x' })).toThrow(/MONGODB_URI/);
    expect(() => loadEnv({ NODE_ENV: 'test' })).not.toThrow();
  });

  it('requires JWT_ACCESS_SECRET outside tests, at least 32 characters', () => {
    expect(() => loadEnv({ MONGODB_URI: URI })).toThrow(/JWT_ACCESS_SECRET is required/);
    expect(() => loadEnv({ MONGODB_URI: URI, JWT_ACCESS_SECRET: 'short' })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
    expect(loadEnv({ NODE_ENV: 'test' }).JWT_ACCESS_SECRET).toMatch(/^test-only/);
  });

  it('refuses a weak bcrypt cost in production', () => {
    expect(() => loadEnv({ ...PROD_BASE, BCRYPT_ROUNDS: '8' })).toThrow(/BCRYPT_ROUNDS/);
  });

  it('requires an email provider in production, but not in development', () => {
    const { RESEND_API_KEY: _k, ...noKey } = PROD_BASE;
    expect(() => loadEnv(noKey)).toThrow(/RESEND_API_KEY/);
    expect(loadEnv({ MONGODB_URI: URI, JWT_ACCESS_SECRET: SECRET }).WEB_URL).toBe(
      'http://localhost:5173',
    );
  });

  it('M2: production refuses unsafe settings (no proxy trust, http links)', () => {
    expect(() => loadEnv({ ...PROD_BASE, TRUST_PROXY: '0' })).toThrow(/TRUST_PROXY/);
    expect(() => loadEnv({ ...PROD_BASE, WEB_URL: 'http://trayline.app' })).toThrow(/https/);
    expect(() => loadEnv({ ...PROD_BASE, CORS_ORIGINS: 'http://trayline.app' })).toThrow(/https/);
  });

  it('returns a frozen object so config cannot be changed at runtime', () => {
    expect(Object.isFrozen(loadEnv({ MONGODB_URI: URI, JWT_ACCESS_SECRET: SECRET }))).toBe(true);
  });
});

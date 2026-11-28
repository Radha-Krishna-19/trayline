import { describe, it, expect } from 'vitest';
import { loadEnv } from '../src/config/env.js';

describe('loadEnv', () => {
  it('applies safe defaults for local development', () => {
    const env = loadEnv({});
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 4000,
      LOG_LEVEL: 'info',
      CORS_ORIGINS: ['http://localhost:5173'],
      TRUST_PROXY: 0,
    });
  });

  it('turns strings into the right types', () => {
    const env = loadEnv({
      PORT: '8080',
      CORS_ORIGINS: 'https://a.com, https://b.com',
      TRUST_PROXY: '1',
    });
    expect(env.PORT).toBe(8080);
    expect(env.CORS_ORIGINS).toEqual(['https://a.com', 'https://b.com']);
    expect(env.TRUST_PROXY).toBe(1);
  });

  it('refuses to start with an invalid PORT', () => {
    expect(() => loadEnv({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => loadEnv({ PORT: '70000' })).toThrow(/PORT/);
  });

  it('refuses a CORS origin that is not a URL', () => {
    expect(() => loadEnv({ CORS_ORIGINS: 'not-a-url' })).toThrow(/CORS_ORIGINS/);
  });

  it('requires CORS_ORIGINS explicitly in production', () => {
    expect(() => loadEnv({ NODE_ENV: 'production' })).toThrow(/CORS_ORIGINS is required/);
    expect(() =>
      loadEnv({ NODE_ENV: 'production', CORS_ORIGINS: 'https://trayline.app' }),
    ).not.toThrow();
  });

  it('returns a frozen object so config cannot be changed at runtime', () => {
    expect(Object.isFrozen(loadEnv({}))).toBe(true);
  });
});

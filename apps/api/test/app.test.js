import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { buildTestApp, ORIGIN } from './helpers.js';

const { app } = buildTestApp();

describe('GET /api/v1/health', () => {
  it('returns 200 { status: "ok" } as JSON', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('request IDs', () => {
  it('adds a generated X-Request-Id to every response', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps a safe incoming X-Request-Id', async () => {
    const res = await request(app).get('/api/v1/health').set('X-Request-Id', 'abc-123');
    expect(res.headers['x-request-id']).toBe('abc-123');
  });

  it('replaces an unsafe incoming X-Request-Id', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('X-Request-Id', 'evil<script>'.repeat(10));
    expect(res.headers['x-request-id']).not.toContain('evil');
  });
});

describe('security headers', () => {
  it('sets helmet headers and a strict CSP', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-powered-by']).toBeUndefined(); // don't advertise Express
  });
});

describe('CORS', () => {
  it('allows an origin on the allowlist, with credentials', async () => {
    const res = await request(app).get('/api/v1/health').set('Origin', 'http://localhost:5173');
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it('gives no CORS header to an origin NOT on the allowlist', async () => {
    const res = await request(app).get('/api/v1/health').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('error responses', () => {
  it('returns a JSON 404 for an unknown route', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: 'NOT_FOUND', message: 'Route not found' });
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('returns 400 INVALID_JSON for a malformed body', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json')
      .send('{"broken": ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('returns 413 for a body over 100 kb', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Origin', ORIGIN)
      .send({ big: 'x'.repeat(110 * 1024) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });
});

describe('NoSQL injection guard', () => {
  it('rejects a body containing a $ operator', async () => {
    const res = await request(app)
      .post('/api/v1/health')
      .set('Origin', ORIGIN)
      .send({ email: { $ne: null } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
  });

  it('rejects a dotted key in the query string', async () => {
    const res = await request(app).get('/api/v1/health?profile.role=admin');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
  });

  it('allows normal input', async () => {
    const res = await request(app).get('/api/v1/health?page=2');
    expect(res.status).toBe(200);
  });
});

describe('rate limiting', () => {
  it('returns 429 after the limit is reached', async () => {
    const { app: limited } = buildTestApp({ rateLimitOptions: { limit: 2 } });
    await request(limited).get('/api/v1/health');
    await request(limited).get('/api/v1/health');
    const res = await request(limited).get('/api/v1/health');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });
});

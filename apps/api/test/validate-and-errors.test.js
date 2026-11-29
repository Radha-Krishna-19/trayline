// Tests validate() and errorHandler() on a tiny app with test-only routes,
// so we can check behaviour that no real route exercises yet.
import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { validate } from '../src/middleware/validate.js';
import { errorHandler } from '../src/middleware/errorHandler.js';

function miniApp(nodeEnv) {
  const app = express();
  app.use(express.json());

  app.post(
    '/items/:id',
    validate({
      params: z.strictObject({ id: z.string().regex(/^\d+$/) }),
      body: z.strictObject({ name: z.string().min(1), pricePaise: z.number().int().positive() }),
    }),
    (req, res) => res.json(req.valid),
  );

  app.get('/boom', () => {
    throw new Error('secret DB password is hunter2');
  });

  app.use(errorHandler({ NODE_ENV: nodeEnv }));
  return app;
}

describe('validate()', () => {
  const app = miniApp('test');

  it('passes clean, parsed data to the handler on req.valid', async () => {
    const res = await request(app).post('/items/42').send({ name: 'Dosa', pricePaise: 6000 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ params: { id: '42' }, body: { name: 'Dosa', pricePaise: 6000 } });
  });

  it('returns 400 VALIDATION_ERROR listing every bad field', async () => {
    const res = await request(app).post('/items/abc').send({ name: '', pricePaise: 12.5 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const paths = res.body.error.details.map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['params.id', 'body.name', 'body.pricePaise']));
  });

  it('rejects unknown fields (mass-assignment protection)', async () => {
    const res = await request(app)
      .post('/items/1')
      .send({ name: 'Dosa', pricePaise: 6000, role: 'org_admin' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a missing body', async () => {
    const res = await request(app).post('/items/1');
    expect(res.status).toBe(400);
  });
});

describe('errorHandler() with an unexpected error', () => {
  it('hides the real message and stack in production', async () => {
    const res = await request(miniApp('production')).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong',
    });
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
    expect(res.body.error.stack).toBeUndefined();
  });

  it('includes the stack in development only, to help debugging', async () => {
    const res = await request(miniApp('development')).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.stack).toContain('Error');
  });
});

describe('validate() setup', () => {
  it('fails at startup when a schema is missing (e.g. a wrong import)', () => {
    expect(() => validate({ params: undefined })).toThrow(/needs a Zod schema/);
    expect(() => validate({ headers: z.object({}) })).toThrow(/needs a Zod schema/);
  });
});

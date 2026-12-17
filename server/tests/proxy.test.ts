import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { redis } from '../src/redis/client';

const login = (forwardedFor: string) =>
  request(app)
    .post('/api/auth/login')
    .set('X-Forwarded-For', forwardedFor)
    .send({ email: 'nobody@test.local', password: 'wrong-password' });

describe('instance header', () => {
  it('names the instance on every response', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-instance-id']).toBeTruthy();
  });
});

describe('trust proxy', () => {
  beforeEach(async () => {
    process.env.RATE_LIMIT_DISABLED = 'false';
    app.set('trust proxy', 1); // as in Compose
    await redis.flushdb();
  });

  afterEach(() => {
    app.set('trust proxy', false);
    process.env.RATE_LIMIT_DISABLED = 'true';
  });

  it('limits each client address separately', async () => {
    for (let i = 0; i < 10; i++) {
      expect((await login('10.0.0.1')).status).toBe(401);
    }
    expect((await login('10.0.0.1')).status).toBe(429);
    expect((await login('10.0.0.2')).status).toBe(401); // a different client is unaffected
  });

  it('ignores a spoofed address a client puts at the front of the header', async () => {
    for (let i = 0; i < 10; i++) {
      expect((await login('10.0.0.1')).status).toBe(401);
    }
    // Nginx appends the real address on the right. A client cannot change that.
    expect((await login('5.5.5.5, 10.0.0.1')).status).toBe(429);
  });
});
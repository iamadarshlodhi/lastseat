import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { resetDatabase } from './helpers';

beforeEach(async () => {
  await resetDatabase();
});

afterEach(() => {
  delete process.env.COOKIE_SECURE;
});

const signup = () =>
  request(app)
    .post('/api/auth/signup')
    .send({ email: `h-${Math.random().toString(36).slice(2)}@test.local`, password: 'password123' });

function tokenCookie(res: request.Response): string {
  const cookies = (res.headers['set-cookie'] ?? []) as unknown as string[];
  const found = cookies.find((c) => c.startsWith('token='));
  if (!found) {
    throw new Error('no token cookie in the response');
  }
  return found;
}

describe('security headers', () => {
  it('sets standard protective headers and hides the framework', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('login cookie flags', () => {
  it('is HttpOnly and SameSite=Lax, and not Secure by default', async () => {
    const cookie = tokenCookie(await signup());
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toMatch(/;\s*Secure/i);
  });

  it('is Secure when COOKIE_SECURE=true', async () => {
    process.env.COOKIE_SECURE = 'true';
    expect(tokenCookie(await signup())).toMatch(/;\s*Secure/i);
  });

  it('is cleared with the same flags on logout', async () => {
    process.env.COOKIE_SECURE = 'true';
    const res = await request(app).post('/api/auth/logout');
    const cookie = tokenCookie(res);
    expect(cookie).toMatch(/;\s*Secure/i);
    expect(cookie).toMatch(/HttpOnly/i);
  });
});
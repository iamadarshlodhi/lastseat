import { describe, it, expect } from 'vitest';
import { configProblems } from '../src/config';

const complete = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'a-development-secret',
};

const production = {
  ...complete,
  NODE_ENV: 'production',
  JWT_SECRET: 'x'.repeat(40),
  COOKIE_SECURE: 'true',
};

describe('configProblems', () => {
  it('accepts a complete development configuration', () => {
    expect(configProblems(complete, { needsJwt: true })).toEqual([]);
  });

  it.each(['DATABASE_URL', 'REDIS_URL', 'JWT_SECRET'])('reports a missing %s', (name) => {
    const problems = configProblems({ ...complete, [name]: undefined }, { needsJwt: true });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(name);
  });

  it('the worker does not need JWT_SECRET', () => {
    expect(configProblems({ ...complete, JWT_SECRET: undefined }, { needsJwt: false })).toEqual([]);
  });

  it('production rejects a short secret', () => {
    const problems = configProblems({ ...production, JWT_SECRET: 'short' }, { needsJwt: true });
    expect(problems.some((p) => /at least 32/.test(p))).toBe(true);
  });

  it.each([
    'dev-only-secret-change-me',
    'test-secret-not-for-production',
    'change-me-to-a-long-random-string',
  ])('production rejects the development secret %s', (secret) => {
    const problems = configProblems({ ...production, JWT_SECRET: secret }, { needsJwt: true });
    expect(problems.some((p) => /development default/.test(p))).toBe(true);
  });

  it('production requires COOKIE_SECURE=true', () => {
    const problems = configProblems({ ...production, COOKIE_SECURE: undefined }, { needsJwt: true });
    expect(problems.some((p) => /COOKIE_SECURE/.test(p))).toBe(true);
  });

  it('a proper production configuration passes', () => {
    expect(configProblems(production, { needsJwt: true })).toEqual([]);
  });
});
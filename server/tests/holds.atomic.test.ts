import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { redis } from '../src/redis/client';
import { resetDatabase, createUserCookies } from './helpers';

let eventId: number;

beforeEach(async () => {
  ({ eventId } = await resetDatabase());
});

const hold = (cookie: string, seatIds: number[]) =>
  request(app)
    .post(`/api/events/${eventId}/holds`)
    .set('Cookie', cookie)
    .send({ seatIds });

describe('holds are atomic', () => {
  it('two users asking for the same pair in opposite order: exactly one gets both', async () => {
    const ROUNDS = 20;
    const cookies = await createUserCookies(ROUNDS * 2);

    for (let r = 0; r < ROUNDS; r++) {
      const a = 2 * r + 1;
      const b = 2 * r + 2;
      const [x, y] = await Promise.all([
        hold(cookies[2 * r], [a, b]),
        hold(cookies[2 * r + 1], [b, a]),
      ]);
      expect([x.status, y.status].sort()).toEqual([201, 409]);
    }

    // No half-taken pairs: both seats of every pair belong to the same user.
    for (let r = 0; r < ROUNDS; r++) {
      const [ownerA, ownerB] = await redis.mget(
        `hold:${eventId}:${2 * r + 1}`,
        `hold:${eventId}:${2 * r + 2}`,
      );
      expect(ownerA).not.toBeNull();
      expect(ownerA).toBe(ownerB);
    }
  });

  it('the cap is exact: 20 simultaneous requests from one user hold exactly 8 seats', async () => {
    const [cookie] = await createUserCookies(1);

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => hold(cookie, [i + 1])),
    );

    expect(responses.filter((r) => r.status === 201)).toHaveLength(8);
    expect(responses.filter((r) => r.status === 409)).toHaveLength(12);
    expect(await redis.keys(`hold:${eventId}:*`)).toHaveLength(8);
  });
});
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { redis } from '../src/redis/client';
import { holdKey } from '../src/redis/holds';
import { resetDatabase, createUserCookies } from './helpers';

let eventId: number;
let a: string;
let b: string;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const hold = (cookie: string, seatIds: number[]) =>
  request(app)
    .post(`/api/events/${eventId}/holds`)
    .set('Cookie', cookie)
    .send({ seatIds });

const release = (cookie: string, seatId: number) =>
  request(app).delete(`/api/events/${eventId}/holds/${seatId}`).set('Cookie', cookie);

const book = (cookie: string, seatId: number) =>
  request(app).post('/api/bookings').set('Cookie', cookie).send({ eventId, seatId });

const mine = (cookie: string) =>
  request(app).get('/api/holds/me').set('Cookie', cookie);

beforeEach(async () => {
  ({ eventId } = await resetDatabase()); // also clears Redis db 1
  [a, b] = await createUserCookies(2);
});

describe('GET /api/holds/me', () => {
  it('requires a login', async () => {
    expect((await request(app).get('/api/holds/me')).status).toBe(401);
  });

  it('is empty when I hold nothing', async () => {
    const res = await mine(a);
    expect(res.status).toBe(200);
    expect(res.body.holds).toEqual([]);
  });

  it('lists my holds with expiry times in the future', async () => {
    await hold(a, [2, 1]);

    const res = await mine(a);
    expect(res.status).toBe(200);
    expect(res.body.holds).toHaveLength(2);
    expect(res.body.holds.map((h: { seatId: number }) => h.seatId).sort()).toEqual([1, 2]);
    for (const h of res.body.holds) {
      expect(h.eventId).toBe(eventId);
      expect(Date.parse(h.expiresAt)).toBeGreaterThan(Date.now());
    }
  });

  it('never shows other users holds', async () => {
    await hold(a, [1]);
    await hold(b, [2]);

    expect((await mine(a)).body.holds.map((h: { seatId: number }) => h.seatId)).toEqual([1]);
    expect((await mine(b)).body.holds.map((h: { seatId: number }) => h.seatId)).toEqual([2]);
  });

  it('forgets a hold after I release it', async () => {
    await hold(a, [1, 2]);
    await release(a, 1);

    expect((await mine(a)).body.holds.map((h: { seatId: number }) => h.seatId)).toEqual([2]);
  });

  it('forgets a hold after I book that seat', async () => {
    await hold(a, [1, 2]);
    expect((await book(a, 1)).status).toBe(201);

    expect((await mine(a)).body.holds.map((h: { seatId: number }) => h.seatId)).toEqual([2]);
  });

  it('drops an expired hold even though the index entry still exists', async () => {
    await hold(a, [1]);
    await redis.pexpire(holdKey(eventId, 1), 100); // the hold key expires, the index is untouched
    await sleep(250);

    expect((await mine(a)).body.holds).toEqual([]);
  });

  it('does not report a seat someone else took over', async () => {
    await hold(a, [1]);
    await redis.set(holdKey(eventId, 1), 'someone-else', 'EX', 600); // simulate a takeover

    expect((await mine(a)).body.holds).toEqual([]);
  });
});
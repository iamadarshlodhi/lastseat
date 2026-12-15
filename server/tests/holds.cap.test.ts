import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app } from '../src/app';
import { resetDatabase, createUserCookies } from './helpers';

let eventId: number;
let a: string;
let b: string;

const hold = (cookie: string, seatIds: number[]) =>
  request(app)
    .post(`/api/events/${eventId}/holds`)
    .set('Cookie', cookie)
    .send({ seatIds });

beforeEach(async () => {
  ({ eventId } = await resetDatabase());
  [a, b] = await createUserCookies(2);
});

describe('hold cap per user', () => {
  it('allows 8 held seats and refuses the 9th', async () => {
    expect((await hold(a, [1, 2, 3, 4])).status).toBe(201);
    expect((await hold(a, [5, 6, 7, 8])).status).toBe(201);

    const res = await hold(a, [9]);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/at most 8/);
  });

  it('refuses a request that would cross the cap and holds nothing from it', async () => {
    await hold(a, [1, 2, 3, 4]);
    await hold(a, [5, 6, 7]); // 7 held
    expect((await hold(a, [8, 9])).status).toBe(409); // would make 9

    // seats 8 and 9 were never held, so someone else can take them
    expect((await hold(b, [8, 9])).status).toBe(201);
  });

  it('lets me re-hold seats I already hold while at the cap', async () => {
    await hold(a, [1, 2, 3, 4]);
    await hold(a, [5, 6, 7, 8]);

    expect((await hold(a, [1, 2])).status).toBe(201);
  });

  it('frees capacity when I release a seat', async () => {
    await hold(a, [1, 2, 3, 4]);
    await hold(a, [5, 6, 7, 8]);
    await request(app)
      .delete(`/api/events/${eventId}/holds/1`)
      .set('Cookie', a);

    expect((await hold(a, [9])).status).toBe(201);
  });

  it('counts per user, not across all users', async () => {
    await hold(a, [1, 2, 3, 4]);
    await hold(a, [5, 6, 7, 8]);

    expect((await hold(b, [9, 10, 11, 12])).status).toBe(201);
  });
});
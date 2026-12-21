import http from 'k6/http';
import { Counter } from 'k6/metrics';
import { SharedArray } from 'k6/data';

const data = new SharedArray('data', () => [JSON.parse(open('./users.json'))]);

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
const VUS = Number(__ENV.VUS) || 200;
const DURATION = __ENV.DURATION || '20s';

// 201 (got or kept the hold) and 409 (someone else has it) are both normal.
http.setResponseCallback(http.expectedStatuses(201, 409));
const unexpected = new Counter('unexpected_responses');

export const options = {
  scenarios: {
    storm: { executor: 'constant-vus', vus: VUS, duration: DURATION },
  },
  thresholds: { unexpected_responses: ['count==0'] },
};

export default function () {
  const { eventId, seatIds, users } = data[0];
  const user = users[__VU - 1];
  const seatId = seatIds[(__VU - 1) % seatIds.length];

  const res = http.post(
    `${BASE_URL}/api/events/${eventId}/holds`,
    JSON.stringify({ seatIds: [seatId] }),
    { headers: { 'Content-Type': 'application/json', Cookie: user.cookie }, tags: { name: 'hold' } },
  );

  if (res.status !== 201 && res.status !== 409) {
    unexpected.add(1);
  }
}
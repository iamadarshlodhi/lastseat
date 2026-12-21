import http from 'k6/http';
import { sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { SharedArray } from 'k6/data';

// Shared between all virtual users: loaded once, not once per user.
const users = new SharedArray('users', () => JSON.parse(open('./users.json')).users);
const meta = new SharedArray('meta', () => {
  const d = JSON.parse(open('./users.json'));
  return [{ eventId: d.eventId, seatIds: d.seatIds }];
});

const BASE_URL = __ENV.BASE_URL || 'http://localhost:8080';
const VUS = Number(__ENV.VUS) || 1000; // how many users arrive
const SPREAD = Number(__ENV.SPREAD) || 1; // arrivals are spread over this many seconds
const ATTEMPTS = 3; // seats each user tries before giving up

// 201 and 409 are normal here (a lost race is a 409). Anything else counts as a failure.
http.setResponseCallback(http.expectedStatuses(201, 409));

const holdsWon = new Counter('holds_won');
const holdsLost = new Counter('holds_lost');
const bookingsMade = new Counter('bookings_made');
const bookingsRejected = new Counter('bookings_rejected');
const unexpected = new Counter('unexpected_responses');

export const options = {
  scenarios: {
    rush: {
      executor: 'per-vu-iterations',
      vus: VUS,
      iterations: 1, // each virtual user is one person, doing one shopping trip
      maxDuration: '3m',
    },
  },
  thresholds: {
    unexpected_responses: ['count==0'],
    'http_req_duration{name:hold}': ['p(95)<2000'],
    'http_req_duration{name:book}': ['p(95)<2000'],
  },
};

function post(path, body, cookie, name) {
  return http.post(`${BASE_URL}${path}`, JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    tags: { name },
  });
}

export default function () {
  const user = users[__VU - 1];
  if (!user) {
    return; // more virtual users than prepared accounts
  }
  const { eventId, seatIds } = meta[0];

  sleep(Math.random() * SPREAD);

  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const seatId = seatIds[Math.floor(Math.random() * seatIds.length)];

    const hold = post(`/api/events/${eventId}/holds`, { seatIds: [seatId] }, user.cookie, 'hold');
    if (hold.status === 409) {
      holdsLost.add(1);
      continue; // someone else has it: try another seat
    }
    if (hold.status !== 201) {
      unexpected.add(1);
      return;
    }
    holdsWon.add(1);

    const book = post('/api/bookings', { eventId, seatId }, user.cookie, 'book');
    if (book.status === 201) {
      bookingsMade.add(1);
    } else if (book.status === 409) {
      bookingsRejected.add(1);
    } else {
      unexpected.add(1);
    }
    return; // one booking per person
  }
}
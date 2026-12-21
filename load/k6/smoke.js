import http from 'k6/http';
import { check } from 'k6';

// A tiny run to prove the tool, the stack and the numbers work.
export const options = {
  vus: 5, // 5 virtual users at the same time
  duration: '10s',
};

export default function () {
  const res = http.get('http://localhost:8080/api/events/1');
  check(res, { 'status is 200': (r) => r.status === 200 });
}
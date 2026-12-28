import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost';
const PATHS = ['/', '/api/owners', '/api/pettypes', '/api/vets'];

export const options = {
  stages: [
    { duration: '1m', target: 50 }, // ramp up
    { duration: '1m', target: 100 }, // reach peak
    { duration: '3m30s', target: 100 }, // hold, so the HPA has time to scale
    { duration: '1m', target: 0 }, // ramp down
  ],
  thresholds: {
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<2000'],
  },
};

export default function () {
  for (const path of PATHS) {
    // 'name' groups results by path in the k6 summary
    const res = http.get(`${BASE_URL}${path}`, { tags: { name: path } });
    check(res, { 'status is 200': (r) => r.status === 200 });
  }
  sleep(0.1);
}

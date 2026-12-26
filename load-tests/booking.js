// Part 1: 500 different people ask for the same seat at the same moment.
// Part 2: 100 people at a time search, hold, pay and cancel on 20 buses.
import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter } from 'k6/metrics';

const data = new SharedArray('data', () => [JSON.parse(open('./data/data.json'))]);
const BASE = `${__ENV.BASE_URL || 'http://host.docker.internal:4101'}/api`;
const wins = new Counter('one_seat_wins');
const losses = new Counter('one_seat_refused');
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 299 }, 409));

export const options = {
  scenarios: {
    one_seat: { executor: 'per-vu-iterations', vus: 500, iterations: 1, exec: 'oneSeat', maxDuration: '15s' },
    busy_day: { executor: 'constant-vus', vus: 100, duration: '30s', startTime: '16s', exec: 'busyDay' },
  },
  thresholds: {
    one_seat_wins: ['count==1'],
    one_seat_refused: ['count==499'],
    http_req_failed: ['rate==0'],
    'http_req_duration{scenario:busy_day}': ['p(95)<500'],
    'http_req_duration{action:search}': ['p(95)<500'],
    'http_req_duration{action:hold}': ['p(95)<500'],
    'http_req_duration{action:pay}': ['p(95)<500'],
    'http_req_duration{action:cancel}': ['p(95)<500'],
  },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
};

const { oneSeatTrip, trips, tokens } = data[0];
const settings = (token, action) => ({ headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, tags: { action, name: action } });
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const CITIES = ['Load A', 'Load B', 'Load C', 'Load D'];

export function oneSeat() {
  const person = exec.scenario.iterationInTest;
  const token = tokens[person];
  // Everybody connects first, a few at a time, then all ask at second 8.
  sleep(person / 100);
  http.get(`${BASE}/cities`, settings(token, 'connect'));
  sleep(Math.max(0, exec.scenario.startTime + 8000 - Date.now()) / 1000);
  const body = JSON.stringify({ tripId: oneSeatTrip, from: 'Load A', to: 'Load D', seatNo: 1 });
  const { status } = http.post(`${BASE}/bookings`, body, settings(token, 'one_seat'));
  if (status === 201) wins.add(1);
  if (status === 409) losses.add(1);
}

export function busyDay() {
  // A different user each time, so this is not one person repeating.
  const token = tokens[exec.scenario.iterationInTest % tokens.length];
  const tripId = pick(trips);
  const start = Math.floor(Math.random() * 3);
  const from = CITIES[start];
  const to = CITIES[start + 1 + Math.floor(Math.random() * (3 - start))];

  const map = http.get(`${BASE}/trips/${tripId}/seats?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, settings(token, 'search'));
  const free = map.json('seats').filter((seat) => seat.isFree);
  if (!free.length) return;
  const held = http.post(`${BASE}/bookings`, JSON.stringify({ tripId, from, to, seatNo: pick(free).seatNo }), settings(token, 'hold'));
  if (held.status !== 201) return;
  const paid = http.post(`${BASE}/bookings/${held.json('id')}/pay`, JSON.stringify({ paymentToken: 'test_success' }), settings(token, 'pay'));
  check(paid, { 'payment confirmed': (response) => response.status === 200 });
  // Most people cancel, so seats stay available and the test keeps going.
  if (Math.random() < 0.9) http.post(`${BASE}/bookings/${held.json('id')}/cancel`, null, { headers: { authorization: `Bearer ${token}` }, tags: { action: 'cancel', name: 'cancel' } });
}

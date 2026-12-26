// Many different people doing things at the same moment.
import { expect, it } from 'vitest';
import { runJobs } from '../src/jobs.js';
import { lockTrip } from '../src/services/seats.js';
import { offerSeatsToWaitlist } from '../src/services/waitlist.js';
import { buy, call, cancel, count, expire, hold, makeTrip, makeUsers, pay, pool, wait, waitlistOf } from './helpers.js';

const ACTIVE = "status IN ('held', 'confirmed')";
const statuses = (results) => results.reduce((all, { status }) => ({ ...all, [status]: (all[status] ?? 0) + 1 }), {});

it('200 people want the same seat: exactly 1 gets it', async () => {
  const people = await makeUsers(200);
  const trip = await makeTrip();
  const results = await Promise.all(people.map((person) => hold(person, trip)));
  expect(statuses(results)).toEqual({ 201: 1, 409: 199 });
});

it('one person cannot dodge the hold limit by sending requests together', async () => {
  const [ravi] = await makeUsers(1);
  const trip = await makeTrip({ seats: 20 });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => hold(ravi, trip, i + 1)));
  expect(statuses(results)).toEqual({ 201: 4, 409: 16 });
});

it('20 payment clicks charge once', async () => {
  const [ravi] = await makeUsers(1);
  const { body } = await hold(ravi, await makeTrip());
  const results = await Promise.all(Array.from({ length: 20 }, () => pay(ravi, body.id)));
  expect(statuses(results)).toEqual({ 200: 20 });
  expect(await count('SELECT count(*) FROM ledger WHERE booking_id = $1', [body.id])).toBe(1);
});

it('20 cancel clicks refund once and offer the seat once', async () => {
  const [ravi, sam, priya] = await makeUsers(3);
  const trip = await makeTrip();
  const id = await buy(ravi, trip);
  await wait(sam, trip);
  await wait(priya, trip);
  await Promise.all(Array.from({ length: 20 }, () => cancel(ravi, id)));
  expect(await count("SELECT count(*) FROM ledger WHERE booking_id = $1 AND kind = 'refund'", [id])).toBe(1);
  expect((await waitlistOf(sam)).status).toBe('offered');
  expect((await waitlistOf(priya)).status).toBe('waiting');
});

it('nobody is left waiting while a seat is free', async () => {
  for (let round = 0; round < 15; round += 1) {
    const [ravi, ...others] = await makeUsers(8);
    const trip = await makeTrip();
    const id = await buy(ravi, trip);
    await Promise.all([...others.slice(0, 4).map((person) => wait(person, trip)), cancel(ravi, id), ...others.slice(4).map((person) => wait(person, trip))]);
    const waiting = await count("SELECT count(*) FROM waitlist WHERE trip_id = $1 AND status = 'waiting'", [trip]);
    const taken = await count(`SELECT count(*) FROM bookings WHERE trip_id = $1 AND ${ACTIVE}`, [trip]);
    if (waiting > 0) expect(taken).toBe(1);
  }
});

it('joining the waitlist waits for a cancellation that is halfway done', async () => {
  const [ravi, sam] = await makeUsers(2);
  const trip = await makeTrip();
  const id = await buy(ravi, trip);
  const client = await pool.connect();
  try {
    // Pause a cancellation after it looked at the (empty) waitlist.
    await client.query('BEGIN');
    await lockTrip(client, trip);
    await client.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [id]);
    await offerSeatsToWaitlist(client, trip);
    const joining = wait(sam, trip);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    await client.query('COMMIT');
    // Without the lock, Sam would be told "full" and wait for a seat that is free.
    expect((await joining).body.code).toBe('SEATS_AVAILABLE');
  } finally {
    client.release();
  }
});

it('paying at the last second gives the seat to one person only', async () => {
  for (let round = 0; round < 15; round += 1) {
    const [ravi, sam] = await makeUsers(2);
    const trip = await makeTrip();
    const { body } = await hold(ravi, trip);
    const [paid] = await Promise.all([pay(ravi, body.id), expire(body.id), runJobs(), hold(sam, trip)]);
    const owner = await count(`SELECT count(*) FROM bookings WHERE trip_id = $1 AND ${ACTIVE}`, [trip]);
    expect(owner).toBeLessThanOrEqual(1);
    const payments = await count('SELECT count(*) FROM ledger WHERE booking_id = $1', [body.id]);
    expect(payments).toBe(paid.status === 200 ? 1 : 0);
  }
});

it('cancelling a trip leaves nobody with an active seat', async () => {
  const people = await makeUsers(60);
  const [admin] = await makeUsers(1, 'admin');
  const trip = await makeTrip({ seats: 60 });
  await Promise.all([
    ...people.slice(0, 30).map((person, i) => buy(person, trip, i + 1)),
    call(admin, 'POST', `/admin/trips/${trip}/cancel`),
    ...people.slice(30).map((person, i) => buy(person, trip, i + 31)),
  ].map((work) => Promise.resolve(work).catch(() => {})));
  expect(await count(`SELECT count(*) FROM bookings WHERE trip_id = $1 AND ${ACTIVE}`, [trip])).toBe(0);
  const { body } = await call(admin, 'GET', `/admin/trips/${trip}`);
  expect(body.revenue_paise).toBe(0);
});

it('a storm of holds, payments and cancellations keeps every rule', async () => {
  const people = await makeUsers(80);
  const trip = await makeTrip({ seats: 4 });
  const cities = ['Delhi', 'Agra', 'Kanpur', 'Lucknow'];
  const results = await Promise.all(people.map(async (person, i) => {
    const from = i % 3;
    const to = from + 1 + (i % (3 - from));
    const seen = [];
    for (let step = 0; step < 4; step += 1) {
      const held = await hold(person, trip, ((i + step) % 4) + 1, cities[from], cities[to]);
      seen.push(held.status);
      if (held.status !== 201) { seen.push((await wait(person, trip, cities[from], cities[to])).status); continue; }
      seen.push((await pay(person, held.body.id)).status);
      if ((i + step) % 2) seen.push((await cancel(person, held.body.id)).status);
    }
    return seen;
  }));
  expect(results.flat().filter((status) => status >= 500)).toEqual([]);

  // Checked by comparing every pair of bookings, not by trusting the rule.
  expect(await count(
    `SELECT count(*) FROM bookings a JOIN bookings b ON a.id < b.id AND a.trip_id = b.trip_id AND a.seat_no = b.seat_no
     AND a.from_position < b.to_position AND b.from_position < a.to_position
     WHERE a.trip_id = $1 AND a.${ACTIVE} AND b.${ACTIVE}`, [trip])).toBe(0);
  // Every confirmed seat was paid for, and no waiting person has a free seat.
  expect(await count("SELECT count(*) FROM bookings WHERE trip_id = $1 AND status = 'confirmed' AND NOT EXISTS (SELECT 1 FROM ledger WHERE booking_id = bookings.id AND kind = 'payment')", [trip])).toBe(0);
  expect(await count(
    `SELECT count(*) FROM waitlist w, generate_series(1, 4) seat WHERE w.trip_id = $1 AND w.status = 'waiting'
     AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.trip_id = $1 AND b.seat_no = seat AND b.${ACTIVE}
       AND b.from_position < w.to_position AND w.from_position < b.to_position)`, [trip])).toBe(0);
});

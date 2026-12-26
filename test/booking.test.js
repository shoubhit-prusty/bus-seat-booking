import { describe, expect, it } from 'vitest';
import { runJobs } from '../src/jobs.js';
import { app, buy, call, expire, hold, makeTrip, makeUsers, pay, pool, unique } from './helpers.js';

describe('login', () => {
  it('creates an account, logs in and uses the token', async () => {
    const email = `${unique('Ravi')}@Example.com`;
    const created = await call(null, 'POST', '/auth/register', { name: 'Ravi', email, password: 'long-enough' });
    expect(created.status).toBe(201);
    expect(created.body.user.role).toBe('passenger');
    const { body } = await call(null, 'POST', '/auth/login', { email: email.toUpperCase(), password: 'long-enough' });
    expect((await call(body, 'GET', '/bookings')).status).toBe(200);
    expect((await call(null, 'POST', '/auth/register', { name: 'x', email, password: 'long-enough' })).status).toBe(409);
  });

  it('refuses a wrong password, a missing token and a fake token', async () => {
    expect((await call(null, 'POST', '/auth/login', { email: 'nobody@example.com', password: 'whatever' })).status).toBe(401);
    expect((await call(null, 'GET', '/bookings')).status).toBe(401);
    expect((await call({ token: 'fake' }, 'GET', '/bookings')).status).toBe(401);
  });

  it('does not let anyone make themselves an admin', async () => {
    const email = `${unique('sneaky')}@example.com`;
    const { body } = await call(null, 'POST', '/auth/register', { name: 'x', email, password: 'long-enough', role: 'admin' });
    expect(body.user?.role ?? 'passenger').toBe('passenger');
  });
});

describe('seats', () => {
  it('sells one seat twice when the journeys do not overlap', async () => {
    const [ravi, sam, priya] = await makeUsers(3);
    const trip = await makeTrip();
    expect((await hold(ravi, trip, 1, 'Delhi', 'Agra')).status).toBe(201);
    expect((await hold(sam, trip, 1, 'Agra', 'Lucknow')).status).toBe(201);
    const refused = await hold(priya, trip, 1, 'Delhi', 'Kanpur');
    expect(refused).toMatchObject({ status: 409, body: { code: 'SEAT_TAKEN' } });
  });

  it('shows free seats for the part of the route you ask about', async () => {
    const [ravi] = await makeUsers(1);
    const trip = await makeTrip({ seats: 2 });
    await buy(ravi, trip, 1, 'Delhi', 'Agra');
    const seats = async (from, to) => (await call(null, 'GET', `/trips/${trip}/seats?from=${from}&to=${to}`)).body.seats.map((seat) => seat.isFree);
    expect(await seats('Delhi', 'Kanpur')).toEqual([false, true]);
    expect(await seats('agra', 'LUCKNOW')).toEqual([true, true]);
  });

  it('finds trips by the boarding day in India and counts free seats', async () => {
    const [ravi] = await makeUsers(1);
    const trip = await makeTrip({ seats: 3 });
    await buy(ravi, trip, 2, 'Delhi', 'Agra');
    const { rows: [{ day }] } = await pool.query("SELECT to_char((departs_at + interval '2 hours') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day FROM trips WHERE id = $1", [trip]);
    const search = async (from, to) => (await call(null, 'GET', `/trips?from=${from}&to=${to}&date=${day}`)).body.find((row) => row.trip_id === trip);
    expect(await search('Agra', 'Lucknow')).toMatchObject({ free_seats: 3, price_paise: 20_000 });
    expect(await search('Lucknow', 'Agra')).toBeUndefined();
  });

  it('refuses bad seats, wrong directions, closed trips and unknown trips', async () => {
    const [ravi] = await makeUsers(1);
    const trip = await makeTrip({ seats: 5 });
    expect((await hold(ravi, trip, 6)).status).toBe(400);
    expect((await hold(ravi, trip, 0)).status).toBe(400);
    expect((await hold(ravi, trip, 1, 'Agra', 'Delhi')).status).toBe(404);
    expect((await hold(ravi, 2_000_000_000, 1)).status).toBe(404);
    // Leaves Delhi in 15 minutes: closed for Delhi, still open for Agra.
    const leaving = await makeTrip({ hours: 0.25 });
    expect((await hold(ravi, leaving, 1, 'Delhi', 'Agra')).body.code).toBe('BOOKING_CLOSED');
    expect((await hold(ravi, leaving, 1, 'Agra', 'Kanpur')).status).toBe(201);
  });

  it('gives a repeated click the same hold, and limits holds per person', async () => {
    const [ravi] = await makeUsers(1);
    const trip = await makeTrip({ seats: 10 });
    const first = await hold(ravi, trip, 1);
    expect((await hold(ravi, trip, 1)).body.id).toBe(first.body.id);
    for (const seat of [2, 3, 4]) expect((await hold(ravi, trip, seat)).status).toBe(201);
    expect((await hold(ravi, trip, 5)).body.code).toBe('TOO_MANY_HOLDS');
  });

  it("hides other people's bookings", async () => {
    const [ravi, sam] = await makeUsers(2);
    const id = await buy(ravi, await makeTrip());
    expect((await call(sam, 'GET', `/bookings/${id}`)).status).toBe(404);
    expect((await pay(sam, id)).status).toBe(404);
    expect((await call(sam, 'POST', `/bookings/${id}/cancel`)).status).toBe(404);
  });
});

describe('payment', () => {
  it('confirms the seat, and a retry changes nothing', async () => {
    const [ravi] = await makeUsers(1);
    const { body } = await hold(ravi, await makeTrip());
    expect((await pay(ravi, body.id)).body.status).toBe('confirmed');
    expect((await pay(ravi, body.id)).body.status).toBe('confirmed');
    const { rows } = await pool.query('SELECT kind, amount_paise FROM ledger WHERE booking_id = $1', [body.id]);
    expect(rows).toEqual([{ kind: 'payment', amount_paise: 30_000 }]);
  });

  it('keeps the seat held after a declined payment', async () => {
    const [ravi] = await makeUsers(1);
    const { body } = await hold(ravi, await makeTrip());
    expect((await pay(ravi, body.id, 'test_decline')).status).toBe(402);
    expect((await pay(ravi, body.id)).status).toBe(200);
  });

  it('refuses a late payment and lets someone else take the seat at once', async () => {
    const [ravi, sam] = await makeUsers(2);
    const trip = await makeTrip();
    const { body } = await hold(ravi, trip);
    await expire(body.id);
    expect((await pay(ravi, body.id)).status).toBe(410);
    expect((await hold(sam, trip)).status).toBe(201); // no waiting for the background job
    expect((await pay(ravi, body.id)).status).toBe(410);
  });

  it('cleans up expired holds in the background', async () => {
    const [ravi] = await makeUsers(1);
    const { body } = await hold(ravi, await makeTrip());
    await expire(body.id);
    await runJobs();
    const { rows } = await pool.query('SELECT status FROM bookings WHERE id = $1', [body.id]);
    expect(rows[0].status).toBe('expired');
  });
});

it('tells open browsers when seats change', async () => {
  const [ravi] = await makeUsers(1);
  const trip = await makeTrip();
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const response = await fetch(`${address}/api/trips/${trip}/live`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  expect((await reader.read()).value).toContain('connected');
  await hold(ravi, trip);
  expect((await reader.read()).value).toContain('data: changed');
  await reader.cancel();
});

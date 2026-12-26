import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { runJobs } from '../src/jobs.js';
import { refundFor } from '../src/services/cancellations.js';
import { sendWaitlistEmails } from '../src/services/emails.js';
import { buy, call, cancel, count, expire, hold, makeTrip, makeUsers, pay, pool, unique, wait, waitlistOf } from './helpers.js';

describe('refunds', () => {
  it('follows the rules in whole paise', () => {
    expect(refundFor(77_700, 24)).toBe(69_930);
    expect(refundFor(77_700, 23.99)).toBe(38_850);
    expect(refundFor(77_700, 6)).toBe(38_850);
    expect(refundFor(77_700, 5.99)).toBe(0);
    expect(refundFor(101, 10)).toBe(50); // never rounds up
  });

  it('counts hours from the passenger’s own stop', async () => {
    const [ravi, sam] = await makeUsers(2);
    // The bus leaves Delhi in 5 hours and reaches Agra in 7.
    const trip = await makeTrip({ seats: 2, hours: 5 });
    const fromDelhi = await buy(ravi, trip, 1, 'Delhi', 'Agra');
    const fromAgra = await buy(sam, trip, 1, 'Agra', 'Kanpur');
    expect((await cancel(ravi, fromDelhi)).body).toMatchObject({ status: 'cancelled', refund_paise: 0 });
    expect((await cancel(sam, fromAgra)).body).toMatchObject({ status: 'cancelled', refund_paise: 5_000 });
  });

  it('refunds nothing for an unpaid hold and refuses after boarding', async () => {
    const [ravi] = await makeUsers(1);
    const trip = await makeTrip({ seats: 2 });
    const { body } = await hold(ravi, trip, 1);
    expect((await cancel(ravi, body.id)).body.refund_paise).toBe(0);
    const id = await buy(ravi, trip, 2);
    await pool.query("UPDATE trips SET departs_at = now() - interval '1 minute' WHERE id = $1", [trip]);
    expect((await cancel(ravi, id)).body.code).toBe('TRIP_STARTED');
  });
});

describe('waitlist', () => {
  it('is only for full buses, once per person', async () => {
    const [ravi, sam] = await makeUsers(2);
    const trip = await makeTrip();
    expect((await wait(sam, trip)).body.code).toBe('SEATS_AVAILABLE');
    await buy(ravi, trip);
    expect((await wait(sam, trip)).body.place_in_queue).toBe(1);
    expect((await wait(sam, trip)).body.code).toBe('ALREADY_WAITING');
  });

  it('gives a cancelled seat to the first person, then the next if they do not pay', async () => {
    const [ravi, sam, priya] = await makeUsers(3);
    const trip = await makeTrip();
    const id = await buy(ravi, trip);
    await wait(sam, trip);
    await wait(priya, trip);
    await cancel(ravi, id);

    const offer = await waitlistOf(sam);
    expect(offer.status).toBe('offered');
    expect((await waitlistOf(priya)).place_in_queue).toBe(1);
    await expire(offer.booking_id);
    await runJobs();
    expect((await waitlistOf(sam)).status).toBe('missed');
    const second = await waitlistOf(priya);
    expect(second.status).toBe('offered');
    expect((await pay(priya, second.booking_id)).body.status).toBe('confirmed');
    expect((await waitlistOf(priya)).status).toBe('booked');
  });

  it('does not let a stranger jump the queue when a hold runs out', async () => {
    const [ravi, sam, stranger] = await makeUsers(3);
    const trip = await makeTrip();
    const { body } = await hold(ravi, trip);
    await wait(sam, trip);
    await expire(body.id);
    expect((await hold(stranger, trip)).body.code).toBe('SEAT_TAKEN');
    expect((await waitlistOf(sam)).status).toBe('offered');
  });

  it('skips people whose part of the route is still full, and can split a seat', async () => {
    const [ravi, late, whole, first, second] = await makeUsers(5);
    const trip = await makeTrip();
    const early = await buy(ravi, trip, 1, 'Delhi', 'Kanpur');
    await buy(late, trip, 1, 'Kanpur', 'Lucknow');
    await wait(whole, trip, 'Delhi', 'Lucknow');
    await wait(first, trip, 'Delhi', 'Agra');
    await wait(second, trip, 'Agra', 'Kanpur');
    await cancel(ravi, early);
    expect((await waitlistOf(whole)).status).toBe('waiting');
    expect((await waitlistOf(first)).status).toBe('offered');
    expect((await waitlistOf(second)).status).toBe('offered');
  });

  it('can be left, and closes when booking closes', async () => {
    const [ravi, sam, priya] = await makeUsers(3);
    const trip = await makeTrip();
    const id = await buy(ravi, trip);
    const { body } = await wait(sam, trip);
    expect((await call(ravi, 'DELETE', `/waitlist/${body.id}`)).status).toBe(404); // not Ravi's
    expect((await call(sam, 'DELETE', `/waitlist/${body.id}`)).status).toBe(204);
    await wait(priya, trip);
    await pool.query("UPDATE trips SET departs_at = now() + interval '10 minutes' WHERE id = $1", [trip]);
    await cancel(ravi, id);
    expect((await waitlistOf(priya)).status).toBe('waiting');
    await runJobs();
    expect((await waitlistOf(priya)).status).toBe('closed');
  });

  it('emails the person through PingFlow, and tries again after a failure', async () => {
    // Other test files make offers too, so only this test's email is counted.
    let myKey;
    const received = [];
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (part) => { body += part; });
      request.on('end', () => {
        const key = request.headers['idempotency-key'];
        if (key === myKey) received.push(JSON.parse(body));
        response.writeHead(key === myKey && received.length === 1 ? 503 : 202).end('{}');
      });
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const [ravi, sam] = await makeUsers(2);
    const trip = await makeTrip();
    const id = await buy(ravi, trip);
    const { body: entry } = await wait(sam, trip);
    await cancel(ravi, id);
    myKey = `bus-waitlist-${entry.id}`;
    const makeDue = () => pool.query("UPDATE waitlist SET email_next_try = '2000-01-01' WHERE id = $1", [entry.id]);
    await makeDue();
    Object.assign(config, { pingflowUrl: `http://127.0.0.1:${server.address().port}`, pingflowApiKey: 'test' });
    try {
      await sendWaitlistEmails();
      await sendWaitlistEmails(); // too soon: not due yet
      expect(received).toHaveLength(1);
      await makeDue();
      await sendWaitlistEmails();
      await sendWaitlistEmails();
      expect(received).toHaveLength(2);
      expect(received[1]).toMatchObject({ template: 'waitlist_seat_ready', data: { seatNo: 1, busName: 'Test Bus' } });
    } finally {
      Object.assign(config, { pingflowUrl: '', pingflowApiKey: '' });
      server.close();
    }
  });
});

describe('admin', () => {
  it('is closed to passengers', async () => {
    const [ravi] = await makeUsers(1);
    expect((await call(ravi, 'GET', '/admin/routes')).status).toBe(403);
    expect((await call(ravi, 'POST', `/admin/trips/${await makeTrip()}/cancel`)).status).toBe(403);
  });

  it('adds a route and a trip that people can book', async () => {
    const [admin] = await makeUsers(1, 'admin');
    const stop = (city, kmFromStart) => ({ city, kmFromStart, minutesFromStart: kmFromStart });
    const name = unique('r').slice(0, 60);
    expect((await call(admin, 'POST', '/admin/routes', { name, stops: [stop('A', 0), stop('B', 50), stop('C', 40)] })).status).toBe(400);
    expect((await call(admin, 'POST', '/admin/routes', { name, stops: [stop('A', 0), stop('a', 50)] })).status).toBe(409);
    const { body: route } = await call(admin, 'POST', '/admin/routes', { name, stops: [stop('A', 0), stop('B', 50)] });
    const trip = { routeId: route.id, busName: 'New', seatCount: 2, paisePerKm: 200, departsAt: new Date(Date.now() + 1e8).toISOString() };
    expect((await call(admin, 'POST', '/admin/trips', { ...trip, departsAt: '2020-01-01T00:00:00Z' })).status).toBe(400);
    const { body } = await call(admin, 'POST', '/admin/trips', trip);
    expect((await hold(admin, body.id, 1, 'A', 'B')).body.price_paise).toBe(10_000);
  });

  it('cancels a trip, refunds everybody in full and closes the waitlist', async () => {
    const [ravi, sam, priya] = await makeUsers(3);
    const [admin] = await makeUsers(1, 'admin');
    const trip = await makeTrip({ hours: 2 });
    await buy(ravi, trip, 1, 'Delhi', 'Agra');
    const { body: unpaid } = await hold(sam, trip, 1, 'Agra', 'Lucknow');
    await wait(priya, trip);
    expect((await call(admin, 'GET', `/admin/trips/${trip}`)).body).toMatchObject({ tickets_sold: 1, revenue_paise: 10_000, people_waiting: 1, legs: [{ seatsSold: 1 }, { seatsSold: 0 }, { seatsSold: 0 }] });
    expect((await call(admin, 'POST', `/admin/trips/${trip}/cancel`)).body).toMatchObject({ cancelledBookings: 2, refundedBookings: 1 });
    expect((await call(admin, 'POST', `/admin/trips/${trip}/cancel`)).body.refundedBookings).toBe(0);
    expect((await call(admin, 'GET', `/admin/trips/${trip}`)).body.revenue_paise).toBe(0);
    expect((await pay(sam, unpaid.id)).body.code).toBe('BOOKING_CANCELLED');
    expect((await waitlistOf(priya)).status).toBe('closed');
    expect((await hold(ravi, trip)).body.code).toBe('TRIP_CANCELLED');
    expect(await count("SELECT count(*) FROM bookings WHERE trip_id = $1 AND status IN ('held','confirmed')", [trip])).toBe(0);
  });
});

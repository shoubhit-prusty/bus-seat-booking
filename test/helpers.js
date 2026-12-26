import { afterAll, beforeAll } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';

export { pool };
export let app;
beforeAll(async () => { app = await buildApp({ loginsPerMinute: 1000 }); });
afterAll(async () => { await app.close(); await pool.end(); });

let counter = 0;
export const unique = (prefix) => `${prefix}-${process.pid}-${Date.now()}-${counter += 1}`;

export async function makeUsers(count, role = 'passenger') {
  const prefix = unique('user');
  const { rows } = await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     SELECT 'Test', $1 || '-' || n || '@example.com', 'x', $3 FROM generate_series(1, $2::int) n RETURNING id, role`,
    [prefix, count, role],
  );
  return rows.map((user) => ({ id: user.id, token: app.jwt.sign(user) }));
}

// Delhi 0 -> Agra 1 -> Kanpur 2 -> Lucknow 3. 100 km = Rs 100 per part.
export async function makeTrip({ seats = 1, hours = 48 } = {}) {
  const { rows: [route] } = await pool.query('INSERT INTO routes (name) VALUES ($1) RETURNING id', [unique('route')]);
  await pool.query(
    `INSERT INTO route_stops SELECT $1, p - 1, city, (p - 1) * 100, (p - 1) * 120
     FROM unnest(ARRAY['Delhi', 'Agra', 'Kanpur', 'Lucknow']) WITH ORDINALITY AS t(city, p)`,
    [route.id],
  );
  const { rows: [trip] } = await pool.query(
    `INSERT INTO trips (route_id, bus_name, departs_at, seat_count, paise_per_km)
     VALUES ($1, 'Test Bus', now() + $2 * interval '1 hour', $3, 100) RETURNING id`,
    [route.id, hours, seats],
  );
  return trip.id;
}

export async function call(user, method, path, payload) {
  const response = await app.inject({
    method, url: `/api${path}`, payload, headers: user ? { authorization: `Bearer ${user.token}` } : {},
  });
  return { status: response.statusCode, body: response.body ? response.json() : undefined };
}

export const hold = (user, tripId, seatNo = 1, from = 'Delhi', to = 'Lucknow') => call(user, 'POST', '/bookings', { tripId, from, to, seatNo });
export const pay = (user, id, paymentToken = 'test_success') => call(user, 'POST', `/bookings/${id}/pay`, { paymentToken });
export const cancel = (user, id) => call(user, 'POST', `/bookings/${id}/cancel`);
export const wait = (user, tripId, from = 'Delhi', to = 'Lucknow') => call(user, 'POST', '/waitlist', { tripId, from, to });

export async function buy(user, ...args) {
  const { body } = await hold(user, ...args);
  await pay(user, body.id);
  return body.id;
}
export const expire = (id) => pool.query("UPDATE bookings SET hold_expires_at = now() - interval '1 second' WHERE id = $1", [id]);
export const count = async (sql, values) => Number((await pool.query(sql, values)).rows[0].count);
export const waitlistOf = async (user) => (await call(user, 'GET', '/waitlist')).body[0];

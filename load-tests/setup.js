// Makes many different users and fresh trips for the load test.
import { mkdir, writeFile } from 'node:fs/promises';
import { ensureDatabase } from '../scripts/ensure-database.js';
import { buildApp } from '../src/app.js';
import { config } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { pool } from '../src/db/pool.js';

if (config.isProduction) throw new Error('The load test never runs in production');
const USERS = 1000;
const TRIPS = 20;

await ensureDatabase(config.databaseUrl);
await migrate();
const run = Date.now();
const { rows: users } = await pool.query(
  `INSERT INTO users (name, email, password_hash)
   SELECT 'Load test', 'load-' || $1 || '-' || n || '@example.com', 'cannot-log-in' FROM generate_series(1, $2::int) n RETURNING id, role`,
  [String(run), USERS],
);
const { rows: [route] } = await pool.query('INSERT INTO routes (name) VALUES ($1) RETURNING id', [`Load test ${run}`]);
await pool.query(
  `INSERT INTO route_stops SELECT $1, p - 1, 'Load ' || city, (p - 1) * 100, (p - 1) * 120
   FROM unnest(ARRAY['A', 'B', 'C', 'D']) WITH ORDINALITY AS t(city, p)`,
  [route.id],
);
const { rows: trips } = await pool.query(
  `INSERT INTO trips (route_id, bus_name, departs_at, seat_count, paise_per_km)
   SELECT $1, 'Load test ' || n, now() + interval '3 days', 40, 100 FROM generate_series(1, $2::int) n RETURNING id`,
  [route.id, TRIPS + 1],
);
const app = await buildApp();
await app.ready();
const [oneSeat, ...others] = trips.map((trip) => trip.id);
await mkdir(new URL('./data/', import.meta.url), { recursive: true });
await writeFile(new URL('./data/data.json', import.meta.url), JSON.stringify({ oneSeatTrip: oneSeat, trips: others, tokens: users.map((user) => app.jwt.sign(user)) }));
await app.close();
await pool.end();
console.log(`Ready: ${USERS} users, ${TRIPS} buses`);

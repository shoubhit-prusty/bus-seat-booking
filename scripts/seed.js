// Fills the database with demo routes, a week of buses and two accounts.
// Safe to run again: it only adds what is missing.
import { config } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { pool, transaction } from '../src/db/pool.js';
import { hashPassword } from '../src/services/users.js';

if (config.isProduction) throw new Error('Demo accounts have public passwords, so this never runs in production');

const DAYS = 7;
// [city, km from start, minutes from start]
const ROUTES = [
  { name: 'Delhi - Lucknow', stops: [['Delhi', 0, 0], ['Agra', 230, 240], ['Kanpur', 510, 540], ['Lucknow', 600, 660]] },
  { name: 'Lucknow - Delhi', stops: [['Lucknow', 0, 0], ['Kanpur', 90, 120], ['Agra', 370, 420], ['Delhi', 600, 660]] },
  { name: 'Rourkela - Puri', stops: [['Rourkela', 0, 0], ['Sambalpur', 165, 210], ['Bhubaneswar', 450, 540], ['Puri', 515, 630]] },
];
const BUSES = [
  { name: 'Morning Express', time: '07:00', seats: 40, paisePerKm: 150 },
  { name: 'Night Sleeper', time: '21:30', seats: 32, paisePerKm: 210 },
];
const ACCOUNTS = [
  { name: 'Demo Admin', email: 'admin@example.com', password: 'admin-demo-123', role: 'admin' },
  { name: 'Ravi Kumar', email: 'ravi@example.com', password: 'ravi-demo-123', role: 'passenger' },
];

await migrate();
await transaction(async (client) => {
  await client.query('SELECT pg_advisory_xact_lock(410036)');
  for (const account of ACCOUNTS) {
    await client.query(
      'INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
      [account.name, account.email, await hashPassword(account.password), account.role],
    );
  }
  for (const route of ROUTES) {
    const { rows: [added] } = await client.query('INSERT INTO routes (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id', [route.name]);
    for (const [position, [city, km, minutes]] of added ? route.stops.entries() : []) {
      await client.query('INSERT INTO route_stops VALUES ($1, $2, $3, $4, $5)', [added.id, position, city, km, minutes]);
    }
    for (const bus of BUSES) {
      await client.query(
        `INSERT INTO trips (route_id, bus_name, departs_at, seat_count, paise_per_km)
         SELECT routes.id, $2, departs_at, $4, $5
         FROM routes, generate_series(1, $7) AS day,
              LATERAL (SELECT ((now() AT TIME ZONE $6)::date + day + $3::time) AT TIME ZONE $6 AS departs_at) AS departure
         WHERE routes.name = $1
           AND NOT EXISTS (SELECT 1 FROM trips WHERE route_id = routes.id AND bus_name = $2 AND trips.departs_at = departure.departs_at)`,
        [route.name, bus.name, bus.time, bus.seats, bus.paisePerKm, config.timeZone, DAYS],
      );
    }
  }
});
console.log('Demo data ready. The demo logins are at the top of scripts/seed.js.');
await pool.end();

// Measures the seat-map query on 200,000 bookings, with and without its
// indexes. Uses its own database, which is deleted at the end.
import pg from 'pg';

const url = new URL(process.env.DATABASE_URL || 'postgres://bus:bus@localhost:5435/bus_booking');
url.pathname = '/postgres';
const admin = new pg.Client({ connectionString: url.href });
await admin.connect();
await admin.query('DROP DATABASE IF EXISTS bus_booking_bench');
await admin.query('CREATE DATABASE bus_booking_bench');
url.pathname = '/bus_booking_bench';
process.env.DATABASE_URL = url.href;
const { migrate } = await import('../src/db/migrate.js');
const { pool } = await import('../src/db/pool.js');

try {
  await migrate();
  // 2,500 trips x 40 seats x 2 passengers per seat = 200,000 bookings.
  await pool.query(`
    INSERT INTO users (name, email, password_hash) SELECT 'x', n || '@example.com', 'x' FROM generate_series(1, 1000) n;
    INSERT INTO routes (name) VALUES ('Bench');
    INSERT INTO route_stops SELECT 1, p, 'City ' || p, p * 100, p * 60 FROM generate_series(0, 3) p;
    INSERT INTO trips (route_id, bus_name, departs_at, seat_count, paise_per_km)
      SELECT 1, 'Bench', now() + n * interval '1 hour', 40, 100 FROM generate_series(1, 2500) n;
    INSERT INTO bookings (trip_id, user_id, seat_no, from_position, to_position, status, price_paise, hold_expires_at)
      SELECT trip, 1 + (trip * seat) % 1000, seat, part, part + 1, 'confirmed', 10000, now()
      FROM generate_series(1, 2500) trip, generate_series(1, 40) seat, generate_series(0, 1) part;
    ANALYZE;`);
  const { rows: [{ count }] } = await pool.query('SELECT count(*)::int FROM bookings');
  console.log(`Rows really in the table: ${count}`);

  const query = `EXPLAIN (ANALYZE, FORMAT JSON) SELECT DISTINCT seat_no FROM bookings
    WHERE trip_id = 1234 AND status IN ('held', 'confirmed') AND segment && int4range(0, 2)`;
  async function measure(name) {
    const times = [];
    let plan;
    for (let i = 0; i < 21; i += 1) {
      const { rows: [row] } = await pool.query(query);
      times.push(row['QUERY PLAN'][0]['Execution Time']);
      plan = JSON.stringify(row['QUERY PLAN']).match(/"Index Name":"(\w+)"/)?.[1] ?? 'reads the whole table';
    }
    console.log(`${name}: ${times.sort((a, b) => a - b)[10].toFixed(2)} ms (middle of 21 runs, ${plan})`);
  }
  await measure('With indexes   ');
  await pool.query('ALTER TABLE bookings DROP CONSTRAINT one_person_per_seat; DROP INDEX bookings_active_trip;');
  await measure('Without indexes');
} finally {
  await pool.end();
  await admin.query('DROP DATABASE bus_booking_bench');
  await admin.end();
}

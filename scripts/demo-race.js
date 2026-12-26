// Shows the problem this project solves: 50 people want one seat at once.
// Round 1 checks "is it free?" and then books. Round 2 lets the database decide.
// It uses its own temporary table, so it doesn't touch real bookings.
import { pool } from '../src/db/pool.js';

const PEOPLE = 50;
await pool.query(`
  CREATE EXTENSION IF NOT EXISTS btree_gist;
  DROP TABLE IF EXISTS race_demo;
  CREATE TABLE race_demo (person INTEGER, seat_no INTEGER, segment INT4RANGE)`);
const people = Array.from({ length: PEOPLE }, (_, i) => i + 1);

async function round(name, book) {
  await pool.query('TRUNCATE race_demo');
  await Promise.all(people.map(book));
  const { rows: [{ count }] } = await pool.query('SELECT count(*)::int FROM race_demo');
  console.log(`${name}: ${PEOPLE} people tried, seat 12 was sold ${count} time${count === 1 ? '' : 's'}`);
}

await round('Check, then book', async (person) => {
  const { rowCount } = await pool.query("SELECT 1 FROM race_demo WHERE seat_no = 12 AND segment && '[0,2)'");
  if (!rowCount) await pool.query("INSERT INTO race_demo VALUES ($1, 12, '[0,2)')", [person]);
});

await pool.query('TRUNCATE race_demo; ALTER TABLE race_demo ADD EXCLUDE USING gist (seat_no WITH =, segment WITH &&)');
await round('Database rule   ', (person) => pool.query("INSERT INTO race_demo VALUES ($1, 12, '[0,2)') ON CONFLICT DO NOTHING", [person]));

await pool.query('DROP TABLE race_demo');
await pool.end();

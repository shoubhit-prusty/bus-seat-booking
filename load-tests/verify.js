// After the load test: compares every pair of bookings and every payment, so
// the result doesn't depend on trusting the code that made them.
import { readFile } from 'node:fs/promises';
import { pool } from '../src/db/pool.js';

const { oneSeatTrip, trips } = JSON.parse(await readFile(new URL('./data/data.json', import.meta.url), 'utf8'));
const ids = [oneSeatTrip, ...trips];
const ACTIVE = "status IN ('held', 'confirmed')";
const number = async (sql) => Number((await pool.query(sql, [ids])).rows[0].count);

console.log('Bookings made:', await number('SELECT count(*) FROM bookings WHERE trip_id = ANY($1)'));
const problems = {
  'Seats sold twice': await number(
    `SELECT count(*) FROM bookings a JOIN bookings b ON a.id < b.id AND a.trip_id = b.trip_id AND a.seat_no = b.seat_no
     AND a.from_position < b.to_position AND b.from_position < a.to_position
     WHERE a.trip_id = ANY($1) AND a.${ACTIVE} AND b.${ACTIVE}`),
  'Confirmed without a payment': await number(
    `SELECT count(*) FROM bookings WHERE trip_id = ANY($1) AND status = 'confirmed'
     AND NOT EXISTS (SELECT 1 FROM ledger WHERE booking_id = bookings.id AND kind = 'payment')`),
  'Refunded more than paid': await number(
    `SELECT count(*) FROM (SELECT booking_id FROM ledger JOIN bookings ON bookings.id = booking_id WHERE trip_id = ANY($1)
     GROUP BY booking_id HAVING sum(CASE kind WHEN 'payment' THEN amount_paise ELSE -amount_paise END) < 0) bad`),
};
for (const [name, count] of Object.entries(problems)) console.log(`${name}: ${count}`);
if (Object.values(problems).some(Boolean)) process.exitCode = 1;
await pool.end();

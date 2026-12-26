import { AppError } from '../errors.js';

// Tries to take a seat. Returns the booking id, or undefined if it's taken.
// There is no "is it free?" check first: that is exactly where two people
// could both be told yes. We insert, and the one_person_per_seat rule decides.
export async function insertHold(client, { journey, userId, seatNo, minutes }) {
  const { rows: [booking] } = await client.query(
    `INSERT INTO bookings (trip_id, user_id, seat_no, from_position, to_position, price_paise, hold_expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, least(now() + $7 * interval '1 minute', $8))
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [journey.trip_id, userId, seatNo, journey.from_position, journey.to_position, journey.price_paise, minutes, journey.boards_at],
  );
  return booking?.id;
}

// Seats somebody holds or has booked on any part of this journey.
export async function takenSeats(client, journey) {
  const { rows } = await client.query(
    `SELECT DISTINCT seat_no FROM bookings
     WHERE trip_id = $1 AND status IN ('held', 'confirmed') AND segment && int4range($2, $3)`,
    [journey.trip_id, journey.from_position, journey.to_position],
  );
  return new Set(rows.map((row) => row.seat_no));
}

export async function firstFreeSeat(client, journey) {
  const taken = await takenSeats(client, journey);
  for (let seatNo = 1; seatNo <= journey.seat_count; seatNo += 1) if (!taken.has(seatNo)) return seatNo;
  return undefined;
}

// Everything that frees a seat or changes the waitlist takes this lock first,
// so those steps happen one at a time per trip. Holding a seat doesn't need
// it, so normal booking stays fast.
export async function lockTrip(client, tripId) {
  const { rowCount } = await client.query('SELECT 1 FROM trips WHERE id = $1 FOR NO KEY UPDATE', [tripId]);
  if (!rowCount) throw new AppError(404, 'NO_SUCH_TRIP', 'Trip not found');
}

// Tells every server that this trip's seats changed, so open seat maps refresh.
// PostgreSQL delivers it only if the transaction is saved.
export const announceChange = (client, tripId) => client.query("SELECT pg_notify('trip_changed', $1)", [String(tripId)]);

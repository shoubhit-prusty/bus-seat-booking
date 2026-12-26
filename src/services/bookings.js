import { config } from '../config.js';
import { pool, transaction } from '../db/pool.js';
import { AppError } from '../errors.js';
import { assertBookable, getJourney } from './trips.js';

const BOOKING = `
  SELECT bookings.id, bookings.trip_id, bookings.seat_no, bookings.price_paise, bookings.hold_expires_at, bookings.created_at,
         -- A hold that ran out a second ago may not be cleaned up yet.
         CASE WHEN bookings.status = 'held' AND hold_expires_at <= now() THEN 'expired' ELSE bookings.status END AS status,
         trips.bus_name, start.city AS from_city, finish.city AS to_city,
         trips.departs_at + start.minutes_from_start * interval '1 minute' AS boards_at,
         coalesce(refund.amount_paise, 0) AS refund_paise
  FROM bookings
  JOIN trips ON trips.id = bookings.trip_id
  JOIN route_stops start ON start.route_id = trips.route_id AND start.position = from_position
  JOIN route_stops finish ON finish.route_id = trips.route_id AND finish.position = to_position
  LEFT JOIN ledger refund ON refund.booking_id = bookings.id AND refund.kind = 'refund'`;

export async function getBooking(id, userId) {
  const { rows: [booking] } = await pool.query(`${BOOKING} WHERE bookings.id = $1 AND bookings.user_id = $2`, [id, userId]);
  // Somebody else's booking looks exactly like one that doesn't exist.
  if (!booking) throw new AppError(404, 'NO_SUCH_BOOKING', 'Booking not found');
  return booking;
}

export async function listBookings(userId) {
  const { rows } = await pool.query(`${BOOKING} WHERE bookings.user_id = $1 ORDER BY bookings.created_at DESC LIMIT 50`, [userId]);
  return rows;
}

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

// Keeps a seat for a few minutes while the passenger pays.
export async function holdSeat({ userId, tripId, from, to, seatNo }) {
  const id = await transaction(async (client) => {
    // One hold at a time per person, so the limit below can't be dodged by
    // sending many requests together. Other people are not slowed down.
    const { rowCount } = await client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    if (!rowCount) throw new AppError(401, 'NO_SUCH_USER', 'Please log in again');

    const journey = await getJourney(client, { tripId, from, to }, { lock: true });
    assertBookable(journey);
    if (seatNo > journey.seat_count) throw new AppError(400, 'NO_SUCH_SEAT', `This bus has ${journey.seat_count} seats`);

    const { rows: holds } = await client.query(
      `SELECT id, seat_no, from_position, to_position FROM bookings
       WHERE user_id = $1 AND trip_id = $2 AND status = 'held' AND hold_expires_at > now()`,
      [userId, tripId],
    );
    // A double click or a retry gets the hold it already has.
    const same = holds.find((hold) => hold.seat_no === seatNo
      && hold.from_position === journey.from_position && hold.to_position === journey.to_position);
    if (same) return same.id;
    if (holds.length >= config.maxHoldsPerTrip) {
      throw new AppError(409, 'TOO_MANY_HOLDS', `You can hold ${config.maxHoldsPerTrip} seats at a time. Pay for one or cancel it first`);
    }

    const newId = await insertHold(client, { journey, userId, seatNo, minutes: config.holdMinutes });
    if (!newId) throw new AppError(409, 'SEAT_TAKEN', 'Someone else just took this seat');
    return newId;
  });
  return getBooking(id, userId);
}

import { pool, transaction } from '../db/pool.js';
import { AppError } from '../errors.js';
import { getBooking } from './bookings.js';
import { announceChange, lockTrip } from './seats.js';
import { offerSeatsToWaitlist } from './waitlist.js';

const REFUND_RULES = [
  { hoursBefore: 24, percent: 90 },
  { hoursBefore: 6, percent: 50 },
];

export function refundFor(pricePaise, hoursLeft) {
  const rule = REFUND_RULES.find(({ hoursBefore }) => hoursLeft >= hoursBefore);
  return Math.floor((pricePaise * (rule?.percent ?? 0)) / 100);
}

export async function cancelBooking({ bookingId, userId }) {
  const { trip_id: tripId } = await getBooking(bookingId, userId);
  await transaction(async (client) => {
    await lockTrip(client, tripId);
    const { rows: [booking] } = await client.query(
      `SELECT bookings.*, hold_expires_at <= now() AS is_late,
              extract(epoch FROM departs_at + minutes_from_start * interval '1 minute' - now())::float8 / 3600 AS hours_left
       FROM bookings
       JOIN trips ON trips.id = trip_id
       JOIN route_stops ON route_stops.route_id = trips.route_id AND position = from_position
       WHERE bookings.id = $1 FOR NO KEY UPDATE OF bookings`,
      [bookingId],
    );
    if (booking.status === 'cancelled') return; // a retry changes nothing
    if (booking.status === 'expired' || (booking.status === 'held' && booking.is_late)) {
      throw new AppError(409, 'HOLD_EXPIRED', 'This hold already ran out');
    }
    if (booking.hours_left <= 0) throw new AppError(409, 'TRIP_STARTED', 'The bus has already reached your stop');

    await client.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [bookingId]);
    const refund = booking.status === 'confirmed' ? refundFor(booking.price_paise, booking.hours_left) : 0;
    if (refund > 0) {
      await client.query(
        "INSERT INTO ledger (booking_id, kind, amount_paise, reference) VALUES ($1, 'refund', $2, $3)",
        [bookingId, refund, `refund_${bookingId}`],
      );
    }
    await client.query("UPDATE waitlist SET status = 'left' WHERE booking_id = $1 AND status = 'offered'", [bookingId]);
    await offerSeatsToWaitlist(client, tripId);
    await announceChange(client, tripId);
  });
  return getBooking(bookingId, userId);
}

// The bus company cancels the whole trip: everybody who paid gets 100% back.
export async function cancelTrip(tripId) {
  return transaction(async (client) => {
    // This stronger lock also waits for people who are holding a seat right now.
    const { rows: [trip] } = await client.query('SELECT status FROM trips WHERE id = $1 FOR UPDATE', [tripId]);
    if (!trip) throw new AppError(404, 'NO_SUCH_TRIP', 'Trip not found');
    await client.query("UPDATE trips SET status = 'cancelled' WHERE id = $1", [tripId]);
    // Cancel first (which waits for payments in progress), then refund what was paid.
    const { rows: cancelled } = await client.query(
      "UPDATE bookings SET status = 'cancelled' WHERE trip_id = $1 AND status IN ('held', 'confirmed') RETURNING id",
      [tripId],
    );
    const { rowCount: refunded } = await client.query(
      `INSERT INTO ledger (booking_id, kind, amount_paise, reference)
       SELECT booking_id, 'refund', amount_paise, 'refund_' || booking_id
       FROM ledger WHERE kind = 'payment' AND booking_id = ANY($1)`,
      [cancelled.map((row) => row.id)],
    );
    await client.query("UPDATE waitlist SET status = 'closed' WHERE trip_id = $1 AND status IN ('waiting', 'offered')", [tripId]);
    await announceChange(client, tripId);
    return { tripId, cancelledBookings: cancelled.length, refundedBookings: refunded };
  });
}

// For the admin page: seats sold on each part of the route, and money kept.
export async function tripReport(tripId) {
  const { rows: [report] } = await pool.query(
    `SELECT trips.id AS trip_id, bus_name, status, seat_count, departs_at,
       (SELECT count(*)::int FROM bookings WHERE trip_id = trips.id AND status = 'confirmed') AS tickets_sold,
       (SELECT count(*)::int FROM waitlist WHERE trip_id = trips.id AND status = 'waiting') AS people_waiting,
       (SELECT coalesce(sum(CASE kind WHEN 'payment' THEN amount_paise ELSE -amount_paise END), 0)::float8
        FROM ledger JOIN bookings ON bookings.id = booking_id WHERE trip_id = trips.id) AS revenue_paise,
       (SELECT json_agg(json_build_object('from', start.city, 'to', finish.city, 'seatsSold', (
          SELECT count(*) FROM bookings WHERE trip_id = trips.id AND status = 'confirmed' AND segment @> start.position
        )) ORDER BY start.position)
        FROM route_stops start JOIN route_stops finish ON finish.route_id = start.route_id AND finish.position = start.position + 1
        WHERE start.route_id = trips.route_id) AS legs
     FROM trips WHERE id = $1`,
    [tripId],
  );
  if (!report) throw new AppError(404, 'NO_SUCH_TRIP', 'Trip not found');
  return report;
}

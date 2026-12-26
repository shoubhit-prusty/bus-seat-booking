import { config } from '../config.js';
import { pool } from '../db/pool.js';
import { AppError } from '../errors.js';

// One passenger's journey on a trip: where they get on and off, when, and the
// price. Every query below starts from this.
const JOURNEY = `
  SELECT trips.id AS trip_id, trips.bus_name, trips.status, trips.seat_count,
         start.position AS from_position, start.city AS from_city,
         finish.position AS to_position, finish.city AS to_city,
         trips.departs_at + start.minutes_from_start * interval '1 minute' AS boards_at,
         trips.departs_at + finish.minutes_from_start * interval '1 minute' AS arrives_at,
         (finish.km_from_start - start.km_from_start) * trips.paise_per_km AS price_paise,
         trips.departs_at + (start.minutes_from_start - ${config.bookingClosesMinutes}) * interval '1 minute' AS closes_at,
         trips.departs_at + (start.minutes_from_start - ${config.bookingClosesMinutes}) * interval '1 minute' <= now() AS is_closed
  FROM trips
  JOIN route_stops start ON start.route_id = trips.route_id
  JOIN route_stops finish ON finish.route_id = trips.route_id AND finish.position > start.position`;

const ACTIVE = "status IN ('held', 'confirmed')";

export async function listCities() {
  const { rows } = await pool.query('SELECT DISTINCT city FROM route_stops ORDER BY city');
  return rows.map((row) => row.city);
}

// Trips from one city to another, by the day the passenger boards (India time).
export async function searchTrips({ from, to, date }) {
  const { rows } = await pool.query(
    `SELECT journey.*, seat_count - (
       SELECT count(DISTINCT seat_no)::int FROM bookings
       WHERE bookings.trip_id = journey.trip_id AND ${ACTIVE}
         AND segment && int4range(from_position, to_position)
     ) AS free_seats
     FROM (${JOURNEY}
       WHERE lower(start.city) = lower($1) AND lower(finish.city) = lower($2) AND trips.status = 'scheduled'
         AND trips.departs_at + start.minutes_from_start * interval '1 minute' >= $3::date::timestamp AT TIME ZONE $4
         AND trips.departs_at + start.minutes_from_start * interval '1 minute' < ($3::date + 1)::timestamp AT TIME ZONE $4
     ) journey
     ORDER BY boards_at`,
    [from, to, date, config.timeZone],
  );
  return rows;
}

// `lock` keeps the trip from being cancelled until the caller's transaction ends.
export async function getJourney(client, { tripId, from, to }, { lock = false } = {}) {
  const { rows: [journey] } = await client.query(
    `${JOURNEY} WHERE trips.id = $1 AND lower(start.city) = lower($2) AND lower(finish.city) = lower($3)
     ${lock ? 'FOR KEY SHARE OF trips' : ''}`,
    [tripId, from, to],
  );
  if (!journey) throw new AppError(404, 'NO_SUCH_JOURNEY', 'This bus does not go from there to there');
  return journey;
}

export function assertBookable(journey) {
  if (journey.status !== 'scheduled') throw new AppError(409, 'TRIP_CANCELLED', 'This trip was cancelled');
  if (journey.is_closed) throw new AppError(409, 'BOOKING_CLOSED', `Booking closes ${config.bookingClosesMinutes} minutes before boarding`);
}

// Seats somebody holds or has booked on any part of this journey.
export async function takenSeats(client, journey) {
  const { rows } = await client.query(
    `SELECT DISTINCT seat_no FROM bookings
     WHERE trip_id = $1 AND ${ACTIVE} AND segment && int4range($2, $3)`,
    [journey.trip_id, journey.from_position, journey.to_position],
  );
  return new Set(rows.map((row) => row.seat_no));
}

export async function seatMap(query) {
  const journey = await getJourney(pool, query);
  const taken = await takenSeats(pool, journey);
  const seats = Array.from({ length: journey.seat_count }, (_, index) => ({ seatNo: index + 1, isFree: !taken.has(index + 1) }));
  return { ...journey, seats };
}

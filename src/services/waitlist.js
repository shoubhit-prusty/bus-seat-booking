import { config } from '../config.js';
import { pool, transaction } from '../db/pool.js';
import { AppError } from '../errors.js';
import { announceChange, firstFreeSeat, insertHold, lockTrip } from './seats.js';
import { assertBookable, getJourney } from './trips.js';

const UNIQUE_VIOLATION = '23505';

const ENTRY = `
  SELECT waitlist.id, waitlist.trip_id, waitlist.status, waitlist.booking_id,
         trips.bus_name, start.city AS from_city, finish.city AS to_city,
         trips.departs_at + start.minutes_from_start * interval '1 minute' AS boards_at,
         CASE WHEN waitlist.status = 'waiting' THEN (
           SELECT count(*)::int FROM waitlist ahead
           WHERE ahead.trip_id = waitlist.trip_id AND ahead.status = 'waiting' AND ahead.id <= waitlist.id
         ) END AS place_in_queue
  FROM waitlist
  JOIN trips ON trips.id = waitlist.trip_id
  JOIN route_stops start ON start.route_id = trips.route_id AND start.position = waitlist.from_position
  JOIN route_stops finish ON finish.route_id = trips.route_id AND finish.position = waitlist.to_position`;

export async function listWaitlist(userId) {
  const { rows } = await pool.query(`${ENTRY} WHERE waitlist.user_id = $1 ORDER BY waitlist.id DESC LIMIT 50`, [userId]);
  return rows;
}

export async function joinWaitlist({ userId, tripId, from, to }) {
  await releaseExpiredHolds(tripId);
  const id = await transaction(async (client) => {
    // With the lock, a seat can't be freed between "no seat is free" and
    // joining the queue, which would leave this person waiting for nothing.
    await lockTrip(client, tripId);
    const journey = await getJourney(client, { tripId, from, to });
    assertBookable(journey);
    if (await firstFreeSeat(client, journey)) throw new AppError(409, 'SEATS_AVAILABLE', 'A seat is free right now, so you can book it');
    try {
      const { rows: [entry] } = await client.query(
        'INSERT INTO waitlist (trip_id, user_id, from_position, to_position) VALUES ($1, $2, $3, $4) RETURNING id',
        [tripId, userId, journey.from_position, journey.to_position],
      );
      return entry.id;
    } catch (error) {
      if (error.code === UNIQUE_VIOLATION) throw new AppError(409, 'ALREADY_WAITING', 'You are already on the waitlist for this trip');
      throw error;
    }
  });
  const { rows: [entry] } = await pool.query(`${ENTRY} WHERE waitlist.id = $1`, [id]);
  return entry;
}

export async function leaveWaitlist({ userId, entryId }) {
  const { rowCount } = await pool.query(
    "UPDATE waitlist SET status = 'left' WHERE id = $1 AND user_id = $2 AND status = 'waiting'",
    [entryId, userId],
  );
  if (!rowCount) throw new AppError(404, 'NOT_WAITING', 'You are not waiting for this trip');
}

// Gives free seats to waiting people, oldest first. Somebody whose part of the
// route is still full is skipped, so they don't block the people behind them.
// Call it with the trip locked, after freeing a seat.
export async function offerSeatsToWaitlist(client, tripId) {
  const { rows: queue } = await client.query(
    `SELECT waitlist.id, user_id, start.city AS from, finish.city AS to
     FROM waitlist
     JOIN trips ON trips.id = trip_id
     JOIN route_stops start ON start.route_id = trips.route_id AND start.position = from_position
     JOIN route_stops finish ON finish.route_id = trips.route_id AND finish.position = to_position
     WHERE trip_id = $1 AND waitlist.status = 'waiting' ORDER BY waitlist.id FOR UPDATE OF waitlist`,
    [tripId],
  );
  for (const person of queue) {
    const journey = await getJourney(client, { tripId, from: person.from, to: person.to });
    if (journey.is_closed) continue;
    let bookingId;
    let seatNo;
    // Somebody booking normally may take the seat we picked. Then try the next.
    do {
      seatNo = await firstFreeSeat(client, journey);
      if (seatNo) bookingId = await insertHold(client, { journey, userId: person.user_id, seatNo, minutes: config.waitlistOfferMinutes });
    } while (seatNo && !bookingId);
    if (bookingId) {
      await client.query("UPDATE waitlist SET status = 'offered', booking_id = $2, email_next_try = now() WHERE id = $1", [person.id, bookingId]);
    }
  }
}

// Frees seats that were held but not paid for in time.
export async function releaseExpiredHolds(tripId) {
  const expired = "trip_id = $1 AND status = 'held' AND hold_expires_at <= now()";
  // Cheap look first: usually there is nothing to do and no lock is needed.
  const { rowCount } = await pool.query(`SELECT 1 FROM bookings WHERE ${expired} LIMIT 1`, [tripId]);
  if (!rowCount) return;

  await transaction(async (client) => {
    await lockTrip(client, tripId);
    const { rows } = await client.query(`UPDATE bookings SET status = 'expired' WHERE ${expired} RETURNING id`, [tripId]);
    if (!rows.length) return; // another server got here first
    await client.query("UPDATE waitlist SET status = 'missed' WHERE booking_id = ANY($1) AND status = 'offered'", [rows.map((row) => row.id)]);
    await offerSeatsToWaitlist(client, tripId);
    await announceChange(client, tripId);
  });
}

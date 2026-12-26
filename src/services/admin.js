import { pool, transaction } from '../db/pool.js';
import { AppError } from '../errors.js';

const UNIQUE_VIOLATION = '23505';

export async function listRoutes() {
  const { rows } = await pool.query(
    `SELECT id, name, (SELECT json_agg(json_build_object(
       'city', city, 'kmFromStart', km_from_start, 'minutesFromStart', minutes_from_start) ORDER BY position)
     FROM route_stops WHERE route_id = routes.id) AS stops FROM routes ORDER BY name`,
  );
  return rows;
}

export async function createRoute({ name, stops }) {
  if (stops[0].kmFromStart !== 0 || stops[0].minutesFromStart !== 0) {
    throw new AppError(400, 'BAD_STOPS', 'The first stop must be at 0 km and 0 minutes');
  }
  const goesForward = stops.every((stop, i) => i === 0
    || (stop.kmFromStart > stops[i - 1].kmFromStart && stop.minutesFromStart > stops[i - 1].minutesFromStart));
  if (!goesForward) throw new AppError(400, 'BAD_STOPS', 'Each stop must be further and later than the one before');

  try {
    return await transaction(async (client) => {
      const { rows: [route] } = await client.query('INSERT INTO routes (name) VALUES ($1) RETURNING id, name', [name]);
      for (const [position, stop] of stops.entries()) {
        await client.query('INSERT INTO route_stops VALUES ($1, $2, $3, $4, $5)', [route.id, position, stop.city, stop.kmFromStart, stop.minutesFromStart]);
      }
      return { ...route, stops };
    });
  } catch (error) {
    if (error.code === UNIQUE_VIOLATION) throw new AppError(409, 'DUPLICATE', 'This route name exists, or a city is listed twice');
    throw error;
  }
}

export async function createTrip({ routeId, busName, departsAt, seatCount, paisePerKm }) {
  if (new Date(departsAt) <= new Date()) throw new AppError(400, 'IN_THE_PAST', 'The trip must leave in the future');
  const { rows: [trip] } = await pool.query(
    `INSERT INTO trips (route_id, bus_name, departs_at, seat_count, paise_per_km)
     SELECT id, $2, $3, $4, $5 FROM routes WHERE id = $1 RETURNING *`,
    [routeId, busName, departsAt, seatCount, paisePerKm],
  );
  if (!trip) throw new AppError(404, 'NO_SUCH_ROUTE', 'Route not found');
  return trip;
}

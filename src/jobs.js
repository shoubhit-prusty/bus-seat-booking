import { config } from './config.js';
import { pool } from './db/pool.js';
import { sendWaitlistEmails } from './services/emails.js';
import { releaseExpiredHolds } from './services/waitlist.js';

const EVERY_MS = 2_000;

// One round of background work. Running it on several servers is safe,
// because each step locks what it changes.
export async function runJobs() {
  const { rows } = await pool.query("SELECT DISTINCT trip_id FROM bookings WHERE status = 'held' AND hold_expires_at <= now()");
  for (const { trip_id: tripId } of rows) await releaseExpiredHolds(tripId);

  // Nobody can be offered a seat once booking has closed for their stop.
  await pool.query(
    `UPDATE waitlist SET status = 'closed'
     FROM trips JOIN route_stops USING (route_id)
     WHERE trips.id = trip_id AND position = from_position AND waitlist.status = 'waiting'
       AND departs_at + (minutes_from_start - $1) * interval '1 minute' <= now()`,
    [config.bookingClosesMinutes],
  );
  await sendWaitlistEmails();
}

// Repeats the work until stopped. A failed round is logged and tried again.
export function startJobs() {
  let isStopped = false;
  let wake;
  const loop = (async () => {
    while (!isStopped) {
      await runJobs().catch((error) => console.error('Background work failed:', error.message));
      if (!isStopped) await new Promise((resolve) => { wake = resolve; setTimeout(resolve, EVERY_MS).unref(); });
    }
  })();
  return async () => {
    isStopped = true;
    wake?.();
    await loop;
  };
}

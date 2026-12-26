import { config } from '../config.js';
import { pool } from '../db/pool.js';

export const SEAT_READY = 'waitlist_seat_ready';
const BATCH = 10;
const RETRY_SECONDS = 30;

// Emails people whose waitlist seat is ready, through PingFlow. The waitlist
// row itself remembers what is still unsent, so a crash can't lose an email.
export async function sendWaitlistEmails() {
  if (!config.pingflowUrl || !config.pingflowApiKey) return;

  // Claim a batch by moving its next try into the future. SKIP LOCKED lets two
  // servers do this together without taking the same rows.
  const { rows } = await pool.query(
    `UPDATE waitlist SET email_attempts = email_attempts + 1, email_next_try = now() + $2 * interval '1 second'
     FROM users, bookings, trips
     WHERE users.id = waitlist.user_id AND bookings.id = waitlist.booking_id AND trips.id = waitlist.trip_id
       AND waitlist.id IN (
         SELECT id FROM waitlist
         WHERE status = 'offered' AND email_sent_at IS NULL AND email_next_try <= now()
         ORDER BY email_next_try LIMIT $1 FOR UPDATE SKIP LOCKED
       )
     RETURNING waitlist.id, users.id AS user_id, users.name, users.email, bookings.seat_no, trips.bus_name,
               greatest(1, floor(extract(epoch FROM bookings.hold_expires_at - now()) / 60))::int AS minutes`,
    [BATCH, RETRY_SECONDS],
  );
  await Promise.all(rows.map(sendOne));
}

async function sendOne(row) {
  try {
    const response = await fetch(`${config.pingflowUrl}/v1/notifications`, {
      method: 'POST',
      headers: {
        'x-api-key': config.pingflowApiKey,
        'content-type': 'application/json',
        // If an earlier try did arrive, PingFlow sees the same key and won't send twice.
        'idempotency-key': `bus-waitlist-${row.id}`,
      },
      body: JSON.stringify({
        user: { id: `bus-user-${row.user_id}`, email: row.email },
        channels: ['email'],
        template: SEAT_READY,
        data: { name: row.name, seatNo: row.seat_no, busName: row.bus_name, minutes: row.minutes },
      }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`PingFlow answered ${response.status}`);
    await pool.query('UPDATE waitlist SET email_sent_at = now() WHERE id = $1', [row.id]);
  } catch (error) {
    // It is tried again until the offer runs out, when it is no longer useful.
    console.error(`Waitlist email ${row.id} failed: ${error.message}`);
  }
}

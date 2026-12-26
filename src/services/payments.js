import { createHash } from 'node:crypto';
import { transaction } from '../db/pool.js';
import { AppError } from '../errors.js';
import { getBooking } from './bookings.js';

// Stand-in for a real payment company (Razorpay, Stripe). Like them, it takes
// a key: the same key always means the same charge, so a retry can't pay twice.
async function chargeWithProvider({ key, paymentToken }) {
  if (paymentToken === 'test_decline') throw new AppError(402, 'PAYMENT_DECLINED', 'The payment was declined. Your seat is still held');
  return `pay_${createHash('sha256').update(key).digest('hex').slice(0, 16)}`;
}

export async function payForBooking({ bookingId, userId, paymentToken }) {
  await transaction(async (client) => {
    // The row lock makes a double click wait, and stops the clean-up job from
    // expiring the hold while it is being paid for.
    const { rows: [booking] } = await client.query(
      'SELECT *, hold_expires_at <= now() AS is_late FROM bookings WHERE id = $1 AND user_id = $2 FOR NO KEY UPDATE',
      [bookingId, userId],
    );
    if (!booking) throw new AppError(404, 'NO_SUCH_BOOKING', 'Booking not found');
    if (booking.status === 'confirmed') return; // already paid: a retry changes nothing
    if (booking.status === 'cancelled') throw new AppError(409, 'BOOKING_CANCELLED', 'This booking was cancelled');
    if (booking.status === 'expired' || booking.is_late) throw new AppError(410, 'HOLD_EXPIRED', 'Your time to pay ran out. Please choose a seat again');

    const reference = await chargeWithProvider({ key: booking.id, paymentToken });
    await client.query(
      "INSERT INTO ledger (booking_id, kind, amount_paise, reference) VALUES ($1, 'payment', $2, $3)",
      [booking.id, booking.price_paise, reference],
    );
    await client.query("UPDATE bookings SET status = 'confirmed' WHERE id = $1", [booking.id]);
    await client.query("UPDATE waitlist SET status = 'booked' WHERE booking_id = $1", [booking.id]);
  });
  return getBooking(bookingId, userId);
}

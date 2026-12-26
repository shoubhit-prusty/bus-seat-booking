-- People waiting for a full bus, served in id order (first come, first served).
CREATE TABLE waitlist (
  id             INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  trip_id        INTEGER NOT NULL REFERENCES trips,
  user_id        INTEGER NOT NULL REFERENCES users,
  from_position  INTEGER NOT NULL,
  to_position    INTEGER NOT NULL,
  -- waiting -> offered (a seat is held for them) -> booked, or missed.
  -- left: they gave up. closed: the trip was cancelled or booking closed.
  status         TEXT NOT NULL DEFAULT 'waiting'
                 CHECK (status IN ('waiting', 'offered', 'booked', 'missed', 'left', 'closed')),
  booking_id     UUID UNIQUE REFERENCES bookings,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Used only when emails through PingFlow are switched on.
  email_sent_at  TIMESTAMPTZ,
  email_attempts INTEGER NOT NULL DEFAULT 0,
  email_next_try TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_position < to_position),
  CHECK (status NOT IN ('offered', 'booked', 'missed') OR booking_id IS NOT NULL)
);
CREATE UNIQUE INDEX waitlist_one_per_trip ON waitlist (trip_id, user_id) WHERE status IN ('waiting', 'offered');
CREATE INDEX waitlist_queue ON waitlist (trip_id, id) WHERE status = 'waiting';
CREATE INDEX waitlist_emails ON waitlist (email_next_try) WHERE status = 'offered' AND email_sent_at IS NULL;

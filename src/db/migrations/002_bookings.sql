-- Lets one GiST index mix plain numbers (trip, seat) with ranges (the journey).
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE bookings (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id         INTEGER NOT NULL REFERENCES trips,
  user_id         INTEGER NOT NULL REFERENCES users,
  seat_no         INTEGER NOT NULL CHECK (seat_no > 0),
  from_position   INTEGER NOT NULL,
  to_position     INTEGER NOT NULL,
  -- Includes the start, excludes the end: Delhi-Agra is [0,1) and Agra-Lucknow
  -- is [1,3). They touch at Agra but don't overlap.
  segment         INT4RANGE NOT NULL GENERATED ALWAYS AS (int4range(from_position, to_position)) STORED,
  status          TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'confirmed', 'cancelled', 'expired')),
  price_paise     INTEGER NOT NULL CHECK (price_paise > 0),
  hold_expires_at TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_position < to_position),

  -- THE RULE: on one trip, one seat can't have two active bookings whose
  -- journeys overlap. PostgreSQL enforces it however many people click at once.
  CONSTRAINT one_person_per_seat EXCLUDE USING gist (
    trip_id WITH =,
    seat_no WITH =,
    segment WITH &&
  ) WHERE (status IN ('held', 'confirmed'))
);
CREATE INDEX bookings_active_trip ON bookings (trip_id) WHERE status IN ('held', 'confirmed');
CREATE INDEX bookings_held_expiry ON bookings (hold_expires_at) WHERE status = 'held';
CREATE INDEX bookings_user ON bookings (user_id, created_at DESC);

-- Money history. Rows are only ever added. The unique rule means a booking
-- can't be charged twice or refunded twice.
CREATE TABLE ledger (
  id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  booking_id   UUID NOT NULL REFERENCES bookings,
  kind         TEXT NOT NULL CHECK (kind IN ('payment', 'refund')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  reference    TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (booking_id, kind)
);

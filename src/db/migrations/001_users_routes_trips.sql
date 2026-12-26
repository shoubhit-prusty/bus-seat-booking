CREATE TABLE users (
  id            INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'passenger' CHECK (role IN ('passenger', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE routes (
  id   INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

-- Delhi = position 0, Agra = 1, Kanpur = 2, Lucknow = 3.
CREATE TABLE route_stops (
  route_id           INTEGER NOT NULL REFERENCES routes,
  position           INTEGER NOT NULL CHECK (position >= 0),
  city               TEXT NOT NULL,
  km_from_start      INTEGER NOT NULL CHECK (km_from_start >= 0),
  minutes_from_start INTEGER NOT NULL CHECK (minutes_from_start >= 0),
  PRIMARY KEY (route_id, position)
);
CREATE UNIQUE INDEX route_stops_city ON route_stops (lower(city), route_id);

-- One bus running one route on one day. Money is always whole paise.
CREATE TABLE trips (
  id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  route_id     INTEGER NOT NULL REFERENCES routes,
  bus_name     TEXT NOT NULL,
  departs_at   TIMESTAMPTZ NOT NULL,
  seat_count   INTEGER NOT NULL CHECK (seat_count BETWEEN 1 AND 80),
  paise_per_km INTEGER NOT NULL CHECK (paise_per_km > 0),
  status       TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled'))
);
CREATE INDEX trips_route_departure ON trips (route_id, departs_at);

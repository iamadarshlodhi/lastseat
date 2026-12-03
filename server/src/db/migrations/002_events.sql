CREATE TABLE events (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          TEXT NOT NULL,
  venue         TEXT NOT NULL,
  starts_at     TIMESTAMPTZ NOT NULL,
  sale_opens_at TIMESTAMPTZ NOT NULL,
  total_seats   INTEGER NOT NULL CHECK (total_seats > 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (sale_opens_at <= starts_at)
);
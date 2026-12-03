CREATE TABLE bookings (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id),
  event_id   BIGINT NOT NULL REFERENCES events(id),
  seat_id    BIGINT NOT NULL REFERENCES seats(id),
  status     TEXT NOT NULL DEFAULT 'confirmed'
             CHECK (status IN ('confirmed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A seat can have at most ONE confirmed booking.
-- Cancelled bookings are ignored, so a seat can be rebooked after a cancel.


CREATE UNIQUE INDEX bookings_one_confirmed_per_seat
  ON bookings (seat_id)
  WHERE status = 'confirmed';
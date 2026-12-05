CREATE UNIQUE INDEX IF NOT EXISTS bookings_one_confirmed_per_seat
  ON bookings (seat_id)
  WHERE status = 'confirmed';
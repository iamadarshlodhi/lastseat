CREATE INDEX IF NOT EXISTS bookings_user_created_idx
  ON bookings (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS bookings_event_confirmed_idx
  ON bookings (event_id)
  WHERE status = 'confirmed';

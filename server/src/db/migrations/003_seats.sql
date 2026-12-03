CREATE TABLE seats (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label    TEXT NOT NULL,
  status   TEXT NOT NULL DEFAULT 'available'
           CHECK (status IN ('available', 'booked')),
  UNIQUE (event_id, label)
);
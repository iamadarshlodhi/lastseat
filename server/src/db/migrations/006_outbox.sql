-- One row per side effect that must happen after a database change commits.
-- It is written in the same transaction as that change, so they succeed or fail together.
CREATE TABLE outbox (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type         TEXT NOT NULL,
  payload      JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ
);

-- The poller only reads rows that have not been processed yet, oldest first.
CREATE INDEX outbox_unprocessed_idx ON outbox (id) WHERE processed_at IS NULL;
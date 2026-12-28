CREATE TABLE official_feeds (
  name text PRIMARY KEY,
  checked_at timestamptz NOT NULL,
  snapshot jsonb NOT NULL
);

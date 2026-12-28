ALTER TYPE "Jurisdiction" ADD VALUE IF NOT EXISTS 'MUNICIPAL';
ALTER TABLE selection_processes
  ADD COLUMN feed_url text UNIQUE,
  ADD COLUMN feed_title text,
  ADD COLUMN feed_source text,
  ADD COLUMN inspected_at timestamptz,
  ADD COLUMN inspection text;
CREATE TABLE admin_access (
  digest text PRIMARY KEY,
  admin_id uuid NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('code','session')),
  expires_at timestamptz NOT NULL
);

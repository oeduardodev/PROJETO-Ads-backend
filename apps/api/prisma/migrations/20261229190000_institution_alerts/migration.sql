CREATE TABLE alert_subscriptions (
  id uuid PRIMARY KEY,
  channel text NOT NULL CHECK (channel IN ('email','push')),
  address text NOT NULL UNIQUE,
  credentials jsonb,
  cancel_token uuid NOT NULL UNIQUE
);
CREATE TABLE alert_interests (
  subscription_id uuid NOT NULL REFERENCES alert_subscriptions(id) ON DELETE CASCADE ON UPDATE CASCADE,
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE ON UPDATE CASCADE,
  since timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(subscription_id, institution_id)
);
CREATE INDEX alert_interests_institution_id_since_idx ON alert_interests(institution_id, since);
CREATE TABLE alert_confirmations (
  email text PRIMARY KEY,
  digest text NOT NULL UNIQUE,
  institutions uuid[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE alert_deliveries (
  subscription_id uuid NOT NULL REFERENCES alert_subscriptions(id) ON DELETE CASCADE ON UPDATE CASCADE,
  process_id uuid NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  next_attempt timestamptz DEFAULT now(),
  status text NOT NULL DEFAULT 'pending',
  PRIMARY KEY(subscription_id, process_id)
);
CREATE INDEX alert_deliveries_next_attempt_idx ON alert_deliveries(next_attempt);

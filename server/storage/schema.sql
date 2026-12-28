-- Run as the migration identity. The runtime only needs table access.
CREATE SCHEMA IF NOT EXISTS wyklo;

CREATE TABLE IF NOT EXISTS wyklo.intents (
  id text PRIMARY KEY,
  request text NOT NULL UNIQUE,
  message text NOT NULL UNIQUE,
  fingerprint text NOT NULL,
  created bigint NOT NULL,
  completed bigint,
  signature text
);
CREATE INDEX IF NOT EXISTS intents_recent ON wyklo.intents(fingerprint, created);
CREATE INDEX IF NOT EXISTS intents_cleanup ON wyklo.intents(created);

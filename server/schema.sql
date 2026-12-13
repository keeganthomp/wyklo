-- Run as the migration identity. The runtime only needs table access.
CREATE SCHEMA IF NOT EXISTS wyklo;

CREATE TABLE IF NOT EXISTS wyklo.rooms (
  id text PRIMARY KEY,
  host text NOT NULL,
  expires bigint NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  board jsonb NOT NULL,
  delta jsonb
);
CREATE INDEX IF NOT EXISTS rooms_expiry ON wyklo.rooms(expires);

CREATE TABLE IF NOT EXISTS wyklo.peers (
  room text NOT NULL REFERENCES wyklo.rooms(id) ON DELETE CASCADE,
  id text NOT NULL,
  rowid bigint GENERATED ALWAYS AS IDENTITY,
  name text NOT NULL,
  draw smallint NOT NULL DEFAULT 0,
  seen bigint NOT NULL,
  linked smallint NOT NULL DEFAULT 0,
  cursor text,
  offer text,
  answer text,
  trades text,
  traderev bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (room, id)
);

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

CREATE TABLE IF NOT EXISTS wyklo.room_limits (
  bucket text PRIMARY KEY,
  available bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS room_limits_cleanup ON wyklo.room_limits(available);

ALTER TABLE wyklo.peers
  ADD COLUMN IF NOT EXISTS chat_at bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS edit_at bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS control_at bigint NOT NULL DEFAULT 0;

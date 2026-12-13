-- Run as database owner on a dedicated Wyklo database. Pass -v runtime=ROLE.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL search_path = pg_catalog;
\ir ../../server/schema.sql

-- A new IAM login inherits PostgreSQL's PUBLIC privileges.
REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC, :"runtime";
REVOKE CREATE ON SCHEMA public FROM PUBLIC, :"runtime";
REVOKE ALL ON SCHEMA wyklo FROM PUBLIC, :"runtime";
REVOKE ALL ON wyklo.rooms, wyklo.peers, wyklo.intents, wyklo.room_limits FROM PUBLIC, :"runtime";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA wyklo FROM PUBLIC, :"runtime";

GRANT CONNECT ON DATABASE :"DBNAME" TO :"runtime";
GRANT USAGE ON SCHEMA wyklo TO :"runtime";
GRANT SELECT, DELETE ON wyklo.rooms, wyklo.peers TO :"runtime";
GRANT INSERT (id, host, expires, board), UPDATE (revision, board, delta)
  ON wyklo.rooms TO :"runtime";
GRANT INSERT (room, id, name, draw, seen),
  UPDATE (draw, seen, linked, cursor, offer, answer, trades, traderev, chat_at, edit_at, control_at)
  ON wyklo.peers TO :"runtime";
GRANT SELECT, DELETE, INSERT (bucket, available), UPDATE (available) ON wyklo.room_limits TO :"runtime";
GRANT SELECT (id, fingerprint, created, completed, signature), DELETE,
  INSERT (id, request, message, fingerprint, created), UPDATE (completed, signature)
  ON wyklo.intents TO :"runtime";
COMMIT;

CREATE TABLE room_limits (
  bucket TEXT PRIMARY KEY,
  available INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX room_limits_cleanup ON room_limits(available);
--> statement-breakpoint
ALTER TABLE peers ADD COLUMN chat_at INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE peers ADD COLUMN edit_at INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE peers ADD COLUMN control_at INTEGER NOT NULL DEFAULT 0;

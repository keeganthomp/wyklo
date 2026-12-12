CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  host TEXT NOT NULL,
  expires INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  board TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX rooms_expiry ON rooms(expires);
--> statement-breakpoint
CREATE TABLE peers (
  room TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  draw INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL,
  linked INTEGER NOT NULL DEFAULT 0,
  cursor TEXT,
  offer TEXT,
  answer TEXT,
  PRIMARY KEY (room, id)
);

CREATE TABLE intents (
  id TEXT PRIMARY KEY,
  request TEXT NOT NULL UNIQUE,
  message TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  created INTEGER NOT NULL,
  completed INTEGER,
  signature TEXT
);
--> statement-breakpoint
CREATE INDEX intents_recent ON intents(fingerprint, created);
--> statement-breakpoint
CREATE INDEX intents_cleanup ON intents(created);

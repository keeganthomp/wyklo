ALTER TABLE peers ADD COLUMN trades TEXT;
--> statement-breakpoint
ALTER TABLE peers ADD COLUMN tradeRev INTEGER NOT NULL DEFAULT 0;

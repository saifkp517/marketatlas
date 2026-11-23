ALTER TABLE "project" ADD COLUMN "backfill_days" integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "fetch_paused" boolean DEFAULT false NOT NULL;
ALTER TABLE "stories" ADD COLUMN "persons" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "event_ids" bigint[] DEFAULT '{}'::bigint[] NOT NULL;
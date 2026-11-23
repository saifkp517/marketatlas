ALTER TABLE "project" ADD COLUMN "launched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "draft" jsonb;--> statement-breakpoint
UPDATE "project" SET "launched_at" = "created_at";

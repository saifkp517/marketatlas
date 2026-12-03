ALTER TABLE "research_job" ADD COLUMN "kind" text DEFAULT 'research' NOT NULL;--> statement-breakpoint
ALTER TABLE "research_job" ADD COLUMN "spec" jsonb;--> statement-breakpoint
ALTER TABLE "research_job" ADD COLUMN "result" jsonb;--> statement-breakpoint
ALTER TABLE "research_job" ADD CONSTRAINT "research_job_kind_check" CHECK ("kind" IN ('research', 'project'));
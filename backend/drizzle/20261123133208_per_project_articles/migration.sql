CREATE TABLE "article" (
	"project_id" uuid,
	"gkg_record_id" text,
	"file_stamp" text NOT NULL,
	"ts" timestamp with time zone,
	"source" text NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"countries" text[] NOT NULL,
	"places" text[] NOT NULL,
	"themes" text[] NOT NULL,
	"orgs" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "article_pkey" PRIMARY KEY("project_id","gkg_record_id")
);
--> statement-breakpoint
-- Old rows were system-wide; they mean nothing per project.
DELETE FROM "ingest_log";--> statement-breakpoint
DROP INDEX "ingest_log_time_idx";--> statement-breakpoint
DROP INDEX "ingest_log_status_idx";--> statement-breakpoint
ALTER TABLE "ingest_log" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "ingest_log" DROP CONSTRAINT "ingest_log_pkey";--> statement-breakpoint
ALTER TABLE "ingest_log" ADD PRIMARY KEY ("project_id","file_stamp");--> statement-breakpoint
CREATE INDEX "article_project_ts_idx" ON "article" ("project_id","ts");--> statement-breakpoint
CREATE INDEX "article_countries_idx" ON "article" USING gin ("countries");--> statement-breakpoint
CREATE INDEX "ingest_log_project_time_idx" ON "ingest_log" ("project_id","file_time");--> statement-breakpoint
ALTER TABLE "article" ADD CONSTRAINT "article_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ingest_log" ADD CONSTRAINT "ingest_log_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;
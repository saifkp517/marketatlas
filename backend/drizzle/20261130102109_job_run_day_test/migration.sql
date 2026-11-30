CREATE TABLE "job_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"job" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"ok" boolean,
	"error" text,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "storyline_day_test" (
	"run_id" uuid,
	"storyline_id" uuid,
	"day" date,
	"project_id" uuid NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"incident_ids" uuid[] NOT NULL,
	"new_incident_ids" uuid[] NOT NULL,
	"n7" integer NOT NULL,
	"n14" integer NOT NULL,
	"n30" integer NOT NULL,
	"baseline_weekly" double precision NOT NULL,
	"trend" "storyline_trend" NOT NULL,
	"rule_version" integer NOT NULL,
	"model_versions" text[] NOT NULL,
	"domain_version" integer,
	"row_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storyline_day_test_pkey" PRIMARY KEY("run_id","storyline_id","day")
);
--> statement-breakpoint
ALTER TABLE "storyline_day" ADD COLUMN "row_hash" text;--> statement-breakpoint
CREATE INDEX "job_run_job_started_idx" ON "job_run" ("job","started_at");--> statement-breakpoint
ALTER TABLE "storyline_day_test" ADD CONSTRAINT "storyline_day_test_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;
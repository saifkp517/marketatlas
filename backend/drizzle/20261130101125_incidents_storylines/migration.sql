CREATE TYPE "membership_source" AS ENUM('auto', 'user');--> statement-breakpoint
CREATE TYPE "story_label_kind" AS ENUM('incident', 'commentary');--> statement-breakpoint
CREATE TYPE "story_label_reason" AS ENUM('physical_attack', 'seizure_detention', 'official_action', 'outage_breach', 'launch_deal', 'result_outcome', 'market_reaction', 'opinion_analysis', 'feature', 'preview_speculation', 'other');--> statement-breakpoint
CREATE TYPE "story_label_source" AS ENUM('model', 'second_check', 'human');--> statement-breakpoint
CREATE TYPE "storyline_trend" AS ENUM('escalating', 'new', 'steady');--> statement-breakpoint
ALTER TYPE "story_status" ADD VALUE 'merged';--> statement-breakpoint
CREATE TABLE "correction" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"story_ids" uuid[] NOT NULL,
	"payload" jsonb,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"applied_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "escalation_rule" (
	"version" integer PRIMARY KEY,
	"params" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_domain" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"domain" text NOT NULL,
	"incident_def" text NOT NULL,
	"commentary_def" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "story_label" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"story_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"label" "story_label_kind" NOT NULL,
	"reason" "story_label_reason" NOT NULL,
	"confidence" double precision,
	"source" "story_label_source" NOT NULL,
	"classifier" text NOT NULL,
	"model_version" text,
	"domain_version" integer,
	"article_count" integer,
	"input_hash" text,
	"correction_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "storyline" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"merged_into" uuid,
	"merged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "storyline_day" (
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
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storyline_day_pkey" PRIMARY KEY("storyline_id","day")
);
--> statement-breakpoint
CREATE TABLE "storyline_story" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"storyline_id" uuid NOT NULL,
	"story_id" uuid NOT NULL,
	"source" "membership_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" "membership_source",
	"created_by" text
);
--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "merged_into" uuid;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "merged_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "correction_project_idx" ON "correction" ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "project_domain_version_uq" ON "project_domain" ("project_id","version");--> statement-breakpoint
CREATE INDEX "story_label_story_idx" ON "story_label" ("story_id","created_at");--> statement-breakpoint
CREATE INDEX "story_label_project_idx" ON "story_label" ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "storyline_project_idx" ON "storyline" ("project_id");--> statement-breakpoint
CREATE INDEX "storyline_day_project_day_idx" ON "storyline_day" ("project_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "storyline_story_live_uq" ON "storyline_story" ("story_id") WHERE "removed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "storyline_story_line_idx" ON "storyline_story" ("storyline_id");--> statement-breakpoint
ALTER TABLE "correction" ADD CONSTRAINT "correction_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "correction" ADD CONSTRAINT "correction_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "project_domain" ADD CONSTRAINT "project_domain_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_domain" ADD CONSTRAINT "project_domain_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_merged_into_stories_id_fkey" FOREIGN KEY ("merged_into") REFERENCES "stories"("id");--> statement-breakpoint
ALTER TABLE "story_label" ADD CONSTRAINT "story_label_story_id_stories_id_fkey" FOREIGN KEY ("story_id") REFERENCES "stories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "story_label" ADD CONSTRAINT "story_label_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "story_label" ADD CONSTRAINT "story_label_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "storyline" ADD CONSTRAINT "storyline_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "storyline" ADD CONSTRAINT "storyline_merged_into_storyline_id_fkey" FOREIGN KEY ("merged_into") REFERENCES "storyline"("id");--> statement-breakpoint
ALTER TABLE "storyline_day" ADD CONSTRAINT "storyline_day_storyline_id_storyline_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storyline"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "storyline_day" ADD CONSTRAINT "storyline_day_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "storyline_story" ADD CONSTRAINT "storyline_story_storyline_id_storyline_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storyline"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "storyline_story" ADD CONSTRAINT "storyline_story_story_id_stories_id_fkey" FOREIGN KEY ("story_id") REFERENCES "stories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "storyline_story" ADD CONSTRAINT "storyline_story_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
-- Current label per story: the latest human label wins; otherwise the latest model or
-- second-check label (a second check is written after the label it checks).
CREATE VIEW "story_label_current" AS
SELECT DISTINCT ON (story_id) *
  FROM "story_label"
 ORDER BY story_id, (source = 'human') DESC, created_at DESC, id;
--> statement-breakpoint
-- storyline_day is insert-only: what we said on a day is never rewritten.
CREATE FUNCTION storyline_day_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'storyline_day is append-only';
END $$;
--> statement-breakpoint
CREATE TRIGGER storyline_day_no_update BEFORE UPDATE ON "storyline_day"
  FOR EACH ROW EXECUTE FUNCTION storyline_day_no_update();
--> statement-breakpoint
-- v1: escalating = at least 3 incidents in 7 days and at least 2x the weekly rate of the 4
-- weeks before; with a baseline under 0.5/week the storyline is "new", not escalating.
INSERT INTO "escalation_rule" ("version", "params") VALUES
  (1, '{"minIncidents7d": 3, "ratio": 2, "baselineWeeks": 4, "minBaselineWeekly": 0.5}');

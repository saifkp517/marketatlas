CREATE TABLE "story_rank_day" (
	"project_id" uuid,
	"day" date,
	"scope" text,
	"story_id" uuid,
	"as_of" timestamp with time zone NOT NULL,
	"merged_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"article_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"headlines" integer NOT NULL,
	"outlets" integer NOT NULL,
	"recent" integer NOT NULL,
	"previous" integer NOT NULL,
	"coherence" double precision NOT NULL,
	"median_age_hours" double precision NOT NULL,
	"velocity" double precision NOT NULL,
	"incident" boolean NOT NULL,
	"terms" jsonb NOT NULL,
	"score" double precision NOT NULL,
	"rank" integer NOT NULL,
	"ranked" integer NOT NULL,
	"labels" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "story_rank_day_pkey" PRIMARY KEY("project_id","day","scope","story_id")
);
--> statement-breakpoint
CREATE INDEX "story_rank_day_story_idx" ON "story_rank_day" ("story_id","scope","day");--> statement-breakpoint
ALTER TABLE "story_rank_day" ADD CONSTRAINT "story_rank_day_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "story_rank_day" ADD CONSTRAINT "story_rank_day_story_id_stories_id_fkey" FOREIGN KEY ("story_id") REFERENCES "stories"("id") ON DELETE CASCADE;--> statement-breakpoint
-- story_rank_day is insert-only, like alert_day: what the ranking looked like on a day is never
-- rewritten. (append_only_no_update comes from 20261130124820_briefs_answers; this table has none
-- of the columns it lets a foreign key null, so any UPDATE is refused.)
CREATE TRIGGER story_rank_day_no_update BEFORE UPDATE ON "story_rank_day"
  FOR EACH ROW EXECUTE FUNCTION append_only_no_update();

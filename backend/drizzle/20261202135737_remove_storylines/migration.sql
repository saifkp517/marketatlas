ALTER TABLE "storyline_day" DROP CONSTRAINT "storyline_day_storyline_id_storyline_id_fkey";--> statement-breakpoint
ALTER TABLE "storyline_story" DROP CONSTRAINT "storyline_story_storyline_id_storyline_id_fkey";--> statement-breakpoint
ALTER TABLE "storyline_summary" DROP CONSTRAINT "storyline_summary_storyline_id_storyline_id_fkey";--> statement-breakpoint
ALTER TABLE "agent_answer" DROP CONSTRAINT "agent_answer_storyline_id_storyline_id_fkey";--> statement-breakpoint
DROP TABLE "escalation_rule";--> statement-breakpoint
DROP TABLE "storyline";--> statement-breakpoint
DROP TABLE "storyline_day";--> statement-breakpoint
DROP TABLE "storyline_story";--> statement-breakpoint
DROP TABLE "storyline_summary";--> statement-breakpoint
DROP TABLE "agent_answer";--> statement-breakpoint
ALTER TABLE "brief" DROP COLUMN "storyline_ids";--> statement-breakpoint
DROP TYPE "membership_source";--> statement-breakpoint
DROP TYPE "storyline_trend";--> statement-breakpoint
-- the append-only trigger of storyline_day went with the table; so does its function
DROP FUNCTION "storyline_day_no_update"();--> statement-breakpoint
-- brief, alert_day and story_rank_day stay insert-only. The one UPDATE allowed is the one a
-- foreign key does when a user (created_by) is deleted and the column is nulled.
CREATE OR REPLACE FUNCTION append_only_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'created_by' = to_jsonb(OLD) - 'created_by' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;

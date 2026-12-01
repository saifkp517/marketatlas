CREATE TABLE "alert_day" (
	"project_id" uuid,
	"day" date,
	"as_of" timestamp with time zone NOT NULL,
	"alerts" jsonb NOT NULL,
	"fired" integer NOT NULL,
	"suppressed" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_day_pkey" PRIMARY KEY("project_id","day")
);
--> statement-breakpoint
ALTER TABLE "detections" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "detections" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "detections" ADD COLUMN "alert_id" uuid;--> statement-breakpoint
ALTER TABLE "storyline_day" ADD COLUMN "alert_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "alert_day" ADD CONSTRAINT "alert_day_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "detections" ADD CONSTRAINT "detections_alert_id_burst_alert_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "burst_alert"("id") ON DELETE SET NULL;--> statement-breakpoint
-- alert_day is insert-only, like storyline_day: what we said about a day is never rewritten.
-- (append_only_no_update comes from 20261130124820_briefs_answers; this table has none of the
-- two columns it lets a foreign key null, so any UPDATE is refused.)
CREATE TRIGGER alert_day_no_update BEFORE UPDATE ON "alert_day"
  FOR EACH ROW EXECUTE FUNCTION append_only_no_update();

CREATE TABLE "burst_alert" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"story_id" uuid,
	"slice_ts" timestamp with time zone NOT NULL,
	"kinds" text[] NOT NULL,
	"detection_ids" uuid[] NOT NULL,
	"facts" jsonb NOT NULL,
	"discord_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "detections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"story_id" uuid,
	"kind" text NOT NULL,
	"slice_ts" timestamp with time zone NOT NULL,
	"observed" double precision NOT NULL,
	"expected" double precision NOT NULL,
	"luck_chance" double precision,
	"cusum_score" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_baselines" (
	"project_id" uuid PRIMARY KEY,
	"mode" text NOT NULL,
	"level" double precision NOT NULL,
	"hour_factors" jsonb NOT NULL,
	"weekday_factors" jsonb,
	"days_of_data" double precision NOT NULL,
	"slices_used" integer NOT NULL,
	"fitted_at" timestamp with time zone NOT NULL,
	"cusum_score" double precision DEFAULT 0 NOT NULL,
	"last_slice_ts" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "discord_webhook_url" text;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "slice_ewma" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "cusum_score" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "article_project_stamp_idx" ON "article" ("project_id","file_stamp");--> statement-breakpoint
CREATE UNIQUE INDEX "burst_alert_scope_slice_uq" ON "burst_alert" ("project_id",coalesce("story_id", '00000000-0000-0000-0000-000000000000'::uuid),"slice_ts");--> statement-breakpoint
CREATE INDEX "detections_project_slice_idx" ON "detections" ("project_id","slice_ts");--> statement-breakpoint
ALTER TABLE "burst_alert" ADD CONSTRAINT "burst_alert_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "burst_alert" ADD CONSTRAINT "burst_alert_story_id_stories_id_fkey" FOREIGN KEY ("story_id") REFERENCES "stories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "detections" ADD CONSTRAINT "detections_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "detections" ADD CONSTRAINT "detections_story_id_stories_id_fkey" FOREIGN KEY ("story_id") REFERENCES "stories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_baselines" ADD CONSTRAINT "project_baselines_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;
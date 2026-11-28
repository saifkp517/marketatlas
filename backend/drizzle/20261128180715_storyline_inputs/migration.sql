CREATE TABLE "article_event" (
	"project_id" uuid NOT NULL,
	"article_id" text NOT NULL,
	"global_event_id" bigint NOT NULL,
	"confidence" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dropped_article" (
	"project_id" uuid,
	"gkg_record_id" text,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"stage" text NOT NULL,
	"slice_ts" timestamp with time zone NOT NULL,
	"dropped_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dropped_article_pkey" PRIMARY KEY("project_id","gkg_record_id")
);
--> statement-breakpoint
CREATE TABLE "gdelt_event" (
	"global_event_id" bigint PRIMARY KEY,
	"event_date" date,
	"actor1_name" text,
	"actor1_country" text,
	"actor1_type" text,
	"actor2_name" text,
	"actor2_country" text,
	"actor2_type" text,
	"event_code" text,
	"event_base_code" text,
	"event_root_code" text,
	"quad_class" integer,
	"goldstein" double precision,
	"num_mentions" integer,
	"num_sources" integer,
	"num_articles" integer,
	"avg_tone" double precision,
	"action_geo_name" text,
	"action_geo_country" text,
	"action_geo_lat" double precision,
	"action_geo_lon" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gdelt_event_pending" (
	"global_event_id" bigint PRIMARY KEY,
	"event_stamp" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "story_snapshot" (
	"story_id" uuid,
	"project_id" uuid NOT NULL,
	"taken_at" timestamp with time zone,
	"article_count" integer NOT NULL,
	"dup_count" integer NOT NULL,
	"outlet_count" integer NOT NULL,
	"status" "story_status" NOT NULL,
	"rank_score" double precision NOT NULL,
	CONSTRAINT "story_snapshot_pkey" PRIMARY KEY("story_id","taken_at")
);
--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "persons" text[];--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "tone" double precision;--> statement-breakpoint
CREATE UNIQUE INDEX "article_event_uq" ON "article_event" ("project_id","article_id","global_event_id");--> statement-breakpoint
CREATE INDEX "article_event_event_idx" ON "article_event" ("global_event_id");--> statement-breakpoint
CREATE INDEX "dropped_article_slice_idx" ON "dropped_article" ("slice_ts");--> statement-breakpoint
CREATE INDEX "gdelt_event_root_idx" ON "gdelt_event" ("event_root_code");--> statement-breakpoint
CREATE INDEX "gdelt_event_pending_stamp_idx" ON "gdelt_event_pending" ("event_stamp");--> statement-breakpoint
CREATE INDEX "gdelt_event_pending_created_idx" ON "gdelt_event_pending" ("created_at");--> statement-breakpoint
CREATE INDEX "story_snapshot_project_taken_idx" ON "story_snapshot" ("project_id","taken_at");--> statement-breakpoint
ALTER TABLE "article_event" ADD CONSTRAINT "article_event_6DuWhELfWAaz_fkey" FOREIGN KEY ("project_id","article_id") REFERENCES "article"("project_id","gkg_record_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "dropped_article" ADD CONSTRAINT "dropped_article_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "story_snapshot" ADD CONSTRAINT "story_snapshot_story_id_stories_id_fkey" FOREIGN KEY ("story_id") REFERENCES "stories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "story_snapshot" ADD CONSTRAINT "story_snapshot_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;
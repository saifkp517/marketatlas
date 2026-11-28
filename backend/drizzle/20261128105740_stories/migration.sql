CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TYPE "story_status" AS ENUM('active', 'dormant');--> statement-breakpoint
CREATE TABLE "stories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"centroid" vector(384) NOT NULL,
	"centroid_weight" double precision DEFAULT 1 NOT NULL,
	"centroid_updated_at" timestamp with time zone NOT NULL,
	"article_count" integer DEFAULT 1 NOT NULL,
	"dup_count" integer DEFAULT 0 NOT NULL,
	"outlets" text[] NOT NULL,
	"places" text[] NOT NULL,
	"orgs" text[] NOT NULL,
	"first_seen" timestamp with time zone NOT NULL,
	"last_seen" timestamp with time zone NOT NULL,
	"status" "story_status" DEFAULT 'active'::"story_status" NOT NULL,
	"summary" text,
	"summary_at" timestamp with time zone,
	"summary_article_count" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "embedding" vector(384);--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "story_id" uuid;--> statement-breakpoint
CREATE INDEX "article_story_idx" ON "article" ("story_id");--> statement-breakpoint
CREATE INDEX "stories_project_status_seen_idx" ON "stories" ("project_id","status","last_seen");--> statement-breakpoint
CREATE INDEX "stories_centroid_hnsw_idx" ON "stories" USING hnsw ("centroid" vector_cosine_ops);--> statement-breakpoint
ALTER TABLE "article" ADD CONSTRAINT "article_story_id_stories_id_fkey" FOREIGN KEY ("story_id") REFERENCES "stories"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;
CREATE TABLE "article_bucket" (
	"project_id" uuid,
	"gkg_record_id" text,
	"bucket_id" uuid,
	"sim" real NOT NULL,
	"keyword_hit" boolean NOT NULL,
	"is_primary" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "article_bucket_pkey" PRIMARY KEY("project_id","gkg_record_id","bucket_id")
);
--> statement-breakpoint
CREATE TABLE "bucket_example" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"bucket_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"embedding" vector(384) NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_bucket" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"keywords" text[] NOT NULL,
	"threshold" real NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"organization_id" text NOT NULL,
	"project_id" uuid,
	"name" text NOT NULL,
	"condition" text NOT NULL,
	"keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"examples" text[] DEFAULT '{}'::text[] NOT NULL,
	"negatives" text[] DEFAULT '{}'::text[] NOT NULL,
	"min_accounts" integer DEFAULT 3 NOT NULL,
	"window_minutes" integer DEFAULT 60 NOT NULL,
	"threshold" real DEFAULT 0.6 NOT NULL,
	"discord_webhook" text,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watch_account" (
	"watch_id" uuid NOT NULL,
	"did" text NOT NULL,
	"handle" text NOT NULL,
	"reason" text,
	"followers" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watch_alert" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"watch_id" uuid NOT NULL,
	"cluster_id" uuid NOT NULL,
	"level" text DEFAULT 'early' NOT NULL,
	"summary" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"llm_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watch_cluster" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"watch_id" uuid NOT NULL,
	"centroid" vector(384) NOT NULL,
	"size" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"checked_size" integer,
	"alerted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "watch_cursor" (
	"id" text PRIMARY KEY,
	"time_us" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watch_example" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"watch_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"embedding" vector(384) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watch_post" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"watch_id" uuid NOT NULL,
	"did" text NOT NULL,
	"handle" text,
	"uri" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"score" real,
	"cluster_id" uuid,
	"copy_of" uuid,
	"embedding" vector(384)
);
--> statement-breakpoint
ALTER TABLE "mcp_token" ADD COLUMN "organization_id" text;--> statement-breakpoint
ALTER TABLE "mcp_token" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "mcp_token_org_user_idx" ON "mcp_token" ("organization_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "article_bucket_bucket_idx" ON "article_bucket" ("bucket_id");--> statement-breakpoint
CREATE INDEX "bucket_example_bucket_idx" ON "bucket_example" ("bucket_id");--> statement-breakpoint
CREATE INDEX "project_bucket_project_idx" ON "project_bucket" ("project_id");--> statement-breakpoint
CREATE INDEX "watch_org_idx" ON "watch" ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "watch_account_uq" ON "watch_account" ("watch_id","did");--> statement-breakpoint
CREATE UNIQUE INDEX "watch_alert_cluster_uq" ON "watch_alert" ("cluster_id");--> statement-breakpoint
CREATE INDEX "watch_cluster_watch_idx" ON "watch_cluster" ("watch_id","last_at");--> statement-breakpoint
CREATE INDEX "watch_example_watch_idx" ON "watch_example" ("watch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "watch_post_uq" ON "watch_post" ("watch_id","uri");--> statement-breakpoint
CREATE INDEX "watch_post_watch_time_idx" ON "watch_post" ("watch_id","created_at");--> statement-breakpoint
ALTER TABLE "mcp_token" ADD CONSTRAINT "mcp_token_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "article_bucket" ADD CONSTRAINT "article_bucket_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "article_bucket" ADD CONSTRAINT "article_bucket_bucket_id_project_bucket_id_fkey" FOREIGN KEY ("bucket_id") REFERENCES "project_bucket"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bucket_example" ADD CONSTRAINT "bucket_example_bucket_id_project_bucket_id_fkey" FOREIGN KEY ("bucket_id") REFERENCES "project_bucket"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_bucket" ADD CONSTRAINT "project_bucket_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "watch" ADD CONSTRAINT "watch_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "watch" ADD CONSTRAINT "watch_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "watch" ADD CONSTRAINT "watch_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "watch_account" ADD CONSTRAINT "watch_account_watch_id_watch_id_fkey" FOREIGN KEY ("watch_id") REFERENCES "watch"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "watch_alert" ADD CONSTRAINT "watch_alert_watch_id_watch_id_fkey" FOREIGN KEY ("watch_id") REFERENCES "watch"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "watch_cluster" ADD CONSTRAINT "watch_cluster_watch_id_watch_id_fkey" FOREIGN KEY ("watch_id") REFERENCES "watch"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "watch_example" ADD CONSTRAINT "watch_example_watch_id_watch_id_fkey" FOREIGN KEY ("watch_id") REFERENCES "watch"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "watch_post" ADD CONSTRAINT "watch_post_watch_id_watch_id_fkey" FOREIGN KEY ("watch_id") REFERENCES "watch"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_token" ADD CONSTRAINT "mcp_token_scope_chk" CHECK (("project_id" IS NULL) <> ("organization_id" IS NULL));
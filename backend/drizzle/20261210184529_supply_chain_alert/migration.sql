CREATE TABLE "supply_chain_alert" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"story_id" uuid NOT NULL,
	"event_at" timestamp with time zone,
	"article_count" integer NOT NULL,
	"seed_nodes" text[] NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"payload" jsonb NOT NULL,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "supply_chain_alert_story_uq" ON "supply_chain_alert" ("project_id","story_id");--> statement-breakpoint
CREATE INDEX "supply_chain_alert_project_idx" ON "supply_chain_alert" ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "supply_chain_alert" ADD CONSTRAINT "supply_chain_alert_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "supply_chain_alert" ADD CONSTRAINT "supply_chain_alert_story_id_stories_id_fkey" FOREIGN KEY ("story_id") REFERENCES "stories"("id") ON DELETE CASCADE;
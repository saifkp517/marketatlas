CREATE TABLE "agent_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"agent" text NOT NULL,
	"user_id" text,
	"organization_id" text,
	"project_id" uuid,
	"input" text NOT NULL,
	"output" text,
	"history" jsonb,
	"trace" jsonb,
	"extra" jsonb,
	"model" text,
	"model_calls" integer,
	"usage" jsonb,
	"duration_ms" integer NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agent_log_org_idx" ON "agent_log" ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_log_project_idx" ON "agent_log" ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "agent_log" ADD CONSTRAINT "agent_log_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "agent_log" ADD CONSTRAINT "agent_log_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_log" ADD CONSTRAINT "agent_log_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE SET NULL;
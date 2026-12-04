CREATE TABLE "view_share" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"token" text NOT NULL,
	"project_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"params" jsonb DEFAULT '{}' NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "view_share_token_idx" ON "view_share" ("token");--> statement-breakpoint
CREATE INDEX "view_share_target_idx" ON "view_share" ("project_id","target_type","target_id");--> statement-breakpoint
ALTER TABLE "view_share" ADD CONSTRAINT "view_share_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "view_share" ADD CONSTRAINT "view_share_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;
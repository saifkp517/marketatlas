ALTER TABLE "chat_session" ADD COLUMN "organization_id" text;--> statement-breakpoint
UPDATE "chat_session" s SET "organization_id" = p."organization_id" FROM "project" p WHERE p."id" = s."project_id";--> statement-breakpoint
ALTER TABLE "chat_session" ALTER COLUMN "organization_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "research_job" ADD COLUMN "project_id" uuid;--> statement-breakpoint
UPDATE "research_job" j SET "project_id" = s."project_id" FROM "chat_session" s WHERE s."id" = j."session_id" AND j."kind" = 'research';--> statement-breakpoint
ALTER TABLE "chat_session" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "chat_session_org_idx" ON "chat_session" ("organization_id","created_by","updated_at");--> statement-breakpoint
ALTER TABLE "chat_session" ADD CONSTRAINT "chat_session_organization_id_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organization"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "research_job" ADD CONSTRAINT "research_job_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "chat_session" DROP CONSTRAINT "chat_session_project_id_project_id_fkey", ADD CONSTRAINT "chat_session_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE SET NULL;
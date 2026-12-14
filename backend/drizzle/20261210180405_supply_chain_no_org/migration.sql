ALTER TABLE "project" ALTER COLUMN "organization_id" DROP NOT NULL;--> statement-breakpoint
-- Supply chains (metadata-filter projects) belong to no org and always run.
UPDATE "project" SET "organization_id" = NULL, "fetch_paused" = false
WHERE "id" IN (SELECT DISTINCT "project_id" FROM "project_config" WHERE "metadata" IS NOT NULL);

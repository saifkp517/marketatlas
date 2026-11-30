CREATE TABLE "article_label" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"gkg_record_id" text NOT NULL,
	"label" "story_label_kind" NOT NULL,
	"reason" "story_label_reason" NOT NULL,
	"confidence" double precision,
	"source" "story_label_source" NOT NULL,
	"classifier" text NOT NULL,
	"model_version" text,
	"domain_version" integer,
	"input_hash" text,
	"correction_id" uuid,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "article_label_article_idx" ON "article_label" ("project_id","gkg_record_id","created_at");--> statement-breakpoint
ALTER TABLE "article_label" ADD CONSTRAINT "article_label_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "article_label" ADD CONSTRAINT "article_label_VDdQNgH4ulFG_fkey" FOREIGN KEY ("project_id","gkg_record_id") REFERENCES "article"("project_id","gkg_record_id") ON DELETE CASCADE;--> statement-breakpoint
CREATE VIEW "article_label_current" AS
SELECT DISTINCT ON (project_id, gkg_record_id) *
  FROM "article_label"
 ORDER BY project_id, gkg_record_id, (source = 'human') DESC, created_at DESC, id;
--> statement-breakpoint
-- Story label, derived from its headlines: incident if at least one headline is an incident
-- at confidence >= 0.7 (LABEL_CONFIG.storyIncidentMin) or by a human; otherwise commentary.
-- reason / confidence come from the strongest qualifying headline (strongest label otherwise).
-- A human story_label overrides. A story with no labeled headline has no row.
DROP VIEW "story_label_current";
--> statement-breakpoint
CREATE VIEW "story_label_current" AS
WITH lab AS (
  SELECT a.story_id, l.label, l.reason, l.confidence, l.source, l.model_version, l.created_at,
         (l.label = 'incident' AND (l.source = 'human' OR l.confidence >= 0.7)) AS counts
    FROM article a
    JOIN article_label_current l ON l.project_id = a.project_id AND l.gkg_record_id = a.gkg_record_id
   WHERE a.story_id IS NOT NULL),
derived AS (
  SELECT DISTINCT ON (story_id)
         story_id,
         CASE WHEN counts THEN 'incident' ELSE 'commentary' END::story_label_kind AS label,
         reason, confidence,
         CASE WHEN source = 'human' THEN 'human' ELSE 'model' END::story_label_source AS source,
         model_version
    FROM lab
   ORDER BY story_id, counts DESC, (source = 'human') DESC, confidence DESC NULLS LAST, created_at),
stats AS (
  SELECT story_id, count(*)::int AS labeled_headlines,
         count(*) FILTER (WHERE counts)::int AS incident_headlines,
         max(created_at) AS created_at
    FROM lab GROUP BY story_id),
human AS (
  SELECT DISTINCT ON (story_id) story_id, label, reason, confidence, model_version, created_at
    FROM story_label WHERE source = 'human'
   ORDER BY story_id, created_at DESC, id)
SELECT coalesce(h.story_id, d.story_id) AS story_id,
       coalesce(h.label, d.label) AS label,
       coalesce(h.reason, d.reason) AS reason,
       CASE WHEN h.story_id IS NOT NULL THEN h.confidence ELSE d.confidence END AS confidence,
       CASE WHEN h.story_id IS NOT NULL THEN 'human'::story_label_source ELSE d.source END AS source,
       coalesce(h.model_version, d.model_version) AS model_version,
       coalesce(s.labeled_headlines, 0) AS labeled_headlines,
       coalesce(s.incident_headlines, 0) AS incident_headlines,
       coalesce(h.created_at, s.created_at) AS created_at
  FROM derived d
  FULL JOIN human h ON h.story_id = d.story_id
  LEFT JOIN stats s ON s.story_id = coalesce(h.story_id, d.story_id);

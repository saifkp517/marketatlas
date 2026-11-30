ALTER TABLE "article" ADD COLUMN "deduped_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "article" ADD COLUMN "duplicate_of" text;--> statement-breakpoint
CREATE INDEX "article_duplicate_of_idx" ON "article" ("project_id","duplicate_of");--> statement-breakpoint
-- A near copy (article.duplicate_of) is never labeled: it counts with its original's label.
DROP VIEW "story_label_current";
--> statement-breakpoint
CREATE VIEW "story_label_current" AS
WITH lab AS (
  SELECT a.story_id, l.label, l.reason, l.confidence, l.source, l.model_version, l.created_at,
         (l.label = 'incident' AND (l.source = 'human' OR l.confidence >= 0.7)) AS counts
    FROM article a
    JOIN article_label_current l
      ON l.project_id = a.project_id AND l.gkg_record_id = coalesce(a.duplicate_of, a.gkg_record_id)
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

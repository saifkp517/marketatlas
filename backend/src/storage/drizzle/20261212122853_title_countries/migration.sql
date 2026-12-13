ALTER TABLE "corpus_title" ADD COLUMN "countries" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
-- One-off backfill: each title's countries = the union of its articles' location country codes.
UPDATE "corpus_title" t SET "countries" = c.ccs
FROM (
  SELECT a.title_hash, array_agg(DISTINCT l->>'cc' ORDER BY l->>'cc') AS ccs
  FROM "corpus_article" a, jsonb_array_elements(a.locations) AS l
  WHERE coalesce(l->>'cc', '') <> ''
  GROUP BY a.title_hash
) c
WHERE t.title_hash = c.title_hash;
--> statement-breakpoint
-- The covering scan index also carries countries, so a country-filtered scan stays index-only.
-- Hand-written: Drizzle cannot express INCLUDE.
DROP INDEX IF EXISTS "corpus_title_scan_idx";
--> statement-breakpoint
CREATE INDEX "corpus_title_scan_idx" ON "corpus_title" ("last_seen") INCLUDE ("title_hash", "emb_bits", "countries");

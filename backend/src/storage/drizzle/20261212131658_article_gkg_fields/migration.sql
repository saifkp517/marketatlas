ALTER TABLE "corpus_article" ADD COLUMN "gkg_record_id" text;--> statement-breakpoint
ALTER TABLE "corpus_article" ADD COLUMN "orgs" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "corpus_article" ADD COLUMN "persons" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "corpus_article" ADD COLUMN "tone" real;
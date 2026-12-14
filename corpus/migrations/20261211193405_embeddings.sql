ALTER TABLE "corpus_title" ADD COLUMN "embedding" halfvec(512);--> statement-breakpoint
ALTER TABLE "corpus_title" ADD COLUMN "emb_bits" bit(512);--> statement-breakpoint
ALTER TABLE "corpus_title" ADD COLUMN "embedded_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "corpus_title_pending_idx" ON "corpus_title" ("first_seen") WHERE "embedding" IS NULL;
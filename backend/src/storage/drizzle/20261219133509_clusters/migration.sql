CREATE TABLE "corpus_cluster" (
	"id" bigserial PRIMARY KEY,
	"centroid" halfvec(512) NOT NULL,
	"size" integer NOT NULL,
	"title" text NOT NULL,
	"first_seen" timestamp with time zone NOT NULL,
	"last_seen" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "corpus_title" ADD COLUMN "cluster_id" bigint;--> statement-breakpoint
CREATE INDEX "corpus_cluster_centroid_idx" ON "corpus_cluster" USING hnsw ("centroid" halfvec_cosine_ops);--> statement-breakpoint
CREATE INDEX "corpus_cluster_last_seen_idx" ON "corpus_cluster" ("last_seen");--> statement-breakpoint
CREATE INDEX "corpus_title_cluster_idx" ON "corpus_title" ("cluster_id");--> statement-breakpoint
CREATE INDEX "corpus_title_unclustered_idx" ON "corpus_title" ("first_seen") WHERE "cluster_id" IS NULL AND "embedding" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "corpus_title" ADD CONSTRAINT "corpus_title_cluster_id_corpus_cluster_id_fkey" FOREIGN KEY ("cluster_id") REFERENCES "corpus_cluster"("id") ON DELETE SET NULL;
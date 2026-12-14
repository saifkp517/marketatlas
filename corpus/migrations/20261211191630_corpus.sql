CREATE TABLE "corpus_article" (
	"url_hash" bigint PRIMARY KEY,
	"title_hash" bigint NOT NULL,
	"url" text NOT NULL,
	"source" text NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"locations" jsonb NOT NULL,
	"themes" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "corpus_ingest_log" (
	"file_stamp" text PRIMARY KEY,
	"rows_read" integer NOT NULL,
	"english" integer NOT NULL,
	"articles_new" integer NOT NULL,
	"urls_repeated" integer NOT NULL,
	"titles_new" integer NOT NULL,
	"titles_repeated" integer NOT NULL,
	"finished_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "corpus_title" (
	"title_hash" bigint PRIMARY KEY,
	"title" text NOT NULL,
	"first_seen" timestamp with time zone NOT NULL,
	"last_seen" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "corpus_article_published_at_idx" ON "corpus_article" ("published_at");--> statement-breakpoint
CREATE INDEX "corpus_article_title_hash_idx" ON "corpus_article" ("title_hash");--> statement-breakpoint
CREATE INDEX "corpus_title_last_seen_idx" ON "corpus_title" ("last_seen");--> statement-breakpoint
ALTER TABLE "corpus_article" ADD CONSTRAINT "corpus_article_title_hash_corpus_title_title_hash_fkey" FOREIGN KEY ("title_hash") REFERENCES "corpus_title"("title_hash");
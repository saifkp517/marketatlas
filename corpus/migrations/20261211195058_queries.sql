CREATE TABLE "corpus_query" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"question" text NOT NULL,
	"topic" text NOT NULL,
	"days" integer NOT NULL,
	"candidates" integer,
	"results" integer,
	"result_hashes" bigint[],
	"summary" text,
	"summary_ok" boolean,
	"timings_ms" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "corpus_query_created_at_idx" ON "corpus_query" ("created_at");
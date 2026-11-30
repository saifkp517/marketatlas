CREATE TABLE "storyline_summary" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"storyline_id" uuid NOT NULL,
	"day" date NOT NULL,
	"test_run_id" uuid,
	"text" text NOT NULL,
	"model" text NOT NULL,
	"numbers_ok" boolean NOT NULL,
	"bad_numbers" text[],
	"incident_ids" uuid[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "storyline_summary_line_idx" ON "storyline_summary" ("storyline_id","created_at");--> statement-breakpoint
ALTER TABLE "storyline_summary" ADD CONSTRAINT "storyline_summary_storyline_id_storyline_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storyline"("id") ON DELETE CASCADE;
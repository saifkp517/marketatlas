CREATE TABLE "agent_answer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"question" text NOT NULL,
	"storyline_id" uuid,
	"since_day" date,
	"to_day" date,
	"outcome" text NOT NULL,
	"facts" jsonb,
	"text" text NOT NULL,
	"rendered" text NOT NULL,
	"sources" jsonb NOT NULL,
	"model" text,
	"numbers_ok" boolean NOT NULL,
	"links_ok" boolean NOT NULL,
	"problems" text[] NOT NULL,
	"attempts" integer NOT NULL,
	"usage" jsonb,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brief" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"day" date NOT NULL,
	"text" text NOT NULL,
	"rendered" text NOT NULL,
	"sections" jsonb NOT NULL,
	"sources" jsonb NOT NULL,
	"storyline_ids" uuid[] NOT NULL,
	"model" text NOT NULL,
	"numbers_ok" boolean NOT NULL,
	"links_ok" boolean NOT NULL,
	"problems" text[] NOT NULL,
	"attempts" integer NOT NULL,
	"usage" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "storyline_summary" ADD COLUMN "rendered" text;--> statement-breakpoint
ALTER TABLE "storyline_summary" ADD COLUMN "sources" jsonb;--> statement-breakpoint
ALTER TABLE "storyline_summary" ADD COLUMN "links_ok" boolean;--> statement-breakpoint
ALTER TABLE "storyline_summary" ADD COLUMN "problems" text[];--> statement-breakpoint
CREATE INDEX "agent_answer_project_idx" ON "agent_answer" ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "brief_project_day_idx" ON "brief" ("project_id","day","created_at");--> statement-breakpoint
ALTER TABLE "agent_answer" ADD CONSTRAINT "agent_answer_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_answer" ADD CONSTRAINT "agent_answer_storyline_id_storyline_id_fkey" FOREIGN KEY ("storyline_id") REFERENCES "storyline"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "agent_answer" ADD CONSTRAINT "agent_answer_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "brief" ADD CONSTRAINT "brief_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;--> statement-breakpoint
-- brief and agent_answer are insert-only. The one UPDATE allowed is the one a foreign key does
-- when a user (created_by) or storyline is deleted and the column is nulled.
CREATE FUNCTION append_only_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - 'created_by' - 'storyline_id' = to_jsonb(OLD) - 'created_by' - 'storyline_id' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
--> statement-breakpoint
CREATE TRIGGER brief_no_update BEFORE UPDATE ON "brief"
  FOR EACH ROW EXECUTE FUNCTION append_only_no_update();
--> statement-breakpoint
CREATE TRIGGER agent_answer_no_update BEFORE UPDATE ON "agent_answer"
  FOR EACH ROW EXECUTE FUNCTION append_only_no_update();

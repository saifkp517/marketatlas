CREATE TABLE "classifier_decision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"project_id" uuid NOT NULL,
	"gkg_record_id" text NOT NULL,
	"articles" integer NOT NULL,
	"classifier" text NOT NULL,
	"model_version" text,
	"served_model" text,
	"domain_version" integer,
	"headline" text NOT NULL,
	"prompt" text NOT NULL,
	"label" "story_label_kind",
	"reason" "story_label_reason",
	"confidence" double precision,
	"reply" text,
	"error" text,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "classifier_decision_created_idx" ON "classifier_decision" ("created_at");--> statement-breakpoint
CREATE INDEX "classifier_decision_project_idx" ON "classifier_decision" ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "classifier_decision" ADD CONSTRAINT "classifier_decision_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;
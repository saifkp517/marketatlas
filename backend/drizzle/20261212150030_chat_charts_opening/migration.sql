CREATE TABLE "project_opening" (
	"project_id" uuid PRIMARY KEY,
	"day" date NOT NULL,
	"summary" text NOT NULL,
	"why" text NOT NULL,
	"questions" text[] NOT NULL,
	"stories" jsonb NOT NULL,
	"sources" jsonb NOT NULL,
	"ok" boolean NOT NULL,
	"problems" text[] NOT NULL,
	"model" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chat_message" ADD COLUMN "charts" jsonb;--> statement-breakpoint
ALTER TABLE "project_opening" ADD CONSTRAINT "project_opening_project_id_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE;
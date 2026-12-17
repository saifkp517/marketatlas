CREATE TABLE "guest_turn" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"question" text NOT NULL,
	"reply" text NOT NULL,
	"sources" jsonb,
	"model" text,
	"cost_usd" double precision,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "guest_turn_created_at_idx" ON "guest_turn" ("created_at");
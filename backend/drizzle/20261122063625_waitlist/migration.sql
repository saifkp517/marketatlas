CREATE TYPE "waitlist_role" AS ENUM('analyst', 'journalist', 'researcher', 'other');--> statement-breakpoint
CREATE TABLE "waitlist_signup" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"email" text NOT NULL UNIQUE,
	"token_hash" text NOT NULL,
	"name" text,
	"role" "waitlist_role",
	"role_other" text,
	"focus_topic" text,
	"onboarding_step_reached" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

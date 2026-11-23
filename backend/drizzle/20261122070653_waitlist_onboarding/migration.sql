ALTER TABLE "waitlist_signup" ADD COLUMN "interests" text[];--> statement-breakpoint
ALTER TABLE "waitlist_signup" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "waitlist_signup" ADD COLUMN "welcome_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "waitlist_signup" ADD COLUMN "unsubscribed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "waitlist_signup" DROP COLUMN "focus_topic";
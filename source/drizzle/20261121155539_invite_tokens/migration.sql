CREATE TABLE "invite_token" (
	"token_hash" text PRIMARY KEY,
	"invitation_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "invite_token_invitation_idx" ON "invite_token" ("invitation_id");--> statement-breakpoint
ALTER TABLE "invite_token" ADD CONSTRAINT "invite_token_invitation_id_invitation_id_fkey" FOREIGN KEY ("invitation_id") REFERENCES "invitation"("id") ON DELETE CASCADE;
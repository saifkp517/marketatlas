-- Bluesky watches removed. Children first, so no foreign-key names are needed (they differ
-- between databases that got these tables from a migration and ones that got them from push).
DROP TABLE IF EXISTS "watch_alert";--> statement-breakpoint
DROP TABLE IF EXISTS "watch_post";--> statement-breakpoint
DROP TABLE IF EXISTS "watch_cluster";--> statement-breakpoint
DROP TABLE IF EXISTS "watch_account";--> statement-breakpoint
DROP TABLE IF EXISTS "watch_example";--> statement-breakpoint
DROP TABLE IF EXISTS "watch_cursor";--> statement-breakpoint
DROP TABLE IF EXISTS "watch";

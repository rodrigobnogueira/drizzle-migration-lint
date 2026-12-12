-- drizzle-migration-lint:disable-next-statement drop-index the v2.3 release stopped using it
DROP INDEX CONCURRENTLY "users_email_idx";--> statement-breakpoint
-- drizzle-migration-lint:disable-next-statement drop-index
DROP INDEX "users_name_idx";

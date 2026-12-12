UPDATE "users" SET "active" = true;--> statement-breakpoint
UPDATE "users" SET "note" = 'backfilled' WHERE "note" IS NULL;--> statement-breakpoint
DELETE FROM "sessions";--> statement-breakpoint
DELETE FROM "sessions" WHERE "id" < 100;

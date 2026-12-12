ALTER TYPE "public"."status" RENAME VALUE 'gone' TO 'deleted';--> statement-breakpoint
ALTER TYPE "public"."status" RENAME TO "account_status";

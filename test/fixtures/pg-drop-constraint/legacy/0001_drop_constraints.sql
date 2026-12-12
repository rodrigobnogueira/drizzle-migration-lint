ALTER TABLE "kids" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "parents" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "kids" CASCADE;--> statement-breakpoint
DROP TABLE "parents" CASCADE;--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_handle_uq";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_age_ck";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_org_id_orgs_id_fk";

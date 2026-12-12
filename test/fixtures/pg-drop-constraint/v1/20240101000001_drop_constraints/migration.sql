ALTER TABLE "kids" DROP CONSTRAINT "kids_parent_id_parents_id_fkey";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_org_id_orgs_id_fkey";--> statement-breakpoint
DROP TABLE "kids";--> statement-breakpoint
DROP TABLE "parents";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_handle_uq";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_age_ck";
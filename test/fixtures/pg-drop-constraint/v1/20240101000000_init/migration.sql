CREATE TABLE "kids" (
	"id" serial PRIMARY KEY,
	"parent_id" integer
);
--> statement-breakpoint
CREATE TABLE "orgs" (
	"id" serial PRIMARY KEY
);
--> statement-breakpoint
CREATE TABLE "parents" (
	"id" serial PRIMARY KEY
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY,
	"handle" text NOT NULL CONSTRAINT "users_handle_uq" UNIQUE,
	"age" integer,
	"org_id" integer,
	CONSTRAINT "users_age_ck" CHECK ("age" > 0)
);
--> statement-breakpoint
ALTER TABLE "kids" ADD CONSTRAINT "kids_parent_id_parents_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "parents"("id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_orgs_id_fkey" FOREIGN KEY ("org_id") REFERENCES "orgs"("id");
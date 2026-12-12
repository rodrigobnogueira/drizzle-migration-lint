CREATE TABLE "sessions" (
	"id" serial PRIMARY KEY
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY,
	"active" boolean,
	"note" text
);

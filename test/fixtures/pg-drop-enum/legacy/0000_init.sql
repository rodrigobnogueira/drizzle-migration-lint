CREATE TYPE "public"."mood" AS ENUM('happy', 'sad');--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"mood" "mood"
);

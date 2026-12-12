CREATE TYPE "public"."status" AS ENUM('active', 'banned', 'gone');--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"status" "status"
);

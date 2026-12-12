CREATE TYPE "status" AS ENUM('active', 'banned', 'gone');--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY,
	"status" "status"
);

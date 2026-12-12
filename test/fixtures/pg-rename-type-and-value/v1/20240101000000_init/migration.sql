CREATE TYPE "status" AS ENUM('active', 'gone');--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY,
	"status" "status"
);

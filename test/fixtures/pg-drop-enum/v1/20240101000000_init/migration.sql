CREATE TYPE "mood" AS ENUM('happy', 'sad');--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY,
	"mood" "mood"
);

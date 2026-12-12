ALTER TABLE `users` DROP CONSTRAINT `users_org_id_orgs_id_fkey`;--> statement-breakpoint
DROP INDEX `users_org_id_orgs_id_fkey` ON `users`--> statement-breakpoint
ALTER TABLE `users` DROP CONSTRAINT `users_age_ck`;--> statement-breakpoint
DROP INDEX `users_handle_uq` ON `users`;--> statement-breakpoint
DROP INDEX `users_email_idx` ON `users`;
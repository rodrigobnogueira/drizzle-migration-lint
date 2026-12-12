ALTER TABLE `users` DROP INDEX `users_handle_uq`;--> statement-breakpoint
ALTER TABLE `users` DROP CONSTRAINT `users_age_ck`;--> statement-breakpoint
ALTER TABLE `users` DROP FOREIGN KEY `users_org_id_orgs_id_fk`;
--> statement-breakpoint
DROP INDEX `users_email_idx` ON `users`;
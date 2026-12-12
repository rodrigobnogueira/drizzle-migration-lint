CREATE TABLE `orgs` (
	`id` int AUTO_INCREMENT PRIMARY KEY
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` int AUTO_INCREMENT PRIMARY KEY,
	`email` varchar(255) NOT NULL,
	`handle` varchar(255) NOT NULL,
	`age` int,
	`org_id` int,
	CONSTRAINT `users_handle_uq` UNIQUE INDEX(`handle`),
	CONSTRAINT `users_age_ck` CHECK(`users`.`age` > 0)
);
--> statement-breakpoint
CREATE INDEX `users_email_idx` ON `users` (`email`);--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_org_id_orgs_id_fkey` FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`);
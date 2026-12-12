CREATE TABLE `orgs` (
	`id` int AUTO_INCREMENT NOT NULL,
	CONSTRAINT `orgs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` int AUTO_INCREMENT NOT NULL,
	`email` varchar(255) NOT NULL,
	`handle` varchar(255) NOT NULL,
	`age` int,
	`org_id` int,
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_handle_uq` UNIQUE(`handle`),
	CONSTRAINT `users_age_ck` CHECK(`users`.`age` > 0)
);
--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_org_id_orgs_id_fk` FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `users_email_idx` ON `users` (`email`);
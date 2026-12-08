CREATE TABLE `employee_asset_scope_grants` (
	`id` int AUTO_INCREMENT NOT NULL,
	`accountId` int NOT NULL,
	`scopeType` enum('department','location') NOT NULL,
	`scopeValue` varchar(160) NOT NULL,
	`grantedBy` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `employee_asset_scope_grants_id` PRIMARY KEY(`id`),
	CONSTRAINT `employee_asset_scope_grant_idx` UNIQUE(`accountId`,`scopeType`,`scopeValue`)
);
--> statement-breakpoint
ALTER TABLE `employee_asset_scope_grants` ADD CONSTRAINT `employee_asset_scope_grants_accountId_auth_accounts_id_fk` FOREIGN KEY (`accountId`) REFERENCES `auth_accounts`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `employee_asset_scope_grants` ADD CONSTRAINT `employee_asset_scope_grants_grantedBy_auth_accounts_id_fk` FOREIGN KEY (`grantedBy`) REFERENCES `auth_accounts`(`id`) ON DELETE no action ON UPDATE no action;
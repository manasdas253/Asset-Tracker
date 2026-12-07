ALTER TABLE `security_audit_logs` MODIFY COLUMN `outcome` enum('success','denied','failed') NOT NULL;--> statement-breakpoint
ALTER TABLE `security_audit_logs` ADD `targetType` varchar(40);--> statement-breakpoint
ALTER TABLE `security_audit_logs` ADD `targetId` varchar(80);--> statement-breakpoint
ALTER TABLE `security_audit_logs` ADD `targetLabel` varchar(255);--> statement-breakpoint
ALTER TABLE `security_audit_logs` ADD `changes` text;--> statement-breakpoint
CREATE INDEX `security_audit_action_idx` ON `security_audit_logs` (`action`,`occurredAt`);
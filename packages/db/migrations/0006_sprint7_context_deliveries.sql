CREATE TABLE `context_deliveries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`actor` text NOT NULL,
	`task_ref` text,
	`delivered_tokens` integer NOT NULL,
	`equivalent_tokens` integer NOT NULL,
	`source_files` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `context_deliveries_project` ON `context_deliveries` (`project_id`,`id`);
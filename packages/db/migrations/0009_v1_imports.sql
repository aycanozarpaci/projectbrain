ALTER TABLE `phases` ADD `key` text;--> statement-breakpoint
ALTER TABLE `phases` ADD `state` text;--> statement-breakpoint
ALTER TABLE `phases` ADD `state_note` text;--> statement-breakpoint
CREATE TABLE `imports` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`title` text NOT NULL,
	`payload` text NOT NULL,
	`status` text NOT NULL,
	`proposed_by` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`applied_at` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
CREATE INDEX `imports_project` ON `imports` (`project_id`,`id`);--> statement-breakpoint
CREATE TABLE `import_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`import_id` integer NOT NULL,
	`kind` text NOT NULL,
	`item_key` text NOT NULL,
	`target_id` integer NOT NULL,
	`source_path` text,
	`sha256_at_capture` text,
	`phase_key` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`import_id`) REFERENCES `imports`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
CREATE UNIQUE INDEX `import_items_key` ON `import_items` (`project_id`,`kind`,`item_key`);--> statement-breakpoint
CREATE INDEX `import_items_target` ON `import_items` (`kind`,`target_id`);
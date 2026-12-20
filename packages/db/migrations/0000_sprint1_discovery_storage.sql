CREATE TABLE `events` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`type` text NOT NULL,
	`actor` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` text NOT NULL,
	`prev_hash` text NOT NULL,
	`hash` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `events_project` ON `events` (`project_id`,`seq`);--> statement-breakpoint
CREATE TABLE `memory_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`kind` text NOT NULL,
	`fact_key` text,
	`summary` text NOT NULL,
	`value` text,
	`lifecycle_status` text NOT NULL,
	`verification_status` text NOT NULL,
	`provenance` text NOT NULL,
	`superseded_by_id` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `memory_entries_live_key` ON `memory_entries` (`project_id`,`fact_key`) WHERE "memory_entries"."fact_key" IS NOT NULL AND "memory_entries"."lifecycle_status" NOT IN ('superseded', 'archived', 'rejected');--> statement-breakpoint
CREATE INDEX `memory_entries_lifecycle` ON `memory_entries` (`project_id`,`lifecycle_status`);--> statement-breakpoint
CREATE TABLE `memory_sources` (
	`memory_id` integer NOT NULL,
	`source_file_id` integer NOT NULL,
	`sha256_at_capture` text,
	PRIMARY KEY(`memory_id`, `source_file_id`),
	FOREIGN KEY (`memory_id`) REFERENCES `memory_entries`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`source_file_id`) REFERENCES `source_files`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `memory_sources_source` ON `memory_sources` (`source_file_id`);--> statement-breakpoint
CREATE TABLE `projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`created_at` text NOT NULL,
	`last_init_at` text,
	`last_check_at` text,
	`journal_head_seq` integer DEFAULT 0 NOT NULL,
	`journal_head_hash` text DEFAULT '0000000000000000000000000000000000000000000000000000000000000000' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `source_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`path` text NOT NULL,
	`kind` text NOT NULL,
	`tracking` text NOT NULL,
	`sha256` text,
	`size_bytes` integer,
	`status` text NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_checked_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_files_project_path` ON `source_files` (`project_id`,`path`);
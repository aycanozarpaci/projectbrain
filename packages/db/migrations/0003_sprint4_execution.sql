CREATE TABLE `phases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`position` integer NOT NULL,
	`requires_review` integer DEFAULT false NOT NULL,
	`created_by` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `phases_position` ON `phases` (`project_id`,`position`);--> statement-breakpoint
CREATE TABLE `task_dependencies` (
	`project_id` integer NOT NULL,
	`task_id` integer NOT NULL,
	`depends_on_id` integer NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`task_id`, `depends_on_id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`depends_on_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `task_dependencies_depends_on` ON `task_dependencies` (`depends_on_id`);--> statement-breakpoint
CREATE TABLE `task_evidence` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`task_id` integer NOT NULL,
	`round` integer NOT NULL,
	`kind` text NOT NULL,
	`summary` text NOT NULL,
	`details` text,
	`criteria` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `task_evidence_task` ON `task_evidence` (`task_id`,`round`);--> statement-breakpoint
ALTER TABLE `tasks` ADD `phase_id` integer REFERENCES phases(id);--> statement-breakpoint
ALTER TABLE `tasks` ADD `requires_review` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `evidence_round` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX `tasks_phase` ON `tasks` (`phase_id`);
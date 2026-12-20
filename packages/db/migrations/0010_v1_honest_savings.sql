ALTER TABLE `context_deliveries` ADD `kind` text DEFAULT 'context' NOT NULL;--> statement-breakpoint
ALTER TABLE `context_deliveries` ADD `method` integer DEFAULT 1 NOT NULL;

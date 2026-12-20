ALTER TABLE `projects` ADD `uid` text;--> statement-breakpoint
UPDATE `projects` SET `uid` = lower(hex(randomblob(16))) WHERE `uid` IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `projects_uid` ON `projects` (`uid`);
ALTER TABLE `task_run_followups` ADD `due_at` integer;--> statement-breakpoint
ALTER TABLE `task_run_followups` ADD `wait_reason` text;--> statement-breakpoint
ALTER TABLE `task_run_followups` ADD `wait_attempt` integer;
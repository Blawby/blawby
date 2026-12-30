CREATE TABLE `stay_connected_calendars` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`last_read_at` text,
	`last_failure` text,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `product_stay_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stay_connected_calendars_home_url_idx` ON `stay_connected_calendars` (`organization_id`,`product_id`,`url`);--> statement-breakpoint
ALTER TABLE `product_nights` ADD `connected_calendar_ids` text;--> statement-breakpoint
ALTER TABLE `product_stay_configs` ADD `calendar_export_token` text;--> statement-breakpoint
CREATE UNIQUE INDEX `product_stay_configs_calendar_export_token_idx` ON `product_stay_configs` (`calendar_export_token`);
--> statement-breakpoint
-- Give every existing home its private export address before it can be read.
UPDATE product_stay_configs SET calendar_export_token = lower(hex(randomblob(16))) WHERE calendar_export_token IS NULL;

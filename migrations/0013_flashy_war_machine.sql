CREATE TABLE `member_busy_calendars` (
	`member_id` text NOT NULL,
	`organization_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`account_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`channel_token` text NOT NULL,
	`resource_id` text NOT NULL,
	`channel_expires_at` text NOT NULL,
	`sync_token` text NOT NULL,
	`pulled_at` text NOT NULL,
	PRIMARY KEY(`member_id`, `calendar_id`),
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`,`organization_id`) REFERENCES `member`(`id`,`organizationId`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_busy_calendars_channel_id_unique` ON `member_busy_calendars` (`channel_id`);--> statement-breakpoint
CREATE INDEX `member_busy_calendars_org_idx` ON `member_busy_calendars` (`organization_id`,`channel_expires_at`);--> statement-breakpoint
CREATE TABLE `member_busy_times` (
	`member_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`event_id` text NOT NULL,
	`starts_at` text NOT NULL,
	`ends_at` text NOT NULL,
	PRIMARY KEY(`member_id`, `calendar_id`, `event_id`),
	FOREIGN KEY (`member_id`,`calendar_id`) REFERENCES `member_busy_calendars`(`member_id`,`calendar_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `member_busy_times_span_idx` ON `member_busy_times` (`member_id`,`starts_at`,`ends_at`);
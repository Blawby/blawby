CREATE TABLE `member_busy_calendars` (
	`member_id` text NOT NULL,
	`organization_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`account_id` text NOT NULL,
	`channel_id` text,
	`channel_token` text,
	`resource_id` text,
	`channel_expires_at` text,
	`sync_token` text,
	`pulled_at` text,
	PRIMARY KEY(`member_id`, `calendar_id`),
	FOREIGN KEY (`account_id`) REFERENCES `account`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`,`organization_id`) REFERENCES `member`(`id`,`organizationId`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "member_busy_calendars_channel_check" CHECK(("member_busy_calendars"."channel_id" IS NULL AND "member_busy_calendars"."channel_token" IS NULL AND "member_busy_calendars"."resource_id" IS NULL AND "member_busy_calendars"."channel_expires_at" IS NULL AND "member_busy_calendars"."sync_token" IS NULL AND "member_busy_calendars"."pulled_at" IS NULL)
  OR ("member_busy_calendars"."channel_id" IS NOT NULL AND "member_busy_calendars"."channel_token" IS NOT NULL AND "member_busy_calendars"."resource_id" IS NOT NULL AND "member_busy_calendars"."channel_expires_at" IS NOT NULL AND "member_busy_calendars"."sync_token" IS NOT NULL AND "member_busy_calendars"."pulled_at" IS NOT NULL))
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
CREATE INDEX `member_busy_times_span_idx` ON `member_busy_times` (`member_id`,`starts_at`,`ends_at`);--> statement-breakpoint
-- Each member's selected calendars move to member_busy_calendars, in the order
-- they were chosen; the business wake opens their channels after the deploy.
-- A selection whose Google account is no longer the member's has nothing to read.
INSERT INTO `member_busy_calendars` (`member_id`, `organization_id`, `calendar_id`, `account_id`)
SELECT ms.`member_id`, ms.`organization_id`, c.`value`, ms.`calendar_account_id` FROM `member_scheduling` ms
JOIN `member` m ON m.`id` = ms.`member_id` AND m.`organizationId` = ms.`organization_id`
JOIN `account` a ON a.`id` = ms.`calendar_account_id` AND a.`userId` = m.`userId` AND a.`providerId` = 'google'
JOIN json_each(ms.`calendar_ids_json`) c
WHERE c.`key` = (SELECT min(d.`key`) FROM json_each(ms.`calendar_ids_json`) d WHERE d.`value` = c.`value`)
ORDER BY ms.`member_id`, c.`key`;--> statement-breakpoint
ALTER TABLE `member_scheduling` DROP COLUMN `calendar_account_id`;--> statement-breakpoint
ALTER TABLE `member_scheduling` DROP COLUMN `calendar_ids_json`;
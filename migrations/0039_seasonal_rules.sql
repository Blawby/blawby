CREATE TABLE `seasonal_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`idempotency_key` text,
	`name` text NOT NULL,
	`price_change_percent` integer,
	`min_nights` integer,
	`day_of_week_min_nights` text,
	`max_nights` integer,
	`restricted_checkin_weekdays` text DEFAULT '[]' NOT NULL,
	`restricted_checkout_weekdays` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "seasonal_rules_name_check" CHECK(length(trim(name)) BETWEEN 1 AND 100),
	CONSTRAINT "seasonal_rules_price_check" CHECK(price_change_percent IS NULL OR price_change_percent > -100),
	CONSTRAINT "seasonal_rules_nights_check" CHECK((min_nights IS NULL OR min_nights >= 1) AND (max_nights IS NULL OR max_nights >= 1)),
	CONSTRAINT "seasonal_rules_weekdays_check" CHECK((day_of_week_min_nights IS NULL OR json_array_length(day_of_week_min_nights) = 7)
		AND json_type(restricted_checkin_weekdays) = 'array' AND json_type(restricted_checkout_weekdays) = 'array'),
	CONSTRAINT "seasonal_rules_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `seasonal_rules_idempotency_unique` ON `seasonal_rules` (`organization_id`,`idempotency_key`);--> statement-breakpoint
ALTER TABLE `product_nights` ADD `seasonal_rule_id` text REFERENCES seasonal_rules(id);--> statement-breakpoint
CREATE INDEX `product_nights_seasonal_rule_idx` ON `product_nights` (`seasonal_rule_id`,`product_id`,`date`) WHERE seasonal_rule_id IS NOT NULL;
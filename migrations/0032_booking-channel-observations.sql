ALTER TABLE `channex_connections` ADD `is_active` integer;--> statement-breakpoint
ALTER TABLE `channex_connections` ADD `token_invalid` integer;--> statement-breakpoint
ALTER TABLE `channex_connections` ADD `rate_plans` text;--> statement-breakpoint
ALTER TABLE `channex_connections` ADD `checked_at` text;--> statement-breakpoint
ALTER TABLE `channex_connections` ADD `last_sync_error` text;--> statement-breakpoint
ALTER TABLE `channex_connections` ADD `last_sync_error_at` text;--> statement-breakpoint
ALTER TABLE `channex_connections` ADD `not_found_at` text;--> statement-breakpoint
ALTER TABLE `product_airbnb_listings` ADD `has_availability` integer;--> statement-breakpoint
ALTER TABLE `product_airbnb_listings` ADD `synchronization_category` text;--> statement-breakpoint
ALTER TABLE `product_airbnb_listings` ADD `checked_at` text;--> statement-breakpoint
ALTER TABLE `product_channel_mappings` ADD `hosted_channels` text;--> statement-breakpoint
ALTER TABLE `product_channel_mappings` ADD `hosted_setup_at` text;--> statement-breakpoint
-- Today derives the unlisted-Airbnb card from the stored observation; the tasks kept as their own record close.
UPDATE tasks
SET status = 'cancelled', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), closed_by_user_id = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), version = version + 1
WHERE kind = 'custom' AND dedupe_key GLOB 'airbnb_unlisted:*' AND status IN ('open', 'skipped');

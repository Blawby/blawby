DROP INDEX `product_airbnb_listings_rate_plan_unique`;--> statement-breakpoint
ALTER TABLE `product_airbnb_listings` DROP COLUMN `rate_plan_id`;--> statement-breakpoint
ALTER TABLE `product_airbnb_listings` DROP COLUMN `price_adjustment_type`;--> statement-breakpoint
ALTER TABLE `product_airbnb_listings` DROP COLUMN `price_adjustment`;--> statement-breakpoint
ALTER TABLE `airbnb_sync_jobs` DROP COLUMN `own_home`;--> statement-breakpoint
ALTER TABLE `bookings` DROP COLUMN `channel_listing_id`;
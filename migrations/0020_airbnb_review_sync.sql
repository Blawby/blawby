CREATE TABLE `__new_review_category_ratings` (
	`review_id` text NOT NULL,
	`category` text NOT NULL,
	`rating` integer NOT NULL,
	PRIMARY KEY(`review_id`, `category`),
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "review_category_ratings_rating_check" CHECK(rating BETWEEN 1 AND 5),
	CONSTRAINT "review_category_ratings_category_check" CHECK(category IN ('food', 'service', 'atmosphere', 'expertise', 'organization', 'enjoyment', 'listening', 'explanation', 'next_steps', 'cleanliness', 'accuracy', 'check_in', 'communication', 'location', 'value'))
);
--> statement-breakpoint
INSERT INTO `__new_review_category_ratings`("review_id", "category", "rating") SELECT "review_id", "category", "rating" FROM `review_category_ratings`;--> statement-breakpoint
DROP TABLE `review_category_ratings`;--> statement-breakpoint
ALTER TABLE `__new_review_category_ratings` RENAME TO `review_category_ratings`;--> statement-breakpoint
ALTER TABLE `airbnb_sync_jobs` ADD COLUMN `review_sync` text;--> statement-breakpoint
ALTER TABLE `bookings` ADD COLUMN `guest_review_sending` integer;--> statement-breakpoint
ALTER TABLE `bookings` ADD COLUMN `channex_review_updated_at` text;--> statement-breakpoint
ALTER TABLE `reviews` ADD COLUMN `channex_updated_at` text;

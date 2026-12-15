CREATE TABLE `__new_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text,
	`location_id` text,
	`booking_id` text,
	`user_id` text,
	`product_id` text,
	`author_name` text,
	`rating` integer,
	`channex_review` text,
	`title` text,
	`content` text,
	`private_feedback` text,
	`google_review_id` text,
	`google_review_metadata` text,
	`owner_reply` text,
	`owner_reply_at` text,
	`helpful_count` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`source` text DEFAULT 'direct' NOT NULL,
	`entered_by_user_id` text,
	`collection_method` text,
	`original_review_date` text,
	`original_reference` text,
	`publication_authorized` integer DEFAULT 0 NOT NULL,
	`ip_hash` text,
	`user_agent` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`location_id`) REFERENCES `business_locations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`entered_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "reviews_instants_check" CHECK((owner_reply_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', owner_reply_at, '+0 days') IS owner_reply_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "reviews_google_review_metadata_check" CHECK(google_review_metadata IS NULL OR (json_valid(google_review_metadata) AND json_type(google_review_metadata) IS 'object')),
	CONSTRAINT "reviews_rating_check" CHECK((source = 'channex' AND rating IS NULL AND status = 'channel' AND channex_review IS NOT NULL AND booking_id IS NOT NULL AND organization_id IS NOT NULL AND original_reference IS NOT NULL)
	  OR (source <> 'channex' AND rating IS NOT NULL AND rating BETWEEN 1 AND 5 AND channex_review IS NULL)),
	CONSTRAINT "reviews_channex_review_check" CHECK(channex_review IS NULL OR (json_valid(channex_review) AND json_type(channex_review) IS 'object')),
	CONSTRAINT "reviews_product_scope_check" CHECK(product_id IS NULL OR organization_id IS NOT NULL),
	CONSTRAINT "reviews_owner_entered_provenance_check" CHECK(source != 'owner_entered' OR (organization_id IS NOT NULL AND location_id IS NULL AND entered_by_user_id IS NOT NULL AND collection_method IS NOT NULL AND publication_authorized = 1))
);
--> statement-breakpoint
INSERT INTO `__new_reviews`("id", "organization_id", "location_id", "booking_id", "user_id", "product_id", "author_name", "rating", "channex_review", "title", "content", "private_feedback", "google_review_id", "google_review_metadata", "owner_reply", "owner_reply_at", "helpful_count", "status", "source", "entered_by_user_id", "collection_method", "original_review_date", "original_reference", "publication_authorized", "ip_hash", "user_agent", "created_at", "updated_at") SELECT "id", "organization_id", "location_id", "booking_id", "user_id", "product_id", "author_name", "rating", NULL, "title", "content", "private_feedback", "google_review_id", "google_review_metadata", "owner_reply", "owner_reply_at", "helpful_count", "status", "source", "entered_by_user_id", "collection_method", "original_review_date", "original_reference", "publication_authorized", "ip_hash", "user_agent", "created_at", "updated_at" FROM `reviews`;--> statement-breakpoint
-- D1 enforces cascading foreign keys during migrations. Move the category
-- scores out of the referencing table before replacing its parent.
CREATE TABLE `__review_category_ratings` AS SELECT review_id, category, rating FROM review_category_ratings;--> statement-breakpoint
DROP TABLE `review_category_ratings`;--> statement-breakpoint
DROP TABLE `reviews`;--> statement-breakpoint
ALTER TABLE `__new_reviews` RENAME TO `reviews`;--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_google_review_scope_unique` ON `reviews` (`organization_id`,`location_id`,`google_review_id`);--> statement-breakpoint
CREATE INDEX `reviews_booking_idx` ON `reviews` (`booking_id`);--> statement-breakpoint
CREATE INDEX `reviews_org_user_idx` ON `reviews` (`organization_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `idx_reviews_location_status` ON `reviews` (`location_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_reviews_org_status` ON `reviews` (`status`,`created_at`) WHERE location_id IS NULL;--> statement-breakpoint
CREATE INDEX `idx_reviews_product_status_created` ON `reviews` (`product_id`,`status`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_channex_booking_unique` ON `reviews` (`booking_id`) WHERE source = 'channex';--> statement-breakpoint
CREATE INDEX `reviews_organization_id_idx` ON `reviews` (`organization_id`);
--> statement-breakpoint
CREATE TABLE `review_category_ratings` (
	`review_id` text NOT NULL,
	`category` text NOT NULL,
	`rating` integer NOT NULL,
	PRIMARY KEY(`review_id`, `category`),
	FOREIGN KEY (`review_id`) REFERENCES `reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "review_category_ratings_rating_check" CHECK(rating BETWEEN 1 AND 5),
	CONSTRAINT "review_category_ratings_category_check" CHECK(category IN ('food', 'service', 'atmosphere', 'expertise', 'organization', 'enjoyment', 'listening', 'explanation', 'next_steps', 'cleanliness', 'accuracy', 'check_in', 'communication'))
);
--> statement-breakpoint
INSERT INTO review_category_ratings (review_id, category, rating) SELECT review_id, category, rating FROM __review_category_ratings;--> statement-breakpoint
DROP TABLE __review_category_ratings;

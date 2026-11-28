CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`providerId` text NOT NULL,
	`userId` text NOT NULL,
	`accessToken` text,
	`refreshToken` text,
	`idToken` text,
	`accessTokenExpiresAt` integer,
	`refreshTokenExpiresAt` integer,
	`scope` text,
	`password` text,
	`createdAt` integer DEFAULT (unixepoch()) NOT NULL,
	`updatedAt` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_userId_idx` ON `account` (`userId`);--> statement-breakpoint
CREATE TABLE `activity_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`location_id` text,
	`actor_kind` text NOT NULL,
	`actor_user_id` text,
	`body` text,
	`event_name` text NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`dedupe_key` text NOT NULL,
	`occurred_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`location_id`) REFERENCES `business_locations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "activity_entries_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', occurred_at, '+0 days') IS occurred_at AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at),
	CONSTRAINT "activity_entries_payload_check" CHECK(json_valid(payload_json) AND json_type(payload_json) = 'object')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `activity_entries_dedupe_key_unique` ON `activity_entries` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `activity_entries_org_created_idx` ON `activity_entries` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `airbnb_sync_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`product_id` text,
	`action` text NOT NULL,
	`details` text,
	`own_home` integer DEFAULT 0 NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`requested_by` text,
	`last_error_code` text,
	`last_error` text,
	`completed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "airbnb_sync_jobs_action_check" CHECK(action IN ('sync', 'stop')),
	CONSTRAINT "airbnb_sync_jobs_state_check" CHECK(state IN ('pending', 'done', 'failed')),
	CONSTRAINT "airbnb_sync_jobs_error_check" CHECK(state <> 'failed' OR (last_error_code IS NOT NULL AND last_error IS NOT NULL)),
	CONSTRAINT "airbnb_sync_jobs_details_check" CHECK(details IS NULL OR (action = 'sync' AND json_valid(details) AND json_type(details) = 'object'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `airbnb_sync_jobs_listing_unique` ON `airbnb_sync_jobs` (`organization_id`,`listing_id`);--> statement-breakpoint
CREATE TABLE `analytics_events` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`organization_id` text,
	`location_id` text,
	`session_id` text,
	`visitor_id` text,
	`page_path` text,
	`duration_seconds` integer,
	`payload_json` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`received_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`location_id`) REFERENCES `business_locations`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "analytics_events_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (received_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', received_at, '+0 days') IS received_at)),
	CONSTRAINT "analytics_events_payload_check" CHECK(json_valid(payload_json) AND json_type(payload_json) IS 'object'),
	CONSTRAINT "analytics_events_shape_check" CHECK((kind = 'pageview' AND page_path IS NOT NULL) OR (kind IN ('conversion', 'interaction') AND organization_id IS NOT NULL AND duration_seconds IS NULL
    AND json_type(payload_json, '$.event_name') IS 'text' AND length(payload_json ->> '$.event_name') BETWEEN 1 AND 64
    AND (payload_json ->> '$.event_name') GLOB '[a-z]*' AND (payload_json ->> '$.event_name') NOT GLOB '*[^a-z0-9_]*'
    AND json_type(payload_json, '$.stage') IS 'text' AND (payload_json ->> '$.stage') IN ('schedule_navigation', 'external_booking_handoff', 'submitted', 'external_handoff', 'completed', 'viewed', 'started', 'occurred')
    AND ((session_id IS NULL) = (visitor_id IS NULL))
    AND ((json_type(payload_json, '$.attribution.source') IS 'text' AND json_type(payload_json, '$.attribution.medium') IS 'text' AND json_type(payload_json, '$.attributed_at') IS 'text')
      OR (json_type(payload_json, '$.attribution') IS 'null' AND json_type(payload_json, '$.attributed_at') IS 'null'))))
);
--> statement-breakpoint
CREATE INDEX `analytics_events_org_kind_created_idx` ON `analytics_events` (`organization_id`,`kind`,`created_at`);--> statement-breakpoint
CREATE INDEX `analytics_events_org_received_idx` ON `analytics_events` (`organization_id`,`received_at`);--> statement-breakpoint
CREATE INDEX `analytics_events_org_session_idx` ON `analytics_events` (`organization_id`,`kind`,`session_id`);--> statement-breakpoint
CREATE INDEX `analytics_events_org_visitor_idx` ON `analytics_events` (`organization_id`,`kind`,`visitor_id`);--> statement-breakpoint
CREATE INDEX `analytics_events_conversion_name_idx` ON `analytics_events` (`kind`,(payload_json ->> '$.event_name'),`created_at`);--> statement-breakpoint
CREATE INDEX `analytics_events_conversion_entity_idx` ON `analytics_events` (`organization_id`,(payload_json ->> '$.entity_type'),(payload_json ->> '$.entity_id')) WHERE kind IN ('conversion', 'interaction');--> statement-breakpoint
CREATE UNIQUE INDEX `analytics_events_conversion_entity_unique` ON `analytics_events` (`organization_id`,(payload_json ->> '$.event_name'),(payload_json ->> '$.entity_type'),(payload_json ->> '$.entity_id')) WHERE kind = 'conversion' AND (payload_json ->> '$.entity_type') IS NOT NULL AND (payload_json ->> '$.entity_id') IS NOT NULL AND (payload_json ->> '$.event_name') IN ('contact_submit', 'reservation_submit', 'booking_submit', 'sign_up', 'onboarding_complete', 'purchase', 'refund', 'payment_paid', 'payment_refunded', 'booking_confirmed', 'booking_declined', 'booking_cancelled', 'booking_change_accepted', 'booking_change_declined');--> statement-breakpoint
CREATE TABLE `analytics_summaries` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`organization_id` text NOT NULL,
	`date` text NOT NULL,
	`key` text NOT NULL,
	`payload_json` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "analytics_summaries_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "analytics_summaries_payload_check" CHECK(json_valid(payload_json) AND json_type(payload_json) IS 'object'),
	CONSTRAINT "analytics_summaries_scope_check" CHECK((kind = 'session' AND date = ''
    AND json_type(payload_json, '$.visitor_id') IS 'text' AND json_type(payload_json, '$.started_at') IS 'text'
    AND json_type(payload_json, '$.last_seen_at') IS 'text' AND json_type(payload_json, '$.landing_path') IS 'text'
    AND json_type(payload_json, '$.attribution.source') IS 'text' AND json_type(payload_json, '$.attribution.medium') IS 'text'
    AND json_type(payload_json, '$.duration_seconds') IS 'integer' AND (payload_json ->> '$.duration_seconds') >= 0)
    OR (kind != 'session' AND date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      AND json_type(payload_json, '$.page_views') IS 'integer' AND (payload_json ->> '$.page_views') >= 0)),
	CONSTRAINT "analytics_summaries_day_metrics_check" CHECK(kind != 'organization_day' OR key = ''),
	CONSTRAINT "analytics_summaries_dimension_key_check" CHECK(kind != 'dimension_day' OR (json_valid(key) AND json_type(key) IS 'array' AND json_array_length(key) = 3
    AND json_type(key, '$[0]') IS 'text' AND (key ->> '$[0]') IN ('country', 'city', 'device', 'referrer', 'visit_source', 'product', 'interaction')
    AND json_type(key, '$[1]') IS 'text' AND json_type(key, '$[2]') IS 'text'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `analytics_summaries_grain_unique` ON `analytics_summaries` (`organization_id`,`kind`,`date`,`key`);--> statement-breakpoint
CREATE INDEX `analytics_summaries_session_started_idx` ON `analytics_summaries` (`organization_id`,(payload_json ->> '$.started_at')) WHERE kind = 'session';--> statement-breakpoint
CREATE INDEX `analytics_summaries_session_seen_idx` ON `analytics_summaries` (`organization_id`,(payload_json ->> '$.last_seen_at')) WHERE kind = 'session';--> statement-breakpoint
CREATE INDEX `analytics_summaries_session_visitor_idx` ON `analytics_summaries` (`organization_id`,(payload_json ->> '$.visitor_id'),(payload_json ->> '$.started_at')) WHERE kind = 'session';--> statement-breakpoint
CREATE TABLE `article_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`collection` text NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`description` text,
	`parent_id` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_id`) REFERENCES `article_categories`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "article_categories_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "article_categories_collection_check" CHECK(collection IN ('blog', 'docs')),
	CONSTRAINT "article_categories_name_not_blank_check" CHECK(trim(name) <> ''),
	CONSTRAINT "article_categories_slug_check" CHECK(slug <> '' AND slug = lower(slug) AND slug NOT GLOB '*[^a-z0-9-]*' AND slug NOT LIKE '-%' AND slug NOT LIKE '%-' AND slug NOT LIKE '%--%'),
	CONSTRAINT "article_categories_sort_order_check" CHECK(sort_order >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `article_categories_slug_unique` ON `article_categories` (`organization_id`,`collection`,`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `article_categories_name_unique` ON `article_categories` (`organization_id`,`collection`,lower("name"));--> statement-breakpoint
CREATE INDEX `article_categories_org_sort_idx` ON `article_categories` (`organization_id`,`collection`,`sort_order`);--> statement-breakpoint
CREATE INDEX `article_categories_parent_idx` ON `article_categories` (`parent_id`,`sort_order`);--> statement-breakpoint
CREATE UNIQUE INDEX `article_categories_org_id_unique` ON `article_categories` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `article_category_articles` (
	`article_id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`category_id` text NOT NULL,
	`article_row_role` text DEFAULT 'root' NOT NULL,
	`article_kind` text DEFAULT 'article' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`category_id`) REFERENCES `article_categories`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`article_id`,`article_row_role`,`article_kind`) REFERENCES `content_documents`(`organization_id`,`id`,`row_role`,`kind`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "article_category_articles_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "article_category_articles_constants_check" CHECK(article_row_role = 'root' AND article_kind = 'article')
);
--> statement-breakpoint
CREATE INDEX `article_category_articles_category_idx` ON `article_category_articles` (`category_id`);--> statement-breakpoint
CREATE TABLE `bookings` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text,
	`product_id` text NOT NULL,
	`product_variant_id` text NOT NULL,
	`product_session_id` text,
	`location_id` text,
	`starts_at` text NOT NULL,
	`ends_at` text NOT NULL,
	`actual_check_out_date` text,
	`timezone` text NOT NULL,
	`party_size` integer NOT NULL,
	`adults` integer,
	`children` integer,
	`infants` integer,
	`party_size_is_minimum` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'confirmed' NOT NULL,
	`cancelled_at` text,
	`cancellation_reason` text,
	`answers` text DEFAULT '[]' NOT NULL,
	`private_notes` text,
	`policy_json` text NOT NULL,
	`total_minor` integer,
	`currency` text,
	`deposit_minor` integer,
	`idempotency_key` text,
	`version` integer DEFAULT 1 NOT NULL,
	`channel` text DEFAULT 'direct' NOT NULL,
	`owner` text DEFAULT 'app' NOT NULL,
	`provider` text,
	`external_booking_id` text,
	`channel_booking_id` text,
	`revision_id` text,
	`provider_updated_at` text,
	`overbooked` integer DEFAULT 0 NOT NULL,
	`booked_product_id` text,
	`channel_listing_id` text,
	`website_source` text,
	`received_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`product_id`,`product_session_id`) REFERENCES `product_sessions`(`organization_id`,`product_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`product_id`,`product_variant_id`) REFERENCES `product_variants`(`organization_id`,`product_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`booked_product_id`) REFERENCES `product_stay_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "bookings_policy_check" CHECK(json_valid(policy_json) AND json_type(policy_json) = 'object'),
	CONSTRAINT "bookings_answers_check" CHECK(json_valid(answers) AND json_type(answers) = 'array'),
	CONSTRAINT "bookings_status_check" CHECK(status IN ('pending', 'confirmed', 'cancelled') AND (status = 'cancelled' OR cancelled_at IS NULL)),
	CONSTRAINT "bookings_instants_check" CHECK((cancelled_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', cancelled_at, '+0 days') IS cancelled_at) AND (received_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', received_at, '+0 days') IS received_at) AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at),
	CONSTRAINT "bookings_window_check" CHECK((strftime('%Y-%m-%dT%H:%M:%fZ', starts_at, '+0 days') IS starts_at OR (product_session_id IS NULL AND date(starts_at, '+0 days') IS starts_at))
		AND (strftime('%Y-%m-%dT%H:%M:%fZ', ends_at, '+0 days') IS ends_at OR (product_session_id IS NULL AND date(ends_at, '+0 days') IS ends_at))
		AND (length(starts_at) = 10 OR length(ends_at) = 10 OR ends_at > starts_at) AND substr(ends_at, 1, 10) >= substr(starts_at, 1, 10)
		AND timezone <> '' AND timezone NOT GLOB '*[^A-Za-z0-9/_+-]*'),
	CONSTRAINT "bookings_party_size_check" CHECK(party_size > 0 AND party_size_is_minimum IN (0, 1)
		AND ((adults IS NULL AND children IS NULL AND infants IS NULL) OR (adults >= 1 AND children >= 0 AND infants >= 0 AND adults + children = party_size))),
	CONSTRAINT "bookings_money_check" CHECK((total_minor IS NULL) = (currency IS NULL) AND (total_minor IS NULL OR (total_minor >= 0 AND length(currency) = 3 AND currency = upper(currency))) AND (product_session_id IS NOT NULL OR total_minor IS NOT NULL)),
	CONSTRAINT "bookings_channel_check" CHECK(channel IN ('airbnb', 'vrbo', 'booking_com', 'direct') AND (provider IS NULL OR provider = 'channex')),
	CONSTRAINT "bookings_owner_check" CHECK(owner IN ('app', 'channel') AND (owner = 'channel') = (provider IS NOT NULL AND external_booking_id IS NOT NULL)),
	CONSTRAINT "bookings_overbooked_check" CHECK(overbooked IN (0, 1) AND (overbooked = 0 OR owner = 'channel')),
	CONSTRAINT "bookings_booked_product_check" CHECK(booked_product_id IS NULL OR (booked_product_id <> product_id AND product_session_id IS NULL)),
	CONSTRAINT "bookings_version_check" CHECK(version >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bookings_idempotency_unique` ON `bookings` (`organization_id`,`idempotency_key`) WHERE idempotency_key IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `bookings_provider_booking_unique` ON `bookings` (`provider`,`external_booking_id`) WHERE external_booking_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `bookings_channel_reservation_unique` ON `bookings` (`organization_id`,`channel`,`channel_booking_id`) WHERE channel_booking_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `bookings_session_status_idx` ON `bookings` (`product_session_id`,`status`);--> statement-breakpoint
CREATE INDEX `bookings_org_starts_idx` ON `bookings` (`organization_id`,`starts_at`,`status`);--> statement-breakpoint
CREATE INDEX `bookings_product_window_idx` ON `bookings` (`product_id`,`starts_at`,`ends_at`);--> statement-breakpoint
CREATE INDEX `bookings_org_created_idx` ON `bookings` (`created_at`);--> statement-breakpoint
CREATE INDEX `bookings_org_user_idx` ON `bookings` (`organization_id`,`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bookings_org_id_unique` ON `bookings` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `bookings_org_product_id_unique` ON `bookings` (`organization_id`,`product_id`,`id`);--> statement-breakpoint
CREATE TABLE `broadcasts` (
	`id` text PRIMARY KEY NOT NULL,
	`content_document_id` text NOT NULL,
	`category` text NOT NULL,
	`provider_broadcast_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`content_document_id`) REFERENCES `content_documents`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "broadcasts_category_check" CHECK(category IN ('account_security', 'reservations_bookings', 'messages', 'tasks', 'reviews', 'review_requests', 'organization_and_billing', 'product_news')),
	CONSTRAINT "broadcasts_created_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `broadcasts_content_document_id_unique` ON `broadcasts` (`content_document_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `broadcasts_provider_broadcast_id_unique` ON `broadcasts` (`provider_broadcast_id`) WHERE provider_broadcast_id IS NOT NULL;--> statement-breakpoint
CREATE TABLE `business_locations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`address` text,
	`stay_map_sharing` text DEFAULT 'general' NOT NULL,
	`phone` text,
	`website_url` text,
	`maps_url` text,
	`latitude` real,
	`longitude` real,
	`opening_hours` text,
	`categories` text,
	`rating` real,
	`review_count` integer,
	`status` text DEFAULT 'active' NOT NULL,
	`last_synced_at` text,
	`description` text,
	`short_description` text,
	`special_hours` text,
	`price_level` text,
	`email` text,
	`google_place_id` text,
	`google_review_url` text,
	`pickup_enabled` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`timezone` text NOT NULL,
	`seo_title` text,
	`seo_description` text,
	`canonical_url` text,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "business_locations_instants_check" CHECK((last_synced_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', last_synced_at, '+0 days') IS last_synced_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "business_locations_address_check" CHECK(address IS NULL OR (json_valid(address) AND json_type(address) IS 'object' AND json_type(address, '$.regionCode') IS 'text' AND trim(address ->> '$.regionCode') <> '' AND json_type(address, '$.addressLines') IS 'array' AND json_array_length(address, '$.addressLines') > 0 AND (json_type(address, '$.languageCode') IS NULL OR json_type(address, '$.languageCode') IS 'text') AND (json_type(address, '$.locality') IS NULL OR json_type(address, '$.locality') IS 'text') AND (json_type(address, '$.sublocality') IS NULL OR json_type(address, '$.sublocality') IS 'text') AND (json_type(address, '$.administrativeArea') IS NULL OR json_type(address, '$.administrativeArea') IS 'text') AND (json_type(address, '$.postalCode') IS NULL OR json_type(address, '$.postalCode') IS 'text'))),
	CONSTRAINT "business_locations_categories_check" CHECK(categories IS NULL OR (json_valid(categories) AND json_type(categories) IS 'array')),
	CONSTRAINT "business_locations_opening_hours_check" CHECK(opening_hours IS NULL OR (json_valid(opening_hours) AND json_type(opening_hours) IS 'object' AND json_type(opening_hours, '$.periods') IS 'array')),
	CONSTRAINT "business_locations_special_hours_check" CHECK(special_hours IS NULL OR (json_valid(special_hours) AND json_type(special_hours) IS 'array')),
	CONSTRAINT "business_locations_timezone_check" CHECK(timezone <> '' AND timezone NOT GLOB '*[^A-Za-z0-9/_+-]*'),
	CONSTRAINT "business_locations_stay_map_sharing_check" CHECK(stay_map_sharing IN ('general', 'specific'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `business_locations_organization_id_slug_unique` ON `business_locations` (`organization_id`,`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `business_locations_organization_id_id_unique` ON `business_locations` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `channel_night_pushes` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`provider` text NOT NULL,
	`date` text NOT NULL,
	`state` text NOT NULL,
	`detail` text,
	`sent_json` text,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`product_id`, `provider`, `date`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`,`provider`) REFERENCES `product_channel_mappings`(`product_id`,`provider`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "channel_night_pushes_provider_check" CHECK(provider = 'channex'),
	CONSTRAINT "channel_night_pushes_state_check" CHECK(state IN ('pending', 'pushed', 'needs_review')),
	CONSTRAINT "channel_night_pushes_detail_check" CHECK(state <> 'needs_review' OR detail IS NOT NULL),
	CONSTRAINT "channel_night_pushes_date_check" CHECK(date(date) IS date),
	CONSTRAINT "channel_night_pushes_updated_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE INDEX `channel_night_pushes_state_idx` ON `channel_night_pushes` (`organization_id`,`state`);--> statement-breakpoint
CREATE TABLE `channel_sync_log` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text,
	`product_id` text,
	`provider` text NOT NULL,
	`direction` text NOT NULL,
	`kind` text NOT NULL,
	`external_id` text NOT NULL,
	`status` text NOT NULL,
	`detail` text,
	`task_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "channel_sync_log_provider_check" CHECK(provider IN ('channex', 'google_calendar')),
	CONSTRAINT "channel_sync_log_direction_check" CHECK(direction IN ('inbound', 'outbound')),
	CONSTRAINT "channel_sync_log_kind_check" CHECK(kind IN ('booking_revision', 'availability', 'restrictions', 'calendar_event')),
	CONSTRAINT "channel_sync_log_status_check" CHECK(status IN ('applied', 'acknowledged', 'ignored_disconnected', 'failed', 'needs_review', 'pushed')),
	CONSTRAINT "channel_sync_log_failed_check" CHECK(status NOT IN ('failed', 'needs_review') OR detail IS NOT NULL),
	CONSTRAINT "channel_sync_log_created_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at)
);
--> statement-breakpoint
CREATE INDEX `channel_sync_log_external_idx` ON `channel_sync_log` (`provider`,`kind`,`external_id`);--> statement-breakpoint
CREATE INDEX `channel_sync_log_product_idx` ON `channel_sync_log` (`product_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `channel_sync_log_org_idx` ON `channel_sync_log` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `channel_threads` (
	`provider` text NOT NULL,
	`external_thread_id` text NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`external_booking_id` text,
	`provider_updated_at` text NOT NULL,
	`moved_from_thread_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`provider`, `external_thread_id`),
	FOREIGN KEY (`organization_id`,`conversation_id`) REFERENCES `conversations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `product_stay_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`,`provider`) REFERENCES `product_channel_mappings`(`product_id`,`provider`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "channel_threads_provider_check" CHECK(provider = 'channex'),
	CONSTRAINT "channel_threads_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_threads_conversation_unique` ON `channel_threads` (`conversation_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_threads_booking_unique` ON `channel_threads` (`provider`,`external_booking_id`) WHERE external_booking_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `channel_threads_org_idx` ON `channel_threads` (`organization_id`);--> statement-breakpoint
CREATE INDEX `channel_threads_org_product_idx` ON `channel_threads` (`organization_id`,`product_id`);--> statement-breakpoint
CREATE TABLE `channex_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`status` text NOT NULL,
	`setup_property_id` text,
	`state_hash` text,
	`authorization_url` text,
	`authorization_user_id` text,
	`authorization_title` text,
	`authorization_expires_at` text,
	`channel_id` text,
	`connected_at` text,
	`disconnect_error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`authorization_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "channex_connections_status_check" CHECK(status IN ('not_connected', 'authorizing', 'connected', 'disconnecting')),
	CONSTRAINT "channex_connections_connected_check" CHECK(status <> 'connected' OR (channel_id IS NOT NULL AND connected_at IS NOT NULL)),
	CONSTRAINT "channex_connections_authorizing_check" CHECK(status <> 'authorizing' OR (authorization_url IS NOT NULL AND state_hash IS NOT NULL AND authorization_expires_at IS NOT NULL AND authorization_title IS NOT NULL)),
	CONSTRAINT "channex_connections_instants_check" CHECK((authorization_expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', authorization_expires_at, '+0 days') IS authorization_expires_at) AND (connected_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', connected_at, '+0 days') IS connected_at) AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE INDEX `channex_connections_org_idx` ON `channex_connections` (`organization_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channex_connections_signup_unique` ON `channex_connections` (`organization_id`) WHERE channel_id IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `channex_connections_channel_unique` ON `channex_connections` (`channel_id`) WHERE channel_id IS NOT NULL;--> statement-breakpoint
CREATE TABLE `channex_groups` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channex_groups_group_id_unique` ON `channex_groups` (`group_id`);--> statement-breakpoint
CREATE TABLE `collection_products` (
	`organization_id` text NOT NULL,
	`collection_id` text NOT NULL,
	`product_id` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	PRIMARY KEY(`collection_id`, `product_id`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`collection_id`) REFERENCES `collections`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "collection_products_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "collection_products_sort_order_check" CHECK(sort_order >= 0)
);
--> statement-breakpoint
CREATE INDEX `collection_products_order_idx` ON `collection_products` (`collection_id`,`sort_order`,`product_id`);--> statement-breakpoint
CREATE INDEX `collection_products_product_idx` ON `collection_products` (`product_id`);--> statement-breakpoint
CREATE TABLE `collections` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`location_id` text,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`description` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "collections_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "collections_name_not_blank_check" CHECK(trim(name) <> ''),
	CONSTRAINT "collections_slug_check" CHECK(slug <> '' AND slug = lower(slug) AND slug NOT GLOB '*[^a-z0-9-]*' AND slug NOT LIKE '-%' AND slug NOT LIKE '%-' AND slug NOT LIKE '%--%'),
	CONSTRAINT "collections_sort_order_check" CHECK(sort_order >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `collections_org_slug_unique` ON `collections` (`organization_id`,`slug`) WHERE location_id IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `collections_location_slug_unique` ON `collections` (`organization_id`,`location_id`,`slug`) WHERE location_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `collections_org_sort_idx` ON `collections` (`organization_id`,`location_id`,`sort_order`);--> statement-breakpoint
CREATE UNIQUE INDEX `collections_org_id_unique` ON `collections` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `content_blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`source_block_id` text,
	`document_id` text NOT NULL,
	`parent_block_id` text,
	`type` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`level` integer,
	`data_json` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `content_documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_block_id`) REFERENCES `content_blocks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`,`parent_block_id`) REFERENCES `content_blocks`(`document_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "content_blocks_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "content_blocks_source_check" CHECK(source_block_id IS NULL OR source_block_id <> id),
	CONSTRAINT "content_blocks_data_json_check" CHECK(json_valid(data_json) AND json_type(data_json) IS 'object'),
	CONSTRAINT "content_blocks_parent_check" CHECK(parent_block_id IS NULL OR parent_block_id <> id),
	CONSTRAINT "content_blocks_position_check" CHECK(position >= 0),
	CONSTRAINT "content_blocks_level_check" CHECK(level IS NULL OR level BETWEEN 1 AND 6)
);
--> statement-breakpoint
CREATE INDEX `content_blocks_document_position_idx` ON `content_blocks` (`document_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `content_blocks_document_source_unique` ON `content_blocks` (`document_id`,`source_block_id`) WHERE source_block_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `content_blocks_parent_idx` ON `content_blocks` (`parent_block_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `content_blocks_document_id_unique` ON `content_blocks` (`document_id`,`id`);--> statement-breakpoint
CREATE TABLE `content_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`kind` text NOT NULL,
	`row_role` text NOT NULL,
	`root_id` text,
	`resource_type` text,
	`resource_id` text,
	`root_role` text,
	`locale` text,
	`location_id` text,
	`product_id` text,
	`scope_path` text,
	`title` text,
	`slug` text,
	`path` text,
	`summary` text,
	`status` text,
	`visibility` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`source` text,
	`author_id` text,
	`created_by` text,
	`updated_by` text,
	`published_at` text,
	`first_published_at` text,
	`seo_keywords` text,
	`metadata_json` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`location_id`) REFERENCES `business_locations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`root_id`,`root_role`,`kind`) REFERENCES `content_documents`(`organization_id`,`id`,`row_role`,`kind`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`locale`,`row_role`) REFERENCES `organization_locales`(`organization_id`,`locale`,`document_role`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "content_documents_instants_check" CHECK((published_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', published_at, '+0 days') IS published_at) AND (first_published_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', first_published_at, '+0 days') IS first_published_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "content_documents_metadata_check" CHECK(json_valid(metadata_json) AND json_type(metadata_json) IS 'object'),
	CONSTRAINT "content_documents_role_check" CHECK((row_role = 'root' AND root_id IS NULL AND root_role IS NULL AND locale IS NOT NULL) OR (row_role = 'representation' AND ((kind = 'resource' AND root_id IS NULL AND root_role IS NULL) OR (kind <> 'resource' AND root_id IS NOT NULL AND root_id <> id AND root_role = 'root')) AND locale IS NOT NULL AND product_id IS NULL AND location_id IS NULL AND scope_path IS NULL AND status IS NULL AND visibility IS NULL AND source IS NULL AND author_id IS NULL AND published_at IS NULL AND first_published_at IS NULL)),
	CONSTRAINT "content_documents_resource_check" CHECK((kind = 'resource' AND row_role = 'representation' AND resource_type IS NOT NULL AND resource_id IS NOT NULL
	  AND created_by IS NOT NULL AND updated_by IS NOT NULL AND title IS NULL AND slug IS NULL AND summary IS NULL
	  AND (path IS NULL OR (path LIKE '/' || locale || '/%' AND path NOT LIKE '%?%' AND path NOT LIKE '%#%' AND path NOT LIKE '%//%')))
	  OR (kind <> 'resource' AND resource_type IS NULL AND resource_id IS NULL)),
	CONSTRAINT "content_documents_path_check" CHECK(path IS NULL OR (path LIKE '/%' AND path NOT LIKE '//%')),
	CONSTRAINT "content_documents_page_copy_check" CHECK(kind <> 'page' OR (path IS NOT NULL AND title IS NOT NULL)),
	CONSTRAINT "content_documents_qa_scope_check" CHECK(kind <> 'qa' OR row_role <> 'root' OR ((location_id IS NULL OR scope_path IS NULL) AND (scope_path IS NULL OR scope_path LIKE '/%'))),
	CONSTRAINT "content_documents_article_visibility_check" CHECK(kind NOT IN ('article','social_post') OR row_role <> 'root' OR (visibility IN ('listed','unlisted')) IS 1),
	CONSTRAINT "content_documents_qa_state_check" CHECK(kind <> 'qa' OR row_role <> 'root' OR ((status IN ('published','hidden')) IS 1 AND (source IN ('manual','import','template')) IS 1)),
	CONSTRAINT "content_documents_publication_check" CHECK(row_role <> 'root' OR kind NOT IN ('article', 'social_post') OR (status IN ('draft','published')) IS 1),
	CONSTRAINT "content_documents_social_lifecycle_check" CHECK(kind <> 'social_post' OR row_role <> 'root' OR ((status = 'draft' AND published_at IS NULL) OR (status = 'published' AND published_at IS NOT NULL))),
	CONSTRAINT "content_documents_article_lifecycle_check" CHECK(kind <> 'article' OR row_role <> 'root' OR status <> 'published' OR published_at IS NOT NULL),
	CONSTRAINT "content_documents_copy_required_check" CHECK(row_role <> 'root' OR ((kind NOT IN ('page','article','qa') OR title IS NOT NULL) AND (kind NOT IN ('article','social_post') OR slug IS NOT NULL)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `content_documents_product_root_unique` ON `content_documents` (`organization_id`,`product_id`) WHERE row_role = 'root' AND product_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `content_documents_resource_idx` ON `content_documents` (`resource_type`,`resource_id`);--> statement-breakpoint
CREATE INDEX `content_documents_org_locale_resource_idx` ON `content_documents` (`organization_id`,`locale`,`resource_type`);--> statement-breakpoint
CREATE UNIQUE INDEX `content_documents_root_locale_unique` ON `content_documents` (`root_id`,`locale`) WHERE row_role = 'representation';--> statement-breakpoint
CREATE UNIQUE INDEX `content_documents_route_unique` ON `content_documents` (`organization_id`,`locale`,`path`) WHERE row_role IN ('root','representation') AND path IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `content_documents_slug_unique` ON `content_documents` (`organization_id`,`kind`,`locale`,`slug`) WHERE row_role IN ('root','representation') AND slug IS NOT NULL;--> statement-breakpoint
CREATE INDEX `content_documents_org_kind_status_idx` ON `content_documents` (`kind`,`row_role`,`status`,`sort_order`);--> statement-breakpoint
CREATE INDEX `content_documents_location_kind_status_idx` ON `content_documents` (`location_id`,`kind`,`row_role`,`status`,`sort_order`);--> statement-breakpoint
CREATE UNIQUE INDEX `content_documents_scope_role_unique` ON `content_documents` (`organization_id`,`id`,`row_role`,`kind`);--> statement-breakpoint
CREATE UNIQUE INDEX `content_documents_resource_locale_unique` ON `content_documents` (`organization_id`,`resource_type`,`resource_id`,`locale`);--> statement-breakpoint
CREATE TABLE `content_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`reporter_user_id` text,
	`subject` text NOT NULL,
	`conversation_id` text,
	`message_id` text,
	`author_user_id` text,
	`reason` text NOT NULL,
	`excerpt` text NOT NULL,
	`blocked` integer NOT NULL,
	`status` text NOT NULL,
	`resolved_by_user_id` text,
	`resolved_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reporter_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`author_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`resolved_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "content_reports_subject_check" CHECK((subject = 'conversation' AND message_id IS NULL) OR (subject = 'message' AND conversation_id IS NULL AND blocked = 0)),
	CONSTRAINT "content_reports_reason_check" CHECK(length(reason) BETWEEN 1 AND 1000 AND reason = trim(reason)),
	CONSTRAINT "content_reports_resolution_check" CHECK((status = 'open') = (resolved_at IS NULL)),
	CONSTRAINT "content_reports_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND (resolved_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', resolved_at, '+0 days') IS resolved_at))
);
--> statement-breakpoint
CREATE INDEX `content_reports_status_created_idx` ON `content_reports` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `content_reports_conversation_idx` ON `content_reports` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `content_reports_message_idx` ON `content_reports` (`message_id`);--> statement-breakpoint
CREATE TABLE `conversation_guest_invites` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`email` text NOT NULL,
	`token_hash` text NOT NULL,
	`inviter_id` text NOT NULL,
	`expires_at` text NOT NULL,
	`accepted_at` text,
	`accepted_user_id` text,
	FOREIGN KEY (`inviter_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`accepted_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`conversation_id`) REFERENCES `conversations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversation_guest_invites_token_hash_unique` ON `conversation_guest_invites` (`token_hash`);--> statement-breakpoint
CREATE INDEX `conversation_guest_invites_conversation_idx` ON `conversation_guest_invites` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `conversation_participants` (
	`conversation_id` text NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text,
	`host_listing_id` text,
	`last_read_message_id` text,
	`archived_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`conversation_id`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`host_listing_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`last_read_message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`conversation_id`) REFERENCES `conversations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "conversation_participants_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND (archived_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', archived_at, '+0 days') IS archived_at))
);
--> statement-breakpoint
CREATE INDEX `conversation_participants_user_idx` ON `conversation_participants` (`user_id`,`organization_id`);--> statement-breakpoint
CREATE TABLE `conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`kind` text NOT NULL,
	`location_id` text,
	`booking_id` text,
	`product_session_id` text,
	`user_id` text,
	`name` text,
	`is_group` integer DEFAULT 0 NOT NULL,
	`participants_key` text,
	`created_by_user_id` text,
	`blocked_at` text,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`last_message_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`product_session_id`) REFERENCES `product_sessions`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "conversations_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', last_message_at, '+0 days') IS last_message_at AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND (blocked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', blocked_at, '+0 days') IS blocked_at)),
	CONSTRAINT "conversations_payload_check" CHECK(json_valid(payload_json) AND json_type(payload_json) = 'object'),
	CONSTRAINT "conversations_kind_check" CHECK((kind = 'team' AND user_id IS NULL AND blocked_at IS NULL AND payload_json = '{}' AND participants_key IS NOT NULL AND product_session_id IS NULL)
		OR (kind IN ('contact', 'booking') AND name IS NULL AND is_group = 0 AND participants_key IS NULL AND created_by_user_id IS NULL AND product_session_id IS NULL)
		OR (kind = 'session' AND product_session_id IS NOT NULL AND booking_id IS NULL AND user_id IS NULL AND name IS NULL AND is_group = 1
			AND participants_key IS NULL AND created_by_user_id IS NULL AND blocked_at IS NULL AND payload_json = '{}')),
	CONSTRAINT "conversations_contact_check" CHECK(kind <> 'contact' OR booking_id IS NULL),
	CONSTRAINT "conversations_guest_payload_check" CHECK(kind IN ('team', 'session') OR (
    (json_type(payload_json, '$.participant') IS NULL AND json_type(payload_json, '$.guest.name') IS 'text'
      AND (json_type(payload_json, '$.guest.email') IS 'text' OR json_type(payload_json, '$.guest.email') IS 'null')
      AND (json_type(payload_json, '$.guest.phone') IS 'text' OR json_type(payload_json, '$.guest.phone') IS 'null')
      AND (kind = 'booking' OR json_type(payload_json, '$.guest.email') IS 'text' OR json_type(payload_json, '$.guest.phone') IS 'text'))
    OR (kind = 'booking' AND json_type(payload_json, '$.participant') IS 'object'
      AND json_extract(payload_json, '$.participant.kind') IS 'channel'
      AND json_type(payload_json, '$.participant.title') IS 'text' AND trim(json_extract(payload_json, '$.participant.title')) <> ''
      AND json_type(payload_json, '$.guest') IS 'object'
      AND (json_type(payload_json, '$.guest.name') IS 'text' OR json_type(payload_json, '$.guest.name') IS 'null')
      AND (json_type(payload_json, '$.guest.email') IS 'text' OR json_type(payload_json, '$.guest.email') IS 'null')
      AND (json_type(payload_json, '$.guest.phone') IS 'text' OR json_type(payload_json, '$.guest.phone') IS 'null'))
  )),
	CONSTRAINT "conversations_team_name_check" CHECK(name IS NULL OR (length(trim(name)) BETWEEN 1 AND 100 AND name = trim(name)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_scope_id_unique` ON `conversations` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_guest_booking_unique` ON `conversations` (`booking_id`) WHERE kind = 'booking' AND booking_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_session_unique` ON `conversations` (`organization_id`,`product_session_id`) WHERE kind = 'session';--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_participants_unique` ON `conversations` (`organization_id`,`participants_key`) WHERE participants_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX `conversations_org_activity_idx` ON `conversations` (`organization_id`,`last_message_at`);--> statement-breakpoint
CREATE INDEX `conversations_org_location_idx` ON `conversations` (`organization_id`,`location_id`);--> statement-breakpoint
CREATE INDEX `conversations_org_booking_idx` ON `conversations` (`organization_id`,`booking_id`);--> statement-breakpoint
CREATE INDEX `conversations_org_user_idx` ON `conversations` (`organization_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `conversations_user_activity_idx` ON `conversations` (`user_id`,`last_message_at`);--> statement-breakpoint
CREATE INDEX `conversations_guest_email_idx` ON `conversations` (lower(payload_json ->> '$.guest.email'));--> statement-breakpoint
CREATE TABLE `device_tokens` (
	`token` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`user_id` text NOT NULL,
	`session_id` text NOT NULL,
	`environment` text,
	`p256dh` text,
	`auth` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "device_tokens_kind_check" CHECK(((kind = 'apns' AND length(token) > 0 AND length(token) % 2 = 0 AND token NOT GLOB '*[^0123456789abcdef]*' AND environment IN ('sandbox', 'production') AND p256dh IS NULL AND auth IS NULL) OR (kind = 'web' AND token LIKE 'https://%' AND environment IS NULL AND length(p256dh) > 0 AND length(auth) > 0)) IS TRUE),
	CONSTRAINT "device_tokens_created_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at),
	CONSTRAINT "device_tokens_updated_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE INDEX `device_tokens_user_idx` ON `device_tokens` (`user_id`);--> statement-breakpoint
CREATE INDEX `device_tokens_session_idx` ON `device_tokens` (`session_id`);--> statement-breakpoint
CREATE TABLE `google_calendar_cleanup_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`account_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`event_id` text NOT NULL,
	`state` text DEFAULT 'pending' NOT NULL,
	`last_error` text,
	`completed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "google_calendar_cleanup_state_check" CHECK(state IN ('pending', 'error', 'deleted'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `google_calendar_cleanup_provider_unique` ON `google_calendar_cleanup_jobs` (`calendar_id`,`event_id`);--> statement-breakpoint
CREATE TABLE `google_calendar_event_links` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`integration_revision` text NOT NULL,
	`account_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`event_id` text NOT NULL,
	`booking_id` text NOT NULL,
	`request_id` text,
	`booking_revision` text NOT NULL,
	`synced_revision` text,
	`state` text DEFAULT 'pending' NOT NULL,
	`last_error` text,
	`last_synced_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "google_calendar_state_check" CHECK(state IN ('pending', 'synced', 'cleanup', 'deleted', 'error'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `google_calendar_subject_unique` ON `google_calendar_event_links` (`organization_id`,`integration_revision`,`booking_id`) WHERE state <> 'deleted';--> statement-breakpoint
CREATE UNIQUE INDEX `google_calendar_provider_unique` ON `google_calendar_event_links` (`calendar_id`,`event_id`);--> statement-breakpoint
CREATE TABLE `guest_thread_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text,
	`activity_entry_id` text,
	`task_id` text,
	`channel` text NOT NULL,
	`provider` text NOT NULL,
	`purpose` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`provider_message_id` text,
	`email_json` text,
	`email_message_id` text,
	`error` text,
	`non_delivery_confirmed` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`activity_entry_id`) REFERENCES `activity_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "guest_thread_deliveries_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "guest_thread_deliveries_subject_check" CHECK((message_id IS NOT NULL) + (activity_entry_id IS NOT NULL) + (task_id IS NOT NULL) = 1),
	CONSTRAINT "guest_thread_deliveries_provider_check" CHECK((channel = 'email' AND provider IN ('resend', 'log_only')) OR (channel = 'whatsapp' AND provider IN ('meta', 'log_only')) OR (channel = 'airbnb' AND provider = 'channex') OR (channel = 'push' AND provider IN ('apns', 'web_push')))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `guest_thread_deliveries_provider_message_unique` ON `guest_thread_deliveries` (`provider`,`provider_message_id`) WHERE provider_message_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `guest_thread_deliveries_message_status_idx` ON `guest_thread_deliveries` (`message_id`,`status`);--> statement-breakpoint
CREATE INDEX `guest_thread_deliveries_activity_idx` ON `guest_thread_deliveries` (`activity_entry_id`);--> statement-breakpoint
CREATE INDEX `guest_thread_deliveries_task_idx` ON `guest_thread_deliveries` (`task_id`);--> statement-breakpoint
CREATE TABLE `inventory_levels` (
	`organization_id` text NOT NULL,
	`product_variant_id` text NOT NULL,
	`location_id` text NOT NULL,
	`available` integer NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by` text NOT NULL,
	PRIMARY KEY(`product_variant_id`, `location_id`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_variant_id`) REFERENCES `product_variants`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "inventory_levels_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE INDEX `inventory_levels_location_idx` ON `inventory_levels` (`organization_id`,`location_id`);--> statement-breakpoint
CREATE TABLE `invitation` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`email` text NOT NULL,
	`role` text,
	`listing_access` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`expiresAt` integer NOT NULL,
	`inviterId` text NOT NULL,
	`createdAt` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`inviterId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `invitation_organizationId_idx` ON `invitation` (`organizationId`);--> statement-breakpoint
CREATE TABLE `jwks` (
	`id` text PRIMARY KEY NOT NULL,
	`publicKey` text NOT NULL,
	`privateKey` text NOT NULL,
	`alg` text,
	`crv` text,
	`createdAt` integer NOT NULL,
	`expiresAt` integer
);
--> statement-breakpoint
CREATE TABLE `listing_message_members` (
	`organization_id` text NOT NULL,
	`listing_id` text NOT NULL,
	`member_id` text NOT NULL,
	`access` text DEFAULT 'messaging' NOT NULL,
	`cleaning_order` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`organization_id`, `listing_id`, `member_id`),
	FOREIGN KEY (`organization_id`,`listing_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`member_id`,`organization_id`) REFERENCES `member`(`id`,`organizationId`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `listing_message_members_member_idx` ON `listing_message_members` (`member_id`,`organization_id`);--> statement-breakpoint
CREATE TABLE `mcp_tool_call_events` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text,
	`location_id` text,
	`user_id` text,
	`mcp_surface` text DEFAULT 'client' NOT NULL,
	`request_id` text,
	`method` text NOT NULL,
	`tool_name` text,
	`tool_domain` text,
	`is_mutating` integer,
	`arguments_summary_json` text,
	`result_summary_json` text,
	`status` text NOT NULL,
	`error_code` text,
	`error_message` text,
	`http_status` integer,
	`jsonrpc_error_code` integer,
	`jsonrpc_error_message` text,
	`protocol_version` text,
	`session_id_hash` text,
	`oauth_client_id_hash` text,
	`user_agent` text,
	`cf_ray_id` text,
	`catalog_fingerprint` text,
	`unknown_tool_name` text,
	`duration_ms` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`location_id`) REFERENCES `business_locations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "mcp_tool_call_events_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at)),
	CONSTRAINT "mcp_tool_call_events_arguments_summary_json_check" CHECK(arguments_summary_json IS NULL OR (json_valid(arguments_summary_json))),
	CONSTRAINT "mcp_tool_call_events_result_summary_json_check" CHECK(result_summary_json IS NULL OR (json_valid(result_summary_json))),
	CONSTRAINT "mcp_tool_call_events_duration_check" CHECK(duration_ms >= 0)
);
--> statement-breakpoint
CREATE INDEX `idx_mcp_tool_call_events_created_at` ON `mcp_tool_call_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_mcp_tool_call_events_diagnostic_retention` ON `mcp_tool_call_events` (`created_at`) WHERE json_extract(arguments_summary_json, '$._diagnostic') = 1;--> statement-breakpoint
CREATE INDEX `idx_mcp_tool_call_events_tool_status` ON `mcp_tool_call_events` (`tool_name`,`status`);--> statement-breakpoint
CREATE INDEX `idx_mcp_tool_call_events_org` ON `mcp_tool_call_events` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_mcp_tool_call_events_method_created` ON `mcp_tool_call_events` (`method`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_mcp_tool_call_events_session` ON `mcp_tool_call_events` (`session_id_hash`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_mcp_tool_call_events_unknown` ON `mcp_tool_call_events` (`unknown_tool_name`,`created_at`);--> statement-breakpoint
CREATE TABLE `media_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`kind` text NOT NULL,
	`provider` text NOT NULL,
	`source` text NOT NULL,
	`cloudflare_image_id` text,
	`r2_key` text,
	`public_url` text,
	`thumbnail_url` text,
	`mime_type` text,
	`file_name` text,
	`file_size` integer,
	`width` integer,
	`height` integer,
	`duration` integer,
	`alt_text` text,
	`generation_key` text,
	`category` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_by_user_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "media_assets_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "media_assets_video_thumbnail_check" CHECK(kind <> 'video' OR (thumbnail_url IS NOT NULL AND length(trim(thumbnail_url)) > 0)),
	CONSTRAINT "media_assets_category_check" CHECK(category IS NULL OR category IN ('exterior', 'interior', 'food', 'menu', 'team', 'other', 'logo', 'blog'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `media_assets_org_id_unique` ON `media_assets` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `media_placements` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`slot` text NOT NULL,
	`asset_id` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`presentation_json` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`asset_id`) REFERENCES `media_assets`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "media_placements_presentation_check" CHECK(presentation_json IS NULL OR (json_valid(presentation_json) AND json_extract(presentation_json, '$.shape') IN ('original', 'square', 'circle') AND json_type(presentation_json, '$.focus.x') IN ('integer', 'real') AND json_type(presentation_json, '$.focus.y') IN ('integer', 'real')) IS TRUE),
	CONSTRAINT "media_placements_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "media_placements_owner_type_check" CHECK(owner_type IN ('organization', 'business_location', 'product', 'collection', 'content_document', 'content_block', 'review', 'review_request', 'message', 'stay_photo_room', 'stay_home_accessibility', 'stay_room_accessibility')),
	CONSTRAINT "media_placements_sort_order_check" CHECK(sort_order >= 0)
);
--> statement-breakpoint
CREATE INDEX `media_placements_asset_idx` ON `media_placements` (`organization_id`,`asset_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `media_placements_org_owner_slot_asset_unique` ON `media_placements` (`owner_type`,`owner_id`,`slot`,`asset_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `media_placements_org_owner_slot_order_unique` ON `media_placements` (`owner_type`,`owner_id`,`slot`,`sort_order`);--> statement-breakpoint
CREATE TABLE `member` (
	`id` text PRIMARY KEY NOT NULL,
	`organizationId` text NOT NULL,
	`userId` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`createdAt` integer DEFAULT (unixepoch()) NOT NULL,
	FOREIGN KEY (`organizationId`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_userId_organizationId_unique` ON `member` (`userId`,`organizationId`);--> statement-breakpoint
CREATE INDEX `member_organizationId_idx` ON `member` (`organizationId`);--> statement-breakpoint
CREATE UNIQUE INDEX `member_id_organizationId_unique` ON `member` (`id`,`organizationId`);--> statement-breakpoint
CREATE TABLE `member_scheduling` (
	`member_id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`timezone` text,
	`weekly_json` text,
	`time_off_json` text,
	`public_name` text,
	`public_photo_url` text,
	`public_bio` text,
	`public_approved` integer DEFAULT 0 NOT NULL,
	`calendar_account_id` text,
	`calendar_ids_json` text DEFAULT '[]' NOT NULL,
	`updated_at` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`member_id`,`organization_id`) REFERENCES `member`(`id`,`organizationId`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "member_scheduling_hours_check" CHECK(("member_scheduling"."timezone" IS NULL AND "member_scheduling"."weekly_json" IS NULL AND "member_scheduling"."time_off_json" IS NULL) OR ("member_scheduling"."timezone" IS NOT NULL AND "member_scheduling"."weekly_json" IS NOT NULL AND "member_scheduling"."time_off_json" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `member_scheduling_org_idx` ON `member_scheduling` (`organization_id`);--> statement-breakpoint
CREATE TABLE `message_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`schedule_json` text,
	`schedule_enabled_at` text,
	`version` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "message_templates_text_check" CHECK(length(trim(title)) BETWEEN 1 AND 100 AND length(trim(body)) BETWEEN 1 AND 5000),
	CONSTRAINT "message_templates_version_check" CHECK(version >= 1),
	CONSTRAINT "message_templates_schedule_check" CHECK((schedule_json IS NULL AND schedule_enabled_at IS NULL) OR (schedule_json IS NOT NULL AND schedule_enabled_at IS NOT NULL AND json_valid(schedule_json) AND json_type(schedule_json) IS 'object' AND json_type(schedule_json, '$.product_ids') IS 'array' AND json_array_length(schedule_json, '$.product_ids') BETWEEN 1 AND 100 AND ((json_extract(schedule_json, '$.trigger') = 'booking_received' AND json_extract(schedule_json, '$.delay_minutes') = 5) OR (json_extract(schedule_json, '$.trigger') IN ('check_in', 'check_out') AND ((json_type(schedule_json, '$.offset_hours') IS NULL AND json_type(schedule_json, '$.offset_days') IS 'integer' AND json_extract(schedule_json, '$.offset_days') BETWEEN -7 AND 7 AND json_extract(schedule_json, '$.local_time') GLOB '[0-2][0-9]:[0-5][0-9]' AND json_extract(schedule_json, '$.local_time') < '24:00') OR (json_type(schedule_json, '$.offset_days') IS NULL AND json_type(schedule_json, '$.local_time') IS NULL AND json_type(schedule_json, '$.offset_hours') IS 'integer' AND json_extract(schedule_json, '$.offset_hours') BETWEEN -72 AND 72))))) IS TRUE),
	CONSTRAINT "message_templates_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at AND (schedule_enabled_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', schedule_enabled_at, '+0 days') IS schedule_enabled_at))
);
--> statement-breakpoint
CREATE INDEX `message_templates_org_updated_idx` ON `message_templates` (`organization_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `message_templates_org_id_unique` ON `message_templates` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`author_kind` text NOT NULL,
	`author_user_id` text,
	`channel` text,
	`body` text,
	`event_name` text,
	`payload_json` text DEFAULT '{}' NOT NULL,
	`dedupe_key` text NOT NULL,
	`occurred_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`author_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`conversation_id`) REFERENCES `conversations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "messages_sequence_check" CHECK(sequence > 0),
	CONSTRAINT "messages_payload_check" CHECK(json_valid(payload_json) AND json_type(payload_json) = 'object'),
	CONSTRAINT "messages_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', occurred_at, '+0 days') IS occurred_at AND strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_dedupe_key_unique` ON `messages` (`dedupe_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `messages_conversation_sequence_unique` ON `messages` (`conversation_id`,`sequence`);--> statement-breakpoint
CREATE INDEX `messages_conversation_event_idx` ON `messages` (`conversation_id`,`event_name`,`author_kind`);--> statement-breakpoint
CREATE INDEX `messages_conversation_author_idx` ON `messages` (`conversation_id`,`author_kind`);--> statement-breakpoint
CREATE TABLE `oauthAccessToken` (
	`id` text PRIMARY KEY NOT NULL,
	`clientId` text NOT NULL,
	`userId` text,
	`token` text NOT NULL,
	`scopes` text DEFAULT '[]' NOT NULL,
	`authorizationCodeId` text,
	`resources` text,
	`requestedUserInfoClaims` text,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`sessionId` text,
	`referenceId` text,
	`refreshId` text,
	`revoked` integer,
	`confirmation` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthAccessToken_token_unique` ON `oauthAccessToken` (`token`);--> statement-breakpoint
CREATE TABLE `oauthClient` (
	`id` text PRIMARY KEY NOT NULL,
	`clientId` text NOT NULL,
	`clientSecret` text,
	`name` text NOT NULL,
	`redirectUris` text NOT NULL,
	`scopes` text DEFAULT '[]' NOT NULL,
	`clientCredentialsScopes` text DEFAULT '[]' NOT NULL,
	`clientDiscoveryId` text,
	`applicationType` text,
	`requirePKCE` integer DEFAULT 1 NOT NULL,
	`skipConsent` integer DEFAULT 0 NOT NULL,
	`userId` text,
	`metadata` text,
	`disabled` integer DEFAULT 0 NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`enableEndSession` integer,
	`subjectType` text,
	`uri` text,
	`icon` text,
	`contacts` text,
	`tos` text,
	`policy` text,
	`softwareId` text,
	`softwareVersion` text,
	`softwareStatement` text,
	`postLogoutRedirectUris` text,
	`backchannelLogoutUri` text,
	`backchannelLogoutSessionRequired` integer DEFAULT 0 NOT NULL,
	`tokenEndpointAuthMethod` text,
	`jwks` text,
	`jwksUri` text,
	`grantTypes` text,
	`responseTypes` text,
	`type` text,
	`dpopBoundAccessTokens` integer DEFAULT 0 NOT NULL,
	`referenceId` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthClient_clientId_unique` ON `oauthClient` (`clientId`);--> statement-breakpoint
CREATE TABLE `oauthClientAssertion` (
	`id` text PRIMARY KEY NOT NULL,
	`expiresAt` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `oauthClientResource` (
	`id` text PRIMARY KEY NOT NULL,
	`clientId` text NOT NULL,
	`resourceId` text NOT NULL,
	`metadata` text,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`clientId`) REFERENCES `oauthClient`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`resourceId`) REFERENCES `oauthResource`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `oauthConsent` (
	`id` text PRIMARY KEY NOT NULL,
	`clientId` text NOT NULL,
	`userId` text NOT NULL,
	`scopes` text DEFAULT '' NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`referenceId` text,
	`resources` text,
	`requestedUserInfoClaims` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthConsent_clientId_userId_unique` ON `oauthConsent` (`clientId`,`userId`);--> statement-breakpoint
CREATE TABLE `oauthRefreshToken` (
	`id` text PRIMARY KEY NOT NULL,
	`clientId` text NOT NULL,
	`userId` text,
	`token` text NOT NULL,
	`scopes` text DEFAULT '' NOT NULL,
	`authorizationCodeId` text,
	`resources` text,
	`requestedUserInfoClaims` text,
	`expiresAt` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`sessionId` text,
	`referenceId` text,
	`revoked` integer,
	`rotatedAt` integer,
	`rotationReplayResponse` text,
	`rotationReplayExpiresAt` integer,
	`authTime` integer,
	`confirmation` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthRefreshToken_token_unique` ON `oauthRefreshToken` (`token`);--> statement-breakpoint
CREATE TABLE `oauthResource` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`name` text NOT NULL,
	`accessTokenTtl` integer,
	`refreshTokenTtl` integer,
	`signingAlgorithm` text,
	`signingKeyId` text,
	`allowedScopes` text,
	`customClaims` text,
	`dpopBoundAccessTokensRequired` integer DEFAULT 0 NOT NULL,
	`disabled` integer DEFAULT 0 NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`policyVersion` integer DEFAULT 1 NOT NULL,
	`metadata` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthResource_identifier_unique` ON `oauthResource` (`identifier`);--> statement-breakpoint
CREATE TABLE `offline_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`booking_id` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`method` text NOT NULL,
	`paid_on` text NOT NULL,
	`reference` text,
	`note` text,
	`purpose` text DEFAULT 'payment' NOT NULL,
	`period_start` text,
	`idempotency_key` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "offline_payments_amount_check" CHECK(amount_minor <> 0 AND length(currency) = 3 AND currency = upper(currency)),
	CONSTRAINT "offline_payments_method_check" CHECK(method IN ('cash', 'bank_transfer', 'card_external', 'other')),
	CONSTRAINT "offline_payments_paid_on_check" CHECK(date(paid_on, '+0 days') IS paid_on),
	CONSTRAINT "offline_payments_created_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at)
);
--> statement-breakpoint
CREATE INDEX `offline_payments_booking_idx` ON `offline_payments` (`booking_id`,`paid_on`);--> statement-breakpoint
CREATE UNIQUE INDEX `offline_payments_idempotency_unique` ON `offline_payments` (`organization_id`,`idempotency_key`);--> statement-breakpoint
CREATE TABLE `onboarding_drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`organization_id` text,
	`name` text NOT NULL,
	`vertical` text NOT NULL,
	`subdomain_candidate` text,
	`source_type` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`payload_json` text NOT NULL,
	`committed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "onboarding_drafts_instants_check" CHECK((committed_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', committed_at, '+0 days') IS committed_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "onboarding_drafts_payload_json_check" CHECK(payload_json IS NULL OR (json_valid(payload_json) AND json_type(payload_json) IS 'object'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_onboarding_drafts_active_user_unique` ON `onboarding_drafts` (`user_id`) WHERE status = 'active';--> statement-breakpoint
CREATE INDEX `onboarding_drafts_user_id_idx` ON `onboarding_drafts` (`user_id`);--> statement-breakpoint
CREATE TABLE `order_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`order_id` text NOT NULL,
	`product_id` text NOT NULL,
	`product_variant_id` text NOT NULL,
	`title` text NOT NULL,
	`variant_title` text,
	`sku` text,
	`quantity` integer NOT NULL,
	`unit_amount` integer NOT NULL,
	`made_to_order_quantity` integer DEFAULT 0 NOT NULL,
	`stock_taken` integer DEFAULT 0 NOT NULL,
	`sort_order` integer NOT NULL,
	FOREIGN KEY (`organization_id`,`order_id`) REFERENCES `orders`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "order_lines_quantity_check" CHECK(quantity BETWEEN 1 AND 99 AND unit_amount >= 0 AND made_to_order_quantity BETWEEN 0 AND quantity AND sort_order >= 0)
);
--> statement-breakpoint
CREATE INDEX `order_lines_order_idx` ON `order_lines` (`order_id`,`sort_order`);--> statement-breakpoint
CREATE INDEX `order_lines_variant_idx` ON `order_lines` (`organization_id`,`product_variant_id`);--> statement-breakpoint
CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`number` integer NOT NULL,
	`buyer_user_id` text,
	`conversation_id` text,
	`location_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`delivery_method` text NOT NULL,
	`shipping_details` text,
	`shipping_rate_name` text,
	`shipping_amount` integer DEFAULT 0 NOT NULL,
	`currency` text NOT NULL,
	`subtotal_amount` integer NOT NULL,
	`ship_by` text,
	`carrier` text,
	`tracking_number` text,
	`tracking_url` text,
	`fulfilled_at` text,
	`paid_at` text,
	`cancelled_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`buyer_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`conversation_id`) REFERENCES `conversations`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "orders_number_check" CHECK(number >= 1001),
	CONSTRAINT "orders_status_check" CHECK(status IN ('pending', 'paid', 'released', 'cancelled') AND (status IN ('paid', 'cancelled')) = (paid_at IS NOT NULL) AND (status = 'cancelled') = (cancelled_at IS NOT NULL) AND (status IN ('paid', 'cancelled')) = (conversation_id IS NOT NULL)),
	CONSTRAINT "orders_delivery_check" CHECK(delivery_method IN ('shipping', 'pickup') AND (delivery_method = 'shipping') = (shipping_details IS NOT NULL) AND (delivery_method = 'shipping') = (shipping_rate_name IS NOT NULL)
		AND (shipping_details IS NULL OR (json_valid(shipping_details) AND json_type(shipping_details, '$.name') = 'text' AND json_type(shipping_details, '$.address.country') = 'text' AND json_type(shipping_details, '$.address.line1') = 'text'))),
	CONSTRAINT "orders_money_check" CHECK(subtotal_amount >= 0 AND shipping_amount >= 0 AND length(currency) = 3 AND currency = upper(currency) AND (delivery_method = 'shipping' OR shipping_amount = 0)),
	CONSTRAINT "orders_fulfillment_check" CHECK((fulfilled_at IS NULL OR status = 'paid' OR status = 'cancelled') AND (tracking_number IS NULL OR fulfilled_at IS NOT NULL) AND (tracking_url IS NULL OR tracking_url LIKE 'https://_%')
		AND (ship_by IS NULL OR date(ship_by, '+0 days') IS ship_by)),
	CONSTRAINT "orders_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at
		AND (paid_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', paid_at, '+0 days') IS paid_at) AND (cancelled_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', cancelled_at, '+0 days') IS cancelled_at)
		AND (fulfilled_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', fulfilled_at, '+0 days') IS fulfilled_at))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `orders_conversation_unique` ON `orders` (`conversation_id`) WHERE conversation_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `orders_org_status_idx` ON `orders` (`organization_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `orders_buyer_idx` ON `orders` (`buyer_user_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `orders_org_id_unique` ON `orders` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `orders_org_number_unique` ON `orders` (`organization_id`,`number`);--> statement-breakpoint
CREATE TABLE `organization` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`metadata` text,
	`stripeCustomerId` text,
	`createdAt` integer DEFAULT (unixepoch()) NOT NULL,
	`logo` text,
	`consultation_settings_json` text,
	`settings_json` text DEFAULT '{}' NOT NULL,
	`theme_id` text DEFAULT 'saya-theme-v1' NOT NULL,
	`subdomain` text,
	`brand_description` text,
	`contact_email` text,
	`contact_phone` text,
	`default_currency` text NOT NULL,
	`timezone` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`onboarding_status` text DEFAULT 'pending' NOT NULL,
	`url_structure` text DEFAULT 'location_subdirectories' NOT NULL,
	`vertical` text DEFAULT 'restaurant' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_by` text,
	`seo_title` text,
	`seo_description` text,
	`canonical_url` text,
	`analytics_data_start_at` text,
	CONSTRAINT "organization_slug_required_check" CHECK(trim(slug) <> ''),
	CONSTRAINT "organization_instants_check" CHECK((updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at) AND (analytics_data_start_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', analytics_data_start_at, '+0 days') IS analytics_data_start_at)),
	CONSTRAINT "organization_settings_json_check" CHECK(json_valid(settings_json) AND json_type(settings_json) IS 'object'),
	CONSTRAINT "organization_consultation_settings_check" CHECK(consultation_settings_json IS NULL OR (json_valid(consultation_settings_json) AND json_type(consultation_settings_json) IS 'object' AND json_extract(consultation_settings_json, '$.mode') IN ('external_url', 'native_disabled', 'native') AND json_type(consultation_settings_json, '$.cta_label') IS 'text' AND json_type(consultation_settings_json, '$.schedule_path') IS 'text' AND json_extract(consultation_settings_json, '$.schedule_path') LIKE '/%' AND json_type(consultation_settings_json, '$.confirmation_path') IS 'text' AND json_extract(consultation_settings_json, '$.confirmation_path') LIKE '/%' AND (json_type(consultation_settings_json, '$.metadata_json') IS NULL OR json_type(consultation_settings_json, '$.metadata_json') IN ('null', 'object')) AND (json_type(consultation_settings_json, '$.external_url') IS NULL OR json_type(consultation_settings_json, '$.external_url') IN ('null', 'text'))) IS TRUE),
	CONSTRAINT "organization_config_palette_check" CHECK(json_type(settings_json, '$.config.palette') IS NULL OR (json_type(settings_json, '$.config.palette.light') IS 'object' AND json_type(settings_json, '$.config.palette.dark') IS 'object') IS TRUE),
	CONSTRAINT "organization_config_font_preset_check" CHECK(json_type(settings_json, '$.config.font_preset') IS NULL OR json_type(settings_json, '$.config.font_preset') IS 'text'),
	CONSTRAINT "organization_config_press_email_check" CHECK(json_type(settings_json, '$.config.press_email') IS NULL OR json_type(settings_json, '$.config.press_email') IS 'text'),
	CONSTRAINT "organization_config_partnerships_email_check" CHECK(json_type(settings_json, '$.config.partnerships_email') IS NULL OR json_type(settings_json, '$.config.partnerships_email') IS 'text'),
	CONSTRAINT "organization_config_catering_email_check" CHECK(json_type(settings_json, '$.config.catering_email') IS NULL OR json_type(settings_json, '$.config.catering_email') IS 'text'),
	CONSTRAINT "organization_config_careers_email_check" CHECK(json_type(settings_json, '$.config.careers_email') IS NULL OR json_type(settings_json, '$.config.careers_email') IS 'text'),
	CONSTRAINT "organization_default_currency_check" CHECK(length(default_currency) = 3 AND default_currency = upper(default_currency) AND default_currency NOT GLOB '*[^A-Z]*'),
	CONSTRAINT "organization_timezone_check" CHECK(timezone <> '' AND timezone NOT GLOB '*[^A-Za-z0-9/_+-]*'),
	CONSTRAINT "organization_compliance_metadata_check" CHECK(json_type(settings_json, '$.compliance.metadata_json') IS NULL OR json_type(settings_json, '$.compliance.metadata_json') IN ('null', 'object')),
	CONSTRAINT "organization_config_object_check" CHECK(json_type(settings_json, '$.config') IS NULL OR json_type(settings_json, '$.config') IS 'object'),
	CONSTRAINT "organization_compliance_object_check" CHECK(json_type(settings_json, '$.compliance') IS NULL OR json_type(settings_json, '$.compliance') IS 'object'),
	CONSTRAINT "organization_compliance_check" CHECK(json_type(settings_json, '$.compliance') IS NULL OR (json_extract(settings_json, '$.compliance.address_visibility') IN ('visible', 'hidden') AND (json_extract(settings_json, '$.compliance.service_area_type') IS NULL OR json_extract(settings_json, '$.compliance.service_area_type') IN ('AdministrativeArea', 'City', 'Country', 'Place', 'State')) AND json_type(settings_json, '$.compliance.same_as') IN ('array', 'null') AND json_type(settings_json, '$.compliance.contact_points') IN ('array', 'null')) IS TRUE),
	CONSTRAINT "organization_compliance_nonprofit_check" CHECK(json_extract(settings_json, '$.compliance.nonprofit_status') IS NULL OR json_extract(settings_json, '$.compliance.nonprofit_status') IN ('https://schema.org/Nonprofit501c1', 'https://schema.org/Nonprofit501c2', 'https://schema.org/Nonprofit501c3', 'https://schema.org/Nonprofit501c4', 'https://schema.org/Nonprofit501c5', 'https://schema.org/Nonprofit501c6', 'https://schema.org/Nonprofit501c7', 'https://schema.org/Nonprofit501c8', 'https://schema.org/Nonprofit501c9', 'https://schema.org/Nonprofit501c10', 'https://schema.org/Nonprofit501c11', 'https://schema.org/Nonprofit501c12', 'https://schema.org/Nonprofit501c13', 'https://schema.org/Nonprofit501c14', 'https://schema.org/Nonprofit501c15', 'https://schema.org/Nonprofit501c16', 'https://schema.org/Nonprofit501c17', 'https://schema.org/Nonprofit501c18', 'https://schema.org/Nonprofit501c19', 'https://schema.org/Nonprofit501c20', 'https://schema.org/Nonprofit501c21', 'https://schema.org/Nonprofit501c22', 'https://schema.org/Nonprofit501c23', 'https://schema.org/Nonprofit501c24', 'https://schema.org/Nonprofit501c25', 'https://schema.org/Nonprofit501c26', 'https://schema.org/Nonprofit501c27', 'https://schema.org/Nonprofit501c28', 'https://schema.org/NonprofitANBI', 'https://schema.org/NonprofitSBBI'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_slug_unique` ON `organization` (`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_stripeCustomerId_unique` ON `organization` (`stripeCustomerId`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_subdomain_unique` ON `organization` (`subdomain`);--> statement-breakpoint
CREATE INDEX `organization_created_at_idx` ON `organization` (`createdAt`);--> statement-breakpoint
CREATE TABLE `organization_domains` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text,
	`former_organization_id` text,
	`successor_domain` text,
	`retired_at` text,
	`reconciliation_token` text,
	`reconciliation_expires_at` text,
	`desired_state` text DEFAULT 'active' NOT NULL,
	`domain` text NOT NULL,
	`type` text NOT NULL,
	`role` text DEFAULT 'secondary' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`cloudflare_hostname_id` text,
	`cloudflare_hostname_status` text,
	`cloudflare_ssl_status` text,
	`ownership_validation_name` text,
	`ownership_validation_type` text,
	`ownership_validation_value` text,
	`ssl_validation_name` text,
	`ssl_validation_type` text,
	`ssl_validation_value` text,
	`ssl_validation_name_2` text,
	`ssl_validation_type_2` text,
	`ssl_validation_value_2` text,
	`validation_strategy` text DEFAULT 'http_auto' NOT NULL,
	`dcv_delegation_name` text,
	`dcv_delegation_type` text,
	`dcv_delegation_value` text,
	`dns_target` text,
	`dns_status` text DEFAULT 'pending' NOT NULL,
	`dns_last_resolved_at` text,
	`dns_resolved_target` text,
	`last_synced_at` text,
	`next_check_at` text,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`activated_at` text,
	`certificate_last_active_at` text,
	`renewal_issue_started_at` text,
	`renewal_notification_sent_at` text,
	`certificate_expires_at` text,
	`error_message` text,
	`metadata` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "organization_domains_instants_check" CHECK((retired_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', retired_at, '+0 days') IS retired_at) AND (reconciliation_expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', reconciliation_expires_at, '+0 days') IS reconciliation_expires_at) AND (dns_last_resolved_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', dns_last_resolved_at, '+0 days') IS dns_last_resolved_at) AND (last_synced_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', last_synced_at, '+0 days') IS last_synced_at) AND (next_check_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', next_check_at, '+0 days') IS next_check_at) AND (activated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', activated_at, '+0 days') IS activated_at) AND (certificate_last_active_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', certificate_last_active_at, '+0 days') IS certificate_last_active_at) AND (renewal_issue_started_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', renewal_issue_started_at, '+0 days') IS renewal_issue_started_at) AND (renewal_notification_sent_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', renewal_notification_sent_at, '+0 days') IS renewal_notification_sent_at) AND (certificate_expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', certificate_expires_at, '+0 days') IS certificate_expires_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "organization_domains_owner_check" CHECK((status = 'retired' AND type = 'subdomain' AND role = 'secondary' AND organization_id IS NULL AND former_organization_id IS NOT NULL AND retired_at IS NOT NULL) OR (status <> 'retired' AND organization_id IS NOT NULL AND former_organization_id IS NULL AND retired_at IS NULL AND successor_domain IS NULL)),
	CONSTRAINT "organization_domains_desired_state_check" CHECK(desired_state IN ('active', 'deleted') AND (desired_state <> 'deleted' OR type = 'custom')),
	CONSTRAINT "organization_domains_lease_check" CHECK((reconciliation_token IS NULL) = (reconciliation_expires_at IS NULL)),
	CONSTRAINT "organization_domains_metadata_check" CHECK(metadata IS NULL OR (json_valid(metadata)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_domains_domain_unique` ON `organization_domains` (`domain`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_domains_cloudflare_hostname_id_unique` ON `organization_domains` (`cloudflare_hostname_id`);--> statement-breakpoint
CREATE INDEX `organization_domains_org_idx` ON `organization_domains` (`organization_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_organization_domains_one_canonical` ON `organization_domains` (`organization_id`) WHERE role = 'canonical' AND status = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX `organization_domains_one_active_subdomain` ON `organization_domains` (`organization_id`) WHERE type = 'subdomain' AND status = 'active';--> statement-breakpoint
CREATE INDEX `idx_organization_domains_reconcile` ON `organization_domains` (`status`,`next_check_at`);--> statement-breakpoint
CREATE TABLE `organization_integrations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`provider` text NOT NULL,
	`account_id` text NOT NULL,
	`target_id` text,
	`target_name` text,
	`measurement_id` text,
	`verified` integer,
	`verification_token` text,
	`status` text,
	`last_error` text,
	`revision` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "organization_integrations_provider_check" CHECK(provider IN ('facebook', 'instagram', 'discord', 'google_analytics', 'google_ads', 'meta_ads', 'google_search_console', 'google_calendar')),
	CONSTRAINT "organization_integrations_values_check" CHECK(trim(account_id) <> '' AND trim(revision) <> '' AND ((status IS 'setting_up' AND target_id IS NULL AND target_name IS NULL) OR (status IS NOT 'setting_up' AND length(trim(target_id)) > 0 AND length(trim(target_name)) > 0)) IS TRUE),
	CONSTRAINT "organization_integrations_measurement_check" CHECK((provider = 'google_analytics') = (measurement_id IS NOT NULL)),
	CONSTRAINT "organization_integrations_verification_check" CHECK((provider = 'google_search_console') = (verified IS NOT NULL) AND (verification_token IS NULL OR provider = 'google_search_console') AND (verified IS NULL OR verified IN (0, 1))),
	CONSTRAINT "organization_integrations_calendar_check" CHECK((provider = 'google_calendar') = (status IS NOT NULL) AND (status IS NULL OR status IN ('setting_up', 'active', 'disabled', 'error')) AND (provider = 'google_calendar' OR (status IS NULL AND last_error IS NULL))),
	CONSTRAINT "organization_integrations_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE INDEX `organization_integrations_account_idx` ON `organization_integrations` (`provider`,`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_integrations_provider_unique` ON `organization_integrations` (`organization_id`,`provider`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_integrations_target_unique` ON `organization_integrations` (`provider`,`target_id`);--> statement-breakpoint
CREATE TABLE `organization_locales` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`locale` text NOT NULL,
	`label` text,
	`is_source` integer DEFAULT 0 NOT NULL,
	`document_role` text GENERATED ALWAYS AS (CASE WHEN is_source = 1 THEN 'root' ELSE 'representation' END) VIRTUAL,
	`status` text DEFAULT 'disabled' NOT NULL,
	`activated_at` text,
	`disabled_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "organization_locales_instants_check" CHECK((activated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', activated_at, '+0 days') IS activated_at) AND (disabled_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', disabled_at, '+0 days') IS disabled_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "organization_locales_status_check" CHECK(status IN ('published', 'disabled') AND (is_source = 0 OR status = 'published'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_organization_locales_one_source_per_org` ON `organization_locales` (`organization_id`) WHERE is_source = 1;--> statement-breakpoint
CREATE UNIQUE INDEX `organization_locales_organization_id_locale_unique` ON `organization_locales` (`organization_id`,`locale`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_locales_locale_role_unique` ON `organization_locales` (`organization_id`,`locale`,`document_role`);--> statement-breakpoint
CREATE TABLE `organization_redirects` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`locale` text NOT NULL,
	`owner_type` text,
	`owner_id` text,
	`from_path` text NOT NULL,
	`to_path` text,
	`status_code` integer DEFAULT 301 NOT NULL,
	`behavior` text DEFAULT 'redirect' NOT NULL,
	`reason` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "organization_redirects_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "organization_redirects_from_path_check" CHECK(from_path LIKE '/%'),
	CONSTRAINT "organization_redirects_redirect_to_path_check" CHECK(behavior != 'redirect' OR to_path IS NOT NULL),
	CONSTRAINT "organization_redirects_owner_check" CHECK((owner_type IS NULL AND owner_id IS NULL) OR (owner_type IS NOT NULL AND owner_id IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `organization_redirects_organization_id_idx` ON `organization_redirects` (`organization_id`);--> statement-breakpoint
CREATE INDEX `organization_redirects_owner_idx` ON `organization_redirects` (`owner_type`,`owner_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_redirects_org_locale_from_path_unique` ON `organization_redirects` (`organization_id`,`locale`,`from_path`);--> statement-breakpoint
CREATE TABLE `organization_services` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`service` text NOT NULL,
	`terms_version` text NOT NULL,
	`agreed_by_user_id` text,
	`agreed_at` text NOT NULL,
	`ended_by_user_id` text,
	`ended_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agreed_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`ended_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_services_current_unique` ON `organization_services` (`organization_id`,`service`) WHERE ended_at IS NULL;--> statement-breakpoint
CREATE TABLE `payment_authorizations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text,
	`payment_id` text NOT NULL,
	`action` text NOT NULL,
	`amount` integer,
	`note` text,
	`expires_at` text NOT NULL,
	`approved_at` text,
	`consumed_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `payment_checkout_holds` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text,
	`variant_id` text,
	`price_id` text,
	`session_id` text,
	`location_id` text,
	`timezone` text,
	`buyer_user_id` text,
	`conversation_id` text,
	`payment_id` text NOT NULL,
	`quantity` integer NOT NULL,
	`amount` integer NOT NULL,
	`currency` text NOT NULL,
	`starts_at` text NOT NULL,
	`ends_at` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	`converted_booking_id` text,
	FOREIGN KEY (`buyer_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "payment_holds_quantity_check" CHECK(quantity > 0 AND amount > 0),
	CONSTRAINT "payment_holds_subject_check" CHECK((product_id IS NOT NULL AND variant_id IS NOT NULL AND price_id IS NOT NULL AND session_id IS NOT NULL) OR (product_id IS NOT NULL AND variant_id IS NULL AND price_id IS NULL AND session_id IS NULL AND location_id IS NOT NULL AND timezone IS NOT NULL AND date(starts_at, '+0 days') IS starts_at AND date(ends_at, '+0 days') IS ends_at AND ends_at > starts_at))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payment_checkout_holds_payment_id_unique` ON `payment_checkout_holds` (`payment_id`);--> statement-breakpoint
CREATE TABLE `payment_cost_snapshots` (
	`source_id` text PRIMARY KEY NOT NULL,
	`organization_id` text,
	`payment_id` text,
	`incurred_by` text NOT NULL,
	`currency` text NOT NULL,
	`amount` integer NOT NULL,
	`billing_basis_json` text,
	`incurred_at` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE TABLE `payment_disputes` (
	`id` text PRIMARY KEY NOT NULL,
	`payment_id` text NOT NULL,
	`stripe_dispute_id` text NOT NULL,
	`amount` integer NOT NULL,
	`currency` text NOT NULL,
	`reason` text NOT NULL,
	`status` text NOT NULL,
	`evidence_due_at` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payment_disputes_provider_unique` ON `payment_disputes` (`payment_id`,`stripe_dispute_id`);--> statement-breakpoint
CREATE TABLE `payment_fee_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`stripe_report_id` text,
	`livemode` integer NOT NULL,
	`interval_start` integer NOT NULL,
	`interval_end` integer NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `payment_refunds` (
	`id` text PRIMARY KEY NOT NULL,
	`payment_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`stripe_refund_id` text,
	`amount` integer,
	`reason` text NOT NULL,
	`note` text,
	`status` text NOT NULL,
	`error` text,
	`attempted_at` text,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "payment_refunds_amount_check" CHECK(amount IS NULL OR amount > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payment_refunds_idempotency_key_unique` ON `payment_refunds` (`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `payment_refunds_provider_unique` ON `payment_refunds` (`payment_id`,`stripe_refund_id`);--> statement-breakpoint
CREATE TABLE `payment_servicing_tenants` (
	`organization_id` text NOT NULL,
	`stripe_account_id` text NOT NULL,
	`livemode` integer NOT NULL,
	`retained_at` text NOT NULL,
	PRIMARY KEY(`stripe_account_id`, `livemode`)
);
--> statement-breakpoint
CREATE TABLE `payments` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`buyer_user_id` text,
	`stripe_account_id` text NOT NULL,
	`livemode` integer NOT NULL,
	`subject_type` text NOT NULL,
	`subject_id` text,
	`location_id` text,
	`currency` text NOT NULL,
	`amount` integer NOT NULL,
	`price_snapshot_json` text NOT NULL,
	`tax_amount` integer DEFAULT 0 NOT NULL,
	`surcharge_amount` integer DEFAULT 0 NOT NULL,
	`captured_amount` integer DEFAULT 0 NOT NULL,
	`refunded_amount` integer DEFAULT 0 NOT NULL,
	`stripe_payment_intent_id` text,
	`stripe_charge_id` text,
	`receipt_url` text,
	`idempotency_key` text,
	`checkout_expires_at` text,
	`review_json` text,
	`return_token` text,
	`return_token_hash` text,
	`return_expires_at` text,
	`claimed_at` text,
	`claimed_user_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`buyer_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`claimed_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "payments_amounts_check" CHECK(amount >= 0 AND captured_amount >= 0 AND refunded_amount >= 0 AND refunded_amount <= captured_amount),
	CONSTRAINT "payments_currency_check" CHECK(length(currency) = 3 AND currency = upper(currency))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payments_idempotency_key_unique` ON `payments` (`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `payments_return_token_hash_unique` ON `payments` (`return_token_hash`);--> statement-breakpoint
CREATE INDEX `payments_tenant_created_idx` ON `payments` (`organization_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `payments_buyer_idx` ON `payments` (`buyer_user_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `payments_provider_unique` ON `payments` (`stripe_account_id`,`livemode`,`stripe_payment_intent_id`);--> statement-breakpoint
CREATE TABLE `post_publications` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`post_id` text,
	`post_row_role` text DEFAULT 'root' NOT NULL,
	`post_kind` text DEFAULT 'social_post' NOT NULL,
	`channel` text NOT NULL,
	`provider_app_id` text NOT NULL,
	`provider_subject_id` text NOT NULL,
	`provider_target_id` text NOT NULL,
	`state` text NOT NULL,
	`provider_post_id` text,
	`provider_permalink` text,
	`provider_handles_json` text DEFAULT '{}' NOT NULL,
	`payload_hash` text NOT NULL,
	`attempt_id` text,
	`initiating_activity_id` text,
	`error_code` text,
	`error_message` text,
	`published_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`initiating_activity_id`) REFERENCES `activity_entries`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`post_id`,`post_row_role`,`post_kind`) REFERENCES `content_documents`(`organization_id`,`id`,`row_role`,`kind`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "post_publications_instants_check" CHECK((published_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', published_at, '+0 days') IS published_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "post_publications_constants_check" CHECK(post_row_role = 'root' AND post_kind = 'social_post'),
	CONSTRAINT "post_publications_channel_check" CHECK(channel IN ('facebook', 'instagram', 'discord')),
	CONSTRAINT "post_publications_state_check" CHECK(state IN ('preparing', 'publishing', 'published', 'failed', 'unknown', 'removed')),
	CONSTRAINT "post_publications_identity_check" CHECK(length(trim(provider_app_id)) > 0 AND length(trim(provider_subject_id)) > 0 AND length(trim(provider_target_id)) > 0 AND (provider_post_id IS NULL OR length(trim(provider_post_id)) > 0)),
	CONSTRAINT "post_publications_handles_check" CHECK(json_valid(provider_handles_json) AND json_type(provider_handles_json) IS 'object'),
	CONSTRAINT "post_publications_permalink_check" CHECK(provider_permalink IS NULL OR provider_permalink LIKE 'https://%'),
	CONSTRAINT "post_publications_published_check" CHECK(state NOT IN ('published', 'removed') OR (published_at IS NOT NULL AND (provider_post_id IS NOT NULL OR (channel = 'instagram' AND json_type(provider_handles_json, '$.container_id') IS 'text')))),
	CONSTRAINT "post_publications_failed_check" CHECK((state IN ('failed', 'unknown')) = (error_code IS NOT NULL)),
	CONSTRAINT "post_publications_attempt_check" CHECK(attempt_id IS NULL OR state IN ('preparing', 'publishing'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `post_publications_post_channel_unique` ON `post_publications` (`organization_id`,`post_id`,`channel`) WHERE post_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `post_publications_provider_post_unique` ON `post_publications` (`organization_id`,`channel`,`provider_app_id`,`provider_post_id`) WHERE provider_post_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `post_publications_subject_idx` ON `post_publications` (`channel`,`provider_app_id`,`provider_subject_id`);--> statement-breakpoint
CREATE INDEX `post_publications_target_state_idx` ON `post_publications` (`organization_id`,`channel`,`provider_target_id`,`state`);--> statement-breakpoint
CREATE UNIQUE INDEX `post_publications_org_id_unique` ON `post_publications` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `prices` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_variant_id` text NOT NULL,
	`location_id` text,
	`stay_date` text,
	`weekend` integer DEFAULT 0 NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`currency` text NOT NULL,
	`unit_amount` integer NOT NULL,
	`type` text DEFAULT 'one_time' NOT NULL,
	`recurring_interval` text,
	`recurring_interval_count` integer,
	`tax_behavior` text DEFAULT 'unspecified' NOT NULL,
	`compare_at_unit_amount` integer,
	`valid_from_at` text,
	`valid_until_at` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_variant_id`) REFERENCES `product_variants`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "prices_instants_check" CHECK((valid_from_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', valid_from_at, '+0 days') IS valid_from_at) AND (valid_until_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', valid_until_at, '+0 days') IS valid_until_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "prices_stay_rate_check" CHECK(weekend IN (0, 1) AND (stay_date IS NULL OR (weekend = 0 AND date(stay_date, '+0 days') IS stay_date)) AND ((stay_date IS NULL AND weekend = 0) OR (active = 1 AND type = 'one_time' AND location_id IS NULL AND valid_from_at IS NULL AND valid_until_at IS NULL))),
	CONSTRAINT "prices_active_check" CHECK(active IN (0, 1)),
	CONSTRAINT "prices_currency_check" CHECK(length(currency) = 3 AND currency = upper(currency) AND currency NOT GLOB '*[^A-Z]*'),
	CONSTRAINT "prices_unit_amount_check" CHECK(unit_amount >= 0),
	CONSTRAINT "prices_compare_at_check" CHECK(compare_at_unit_amount IS NULL OR compare_at_unit_amount > unit_amount),
	CONSTRAINT "prices_validity_check" CHECK(valid_until_at IS NULL OR valid_from_at IS NULL OR valid_until_at > valid_from_at),
	CONSTRAINT "prices_recurring_check" CHECK((type = 'recurring' AND recurring_interval IS NOT NULL AND recurring_interval_count IS NOT NULL AND recurring_interval_count > 0) OR (type <> 'recurring' AND recurring_interval IS NULL AND recurring_interval_count IS NULL))
);
--> statement-breakpoint
CREATE INDEX `prices_variant_validity_idx` ON `prices` (`organization_id`,`product_variant_id`,`active`,`valid_from_at`,`valid_until_at`);--> statement-breakpoint
CREATE INDEX `prices_location_idx` ON `prices` (`organization_id`,`location_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `prices_stay_date_unique` ON `prices` (`product_variant_id`,`stay_date`);--> statement-breakpoint
CREATE UNIQUE INDEX `prices_weekend_unique` ON `prices` (`product_variant_id`) WHERE weekend = 1;--> statement-breakpoint
CREATE TABLE `product_airbnb_listings` (
	`listing_id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`rate_plan_id` text,
	`import_stage` text NOT NULL,
	`import_content` text,
	`import_written` text,
	`enabled` integer DEFAULT 0 NOT NULL,
	`price_adjustment_type` text,
	`price_adjustment` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `product_stay_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_airbnb_listings_stage_check" CHECK(import_stage IN ('property', 'content', 'draft', 'mapping', 'activate', 'reservations', 'messages', 'complete')),
	CONSTRAINT "product_airbnb_listings_enabled_check" CHECK(enabled IN (0, 1) AND (enabled = 0 OR import_stage IN ('mapping', 'activate', 'reservations', 'messages', 'complete'))),
	CONSTRAINT "product_airbnb_listings_content_check" CHECK(import_content IS NULL OR (json_valid(import_content) AND json_type(import_content) = 'object')),
	CONSTRAINT "product_airbnb_listings_written_check" CHECK(import_written IS NULL OR (json_valid(import_written) AND json_type(import_written) = 'object'))
);
--> statement-breakpoint
CREATE INDEX `product_airbnb_listings_home_idx` ON `product_airbnb_listings` (`organization_id`,`product_id`);--> statement-breakpoint
CREATE INDEX `product_airbnb_listings_channel_idx` ON `product_airbnb_listings` (`channel_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `product_airbnb_listings_rate_plan_unique` ON `product_airbnb_listings` (`rate_plan_id`) WHERE rate_plan_id IS NOT NULL;--> statement-breakpoint
CREATE TABLE `product_availability_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`location_id` text NOT NULL,
	`timezone` text NOT NULL,
	`weekday` integer NOT NULL,
	`start_time` text NOT NULL,
	`interval_weeks` integer DEFAULT 1 NOT NULL,
	`effective_from_date` text,
	`effective_until_date` text,
	`capacity` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `product_booking_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_availability_rules_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "product_availability_rules_weekday_check" CHECK(weekday BETWEEN 0 AND 6),
	CONSTRAINT "product_availability_rules_start_time_check" CHECK(start_time GLOB '[0-2][0-9]:[0-5][0-9]' AND start_time < '24:00'),
	CONSTRAINT "product_availability_rules_interval_check" CHECK(interval_weeks >= 1),
	CONSTRAINT "product_availability_rules_anchor_check" CHECK(interval_weeks = 1 OR effective_from_date IS NOT NULL),
	CONSTRAINT "product_availability_rules_dates_check" CHECK((effective_from_date IS NULL OR date(effective_from_date, '+0 days') IS effective_from_date) AND (effective_until_date IS NULL OR date(effective_until_date, '+0 days') IS effective_until_date) AND (effective_from_date IS NULL OR effective_until_date IS NULL OR effective_until_date >= effective_from_date)),
	CONSTRAINT "product_availability_rules_capacity_check" CHECK(capacity IS NULL OR capacity >= 0),
	CONSTRAINT "product_availability_rules_timezone_check" CHECK(timezone <> '' AND timezone NOT GLOB '*[^A-Za-z0-9/_+-]*')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_availability_rules_slot_unique` ON `product_availability_rules` (`product_id`,`location_id`,`weekday`,`start_time`,`interval_weeks`);--> statement-breakpoint
CREATE INDEX `product_availability_rules_product_idx` ON `product_availability_rules` (`product_id`,`weekday`,`start_time`);--> statement-breakpoint
CREATE UNIQUE INDEX `product_availability_rules_org_id_unique` ON `product_availability_rules` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `product_booking_configs` (
	`product_id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`unit` text NOT NULL,
	`duration_minutes` integer,
	`seating_interval_minutes` integer,
	`default_capacity` integer,
	`confirmation_mode` text DEFAULT 'instant' NOT NULL,
	`online_payment_required` integer DEFAULT 0 NOT NULL,
	`held_online` integer DEFAULT 0 NOT NULL,
	`scheduling_mode` text NOT NULL,
	`assigned_member_id` text,
	`advance_notice_minutes` integer,
	`questions` text DEFAULT '[]' NOT NULL,
	`party_size_min` integer,
	`party_size_max` integer,
	`minimum_guest_age` integer,
	`accessibility_contact_required` integer DEFAULT 0 NOT NULL,
	`deposit_minor` integer,
	`payment_basis` text DEFAULT 'per_guest' NOT NULL,
	`payment_min_party_size` integer,
	`check_in_time` text,
	`check_in_end_time` text,
	`check_out_time` text,
	`min_nights` integer,
	`calendar_rules` text,
	`cancellation_policy` text,
	`long_term_cancellation_policy` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_booking_configs_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "product_booking_configs_duration_check" CHECK(duration_minutes IS NULL OR duration_minutes > 0),
	CONSTRAINT "product_booking_configs_seating_interval_check" CHECK(seating_interval_minutes IS NULL OR (seating_interval_minutes BETWEEN 5 AND 1440 AND unit = 'slot' AND held_online = 0)),
	CONSTRAINT "product_booking_configs_capacity_check" CHECK(default_capacity IS NULL OR default_capacity >= 0),
	CONSTRAINT "product_booking_configs_confirmation_check" CHECK(confirmation_mode IN ('instant', 'review')),
	CONSTRAINT "product_booking_configs_scheduling_mode_check" CHECK(scheduling_mode IN ('business', 'provider')),
	CONSTRAINT "product_booking_configs_payment_check" CHECK(online_payment_required IN (0, 1)),
	CONSTRAINT "product_booking_configs_held_online_check" CHECK(held_online IN (0, 1) AND (held_online = 0 OR scheduling_mode = 'provider')),
	CONSTRAINT "product_booking_configs_nights_check" CHECK(CASE WHEN unit = 'nights' THEN default_capacity >= 1 AND min_nights >= 1 AND duration_minutes IS NULL AND held_online = 0 AND scheduling_mode = 'business' AND advance_notice_minutes IS NULL
		ELSE check_in_time IS NULL AND check_in_end_time IS NULL AND check_out_time IS NULL AND min_nights IS NULL AND calendar_rules IS NULL AND cancellation_policy IS NULL AND long_term_cancellation_policy IS NULL END),
	CONSTRAINT "product_booking_configs_times_check" CHECK((check_in_time IS NULL OR (check_in_time GLOB '[0-2][0-9]:[0-5][0-9]' AND check_in_time < '24:00')) AND (check_out_time IS NULL OR (check_out_time GLOB '[0-2][0-9]:[0-5][0-9]' AND check_out_time < '24:00'))),
	CONSTRAINT "product_booking_configs_check_in_end_check" CHECK(check_in_end_time IS NULL OR (check_in_end_time GLOB '[0-2][0-9]:[0-5][0-9]' AND check_in_end_time < '24:00')),
	CONSTRAINT "product_booking_configs_calendar_rules_check" CHECK(calendar_rules IS NULL OR (json_valid(calendar_rules) AND json_type(calendar_rules) = 'object' AND json_type(calendar_rules, '$.weekend_price_minor') IS NULL)),
	CONSTRAINT "product_booking_configs_cancellation_check" CHECK(cancellation_policy IS NULL OR cancellation_policy IN ('flexible', 'moderate', 'limited', 'firm', 'strict')),
	CONSTRAINT "product_booking_configs_long_term_cancellation_check" CHECK(long_term_cancellation_policy IS NULL OR long_term_cancellation_policy IN ('firm', 'strict')),
	CONSTRAINT "product_booking_configs_party_check" CHECK((party_size_min IS NULL OR party_size_min >= 1) AND (party_size_max IS NULL OR party_size_max >= COALESCE(party_size_min, 1))),
	CONSTRAINT "product_booking_configs_guest_terms_check" CHECK((minimum_guest_age IS NULL OR minimum_guest_age >= 0) AND accessibility_contact_required IN (0, 1)),
	CONSTRAINT "product_booking_configs_payment_basis_check" CHECK(payment_basis IN ('per_guest', 'per_booking') AND (payment_min_party_size IS NULL OR payment_min_party_size >= 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_booking_configs_org_product_unique` ON `product_booking_configs` (`organization_id`,`product_id`);--> statement-breakpoint
CREATE TABLE `product_channel_mappings` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`provider` text NOT NULL,
	`property_id` text,
	`room_type_id` text,
	`rate_plan_id` text,
	`import_stage` text NOT NULL,
	`import_property` text,
	`enabled` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`product_id`, `provider`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `product_stay_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_channel_mappings_provider_check" CHECK(provider = 'channex'),
	CONSTRAINT "product_channel_mappings_stage_check" CHECK(import_stage IN ('property', 'room', 'rate', 'inventory', 'verify_inventory', 'complete')),
	CONSTRAINT "product_channel_mappings_ids_check" CHECK((import_stage = 'property' OR property_id IS NOT NULL) AND (import_stage IN ('property', 'room') OR room_type_id IS NOT NULL) AND (import_stage IN ('property', 'room', 'rate') OR rate_plan_id IS NOT NULL)),
	CONSTRAINT "product_channel_mappings_property_json_check" CHECK(import_property IS NULL OR (json_valid(import_property) AND json_type(import_property) = 'object')),
	CONSTRAINT "product_channel_mappings_enabled_check" CHECK(enabled IN (0, 1) AND (enabled = 0 OR import_stage = 'complete')),
	CONSTRAINT "product_channel_mappings_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_channel_mappings_property_unique` ON `product_channel_mappings` (`provider`,`property_id`) WHERE property_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `product_channel_mappings_room_type_unique` ON `product_channel_mappings` (`provider`,`room_type_id`) WHERE room_type_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `product_channel_mappings_rate_plan_unique` ON `product_channel_mappings` (`provider`,`rate_plan_id`) WHERE rate_plan_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `product_channel_mappings_org_idx` ON `product_channel_mappings` (`organization_id`);--> statement-breakpoint
CREATE TABLE `product_locations` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`location_id` text NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`published` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	PRIMARY KEY(`product_id`, `location_id`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_locations_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "product_locations_active_check" CHECK(active IN (0, 1) AND published IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `product_locations_location_idx` ON `product_locations` (`location_id`,`published`,`active`);--> statement-breakpoint
CREATE UNIQUE INDEX `product_locations_org_product_location_unique` ON `product_locations` (`organization_id`,`product_id`,`location_id`);--> statement-breakpoint
CREATE TABLE `product_nights` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`date` text NOT NULL,
	`closed` integer DEFAULT 0 NOT NULL,
	`min_stay_arrival` integer,
	`max_stay` integer,
	`closed_to_arrival` integer DEFAULT 0 NOT NULL,
	`closed_to_departure` integer DEFAULT 0 NOT NULL,
	`source` text NOT NULL,
	`closed_for_reservation` integer DEFAULT 0 NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_by` text NOT NULL,
	PRIMARY KEY(`product_id`, `date`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `product_stay_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_nights_date_check" CHECK(date(date, '+0 days') IS date),
	CONSTRAINT "product_nights_flags_check" CHECK(closed IN (0, 1) AND closed_to_arrival IN (0, 1) AND closed_to_departure IN (0, 1)),
	CONSTRAINT "product_nights_stay_rules_check" CHECK((min_stay_arrival IS NULL OR min_stay_arrival >= 1) AND (max_stay IS NULL OR max_stay >= 1)),
	CONSTRAINT "product_nights_source_check" CHECK(source IN ('host', 'import')),
	CONSTRAINT "product_nights_updated_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE TABLE `product_publications` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`published` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	PRIMARY KEY(`product_id`, `organization_id`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_publications_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "product_publications_published_check" CHECK(published IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `product_publications_org_idx` ON `product_publications` (`published`);--> statement-breakpoint
CREATE TABLE `product_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`location_id` text,
	`availability_rule_id` text,
	`source_occurrence_key` text,
	`timezone` text NOT NULL,
	`starts_at` text NOT NULL,
	`ends_at` text NOT NULL,
	`capacity` integer,
	`status` text DEFAULT 'scheduled' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `product_booking_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`availability_rule_id`) REFERENCES `product_availability_rules`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "product_sessions_instants_check" CHECK((strftime('%Y-%m-%dT%H:%M:%fZ', starts_at, '+0 days') IS starts_at) AND (strftime('%Y-%m-%dT%H:%M:%fZ', ends_at, '+0 days') IS ends_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "product_sessions_interval_check" CHECK(ends_at > starts_at),
	CONSTRAINT "product_sessions_status_check" CHECK(status IN ('scheduled', 'cancelled')),
	CONSTRAINT "product_sessions_capacity_check" CHECK(capacity IS NULL OR capacity >= 0),
	CONSTRAINT "product_sessions_timezone_check" CHECK(timezone <> '' AND timezone NOT GLOB '*[^A-Za-z0-9/_+-]*')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_sessions_occurrence_unique` ON `product_sessions` (`product_id`,`source_occurrence_key`) WHERE source_occurrence_key IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `product_sessions_location_instant_unique` ON `product_sessions` (`product_id`,`location_id`,`starts_at`) WHERE location_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `product_sessions_online_instant_unique` ON `product_sessions` (`product_id`,`starts_at`) WHERE location_id IS NULL;--> statement-breakpoint
CREATE INDEX `product_sessions_product_start_idx` ON `product_sessions` (`product_id`,`starts_at`,`status`);--> statement-breakpoint
CREATE INDEX `product_sessions_location_start_idx` ON `product_sessions` (`location_id`,`starts_at`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `product_sessions_org_id_unique` ON `product_sessions` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `product_sessions_org_product_id_unique` ON `product_sessions` (`organization_id`,`product_id`,`id`);--> statement-breakpoint
CREATE TABLE `product_stay_accessibility` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`feature_code` text NOT NULL,
	`available` integer NOT NULL,
	PRIMARY KEY(`organization_id`, `product_id`, `feature_code`),
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `product_stay_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_stay_accessibility_feature_check" CHECK(feature_code IN ('disabled_parking_spot', 'path_to_entrance_lit_at_night', 'home_step_free_access', 'home_wide_doorway', 'pool_hoist', 'ceiling_hoist')),
	CONSTRAINT "product_stay_accessibility_available_check" CHECK(available IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `product_stay_configs` (
	`internal_name` text,
	`product_id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`location_id` text NOT NULL,
	`check_in_instructions` text,
	`property_type_group` text,
	`property_type` text,
	`listing_type` text,
	`total_floors` integer,
	`listing_floor` integer,
	`year_built` integer,
	`property_size` real,
	`property_size_unit` text,
	`bedrooms` integer,
	`beds` integer,
	`bathrooms` real,
	`amenities` text DEFAULT '[]' NOT NULL,
	`check_in_method` text,
	`wifi_network` text,
	`wifi_password` text,
	`directions` text,
	`house_manual` text,
	`checkout_instructions` text DEFAULT '[]' NOT NULL,
	`turnover_checklist` text DEFAULT '[]' NOT NULL,
	`offer_cleans_to_all` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`,`location_id`) REFERENCES `product_locations`(`organization_id`,`product_id`,`location_id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "product_stay_configs_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "product_stay_configs_instructions_check" CHECK(check_in_instructions IS NULL OR (length(trim(check_in_instructions)) BETWEEN 1 AND 5000)),
	CONSTRAINT "product_stay_configs_property_type_group_check" CHECK(property_type_group IS NULL OR property_type_group IN ('apartments', 'houses', 'secondary_units', 'unique_homes', 'bnb', 'boutique_hotels_and_more')),
	CONSTRAINT "product_stay_configs_property_type_check" CHECK((property_type IS NULL AND property_type_group IS NULL) OR (property_type IS NOT NULL AND property_type_group IS NOT NULL AND property_type_group || ':' || property_type IN ('apartments:apartment', 'apartments:condominium', 'apartments:serviced_apartment', 'apartments:loft', 'houses:house', 'houses:townhouse', 'houses:bungalow', 'houses:cabin', 'houses:chalet', 'houses:earthhouse', 'houses:hut', 'houses:lighthouse', 'houses:villa', 'houses:dome', 'houses:cottage', 'houses:farmstay', 'houses:houseboat', 'houses:tiny_house', 'secondary_units:guesthouse', 'secondary_units:private_suite', 'secondary_units:farmstay', 'unique_homes:boat', 'unique_homes:castle', 'unique_homes:cave', 'unique_homes:earthhouse', 'unique_homes:hut', 'unique_homes:igloo', 'unique_homes:island', 'unique_homes:lighthouse', 'unique_homes:plane', 'unique_homes:rv', 'unique_homes:tent', 'unique_homes:tipi', 'unique_homes:train', 'unique_homes:treehouse', 'unique_homes:yurt', 'unique_homes:other', 'unique_homes:dome', 'unique_homes:barn', 'unique_homes:campsite', 'unique_homes:farmstay', 'unique_homes:houseboat', 'unique_homes:tiny_house', 'unique_homes:windmill', 'unique_homes:bus', 'unique_homes:holiday_park', 'unique_homes:ranch', 'unique_homes:religious_building', 'unique_homes:riad', 'unique_homes:shipping_container', 'unique_homes:tower', 'bnb:bnb', 'bnb:nature_eco_lodge', 'bnb:farmstay', 'boutique_hotels_and_more:boutique_hotel', 'boutique_hotels_and_more:nature_eco_lodge', 'boutique_hotels_and_more:hostel', 'boutique_hotels_and_more:serviced_apartment', 'boutique_hotels_and_more:aparthotel', 'boutique_hotels_and_more:hotel', 'boutique_hotels_and_more:resort'))),
	CONSTRAINT "product_stay_configs_bedrooms_check" CHECK(bedrooms IS NULL OR bedrooms BETWEEN 0 AND 50),
	CONSTRAINT "product_stay_configs_listing_type_check" CHECK(listing_type IS NULL OR listing_type IN ('entire_place', 'private_room', 'shared_room')),
	CONSTRAINT "product_stay_configs_total_floors_check" CHECK(total_floors IS NULL OR (typeof(total_floors) = 'integer' AND total_floors BETWEEN 1 AND 9007199254740991)),
	CONSTRAINT "product_stay_configs_listing_floor_check" CHECK(listing_floor IS NULL OR (typeof(listing_floor) = 'integer' AND listing_floor BETWEEN 1 AND 9007199254740991 AND (total_floors IS NULL OR listing_floor <= total_floors))),
	CONSTRAINT "product_stay_configs_year_built_check" CHECK(year_built IS NULL OR (typeof(year_built) = 'integer' AND year_built BETWEEN 1 AND 9007199254740991)),
	CONSTRAINT "product_stay_configs_property_size_check" CHECK(property_size IS NULL OR (typeof(property_size) IN ('integer', 'real') AND property_size > 0 AND property_size <= 1.7976931348623157e308)),
	CONSTRAINT "product_stay_configs_property_size_unit_check" CHECK((property_size IS NULL AND property_size_unit IS NULL) OR (property_size IS NOT NULL AND property_size_unit IS NOT NULL AND property_size_unit IN ('square_meters', 'square_feet'))),
	CONSTRAINT "product_stay_configs_beds_check" CHECK(beds IS NULL OR beds >= 0),
	CONSTRAINT "product_stay_configs_bathrooms_check" CHECK(bathrooms IS NULL OR (bathrooms BETWEEN 0 AND 50 AND bathrooms * 2 = CAST(bathrooms * 2 AS INTEGER))),
	CONSTRAINT "product_stay_configs_amenities_check" CHECK(json_valid(amenities) AND json_type(amenities) = 'array'),
	CONSTRAINT "product_stay_configs_check_in_method_check" CHECK(check_in_method IS NULL OR check_in_method IN ('smart_lock', 'keypad', 'lockbox', 'building_staff', 'in_person', 'other')),
	CONSTRAINT "product_stay_configs_wifi_network_check" CHECK(wifi_network IS NULL OR length(trim(wifi_network)) BETWEEN 1 AND 100),
	CONSTRAINT "product_stay_configs_wifi_password_check" CHECK(wifi_password IS NULL OR length(wifi_password) BETWEEN 1 AND 100),
	CONSTRAINT "product_stay_configs_directions_check" CHECK(directions IS NULL OR length(trim(directions)) BETWEEN 1 AND 5000),
	CONSTRAINT "product_stay_configs_house_manual_check" CHECK(house_manual IS NULL OR length(trim(house_manual)) BETWEEN 1 AND 5000),
	CONSTRAINT "product_stay_configs_checkout_instructions_check" CHECK(json_valid(checkout_instructions) AND json_type(checkout_instructions) = 'array')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_stay_configs_org_product_unique` ON `product_stay_configs` (`organization_id`,`product_id`);--> statement-breakpoint
CREATE TABLE `product_stay_photo_room_amenities` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`room_id` text NOT NULL,
	`amenity_code` text NOT NULL,
	PRIMARY KEY(`organization_id`, `product_id`, `room_id`, `amenity_code`),
	FOREIGN KEY (`organization_id`,`product_id`,`room_id`) REFERENCES `product_stay_photo_rooms`(`organization_id`,`product_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_stay_photo_room_amenities_code_check" CHECK(amenity_code IN ('ac', 'dryer', 'essentials', 'heating', 'hot_water', 'kitchen', 'tv', 'washer', 'wireless_internet', 'bathtub', 'bidet', 'body_soap', 'cleaning_products', 'conditioner', 'hair_dryer', 'alfresco_shower', 'shampoo', 'shower_gel', 'bed_linens', 'wardrobe_or_closet', 'clothes_drying_rack', 'extra_pillows_and_blankets', 'hangers', 'iron', 'mosquito_net', 'room_darkening_shades', 'safe', 'arcade_machine', 'batting_cage', 'books', 'bowling_alley', 'climbing_wall', 'ethernet_connection', 'exercise_equipment', 'game_console', 'laser_tag', 'life_size_games', 'mini_golf', 'home_theater', 'piano', 'ping_pong_table', 'pool_table', 'record_player', 'skate_ramp', 'sound_system', 'theme_room', 'baby_bath', 'baby_monitor', 'childrens_bike', 'playroom', 'stair_gates', 'babysitter_recommendations', 'board_games', 'changing_table', 'childrens_books_and_toys', 'childrens_dinnerware', 'crib', 'fireplace_guards', 'high_chair', 'playground', 'outlet_covers', 'pack_n_play_travel_crib', 'table_corner_guards', 'window_guards', 'ceiling_fan', 'fireplace', 'portable_fans', 'carbon_monoxide_detector', 'fire_extinguisher', 'first_aid_kit', 'smoke_detector', 'laptop_friendly_workspace', 'pocket_wifi', 'baking_sheet', 'barbeque_utensils', 'bread_maker', 'blender', 'coffee', 'coffee_maker', 'cooking_basics', 'dining_table', 'dishes_and_silverware', 'dishwasher', 'freezer', 'hot_water_kettle', 'kitchenette', 'microwave', 'mini_fridge', 'oven', 'refrigerator', 'rice_maker', 'stove', 'toaster', 'trash_compacter', 'wine_glasses', 'beach_access', 'lake_access', 'laundromat_nearby', 'private_entrance', 'resort_access', 'ski_in_ski_out', 'waterfront', 'garden_or_backyard', 'bbq_area', 'beach_essentials', 'bicycle', 'boat_slip', 'fire_pit', 'hammock', 'kayak', 'alfresco_dining', 'outdoor_seating', 'outdoor_kitchen', 'patio_or_belcony', 'sun_loungers', 'free_parking', 'street_parking', 'paid_parking_on_premises', 'paid_parking', 'free_parking_off_premises', 'elevator', 'ev_charger', 'hockey_rink', 'gym', 'jacuzzi', 'pool', 'private_living_room', 'sauna', 'single_level_home', 'ebike_charger', 'solar_power', 'recycling', 'composting', 'doorman', 'gated_community', 'breakfast', 'cleaning_before_checkout', 'long_term_stays_allowed', 'luggage_dropoff_allowed', 'bay_view', 'beach_view', 'canal_view', 'city_view', 'courtyard_view', 'desert_view', 'garden_view', 'golf_view', 'harbor_view', 'lake_view', 'marina_view', 'mountain_view', 'ocean_view', 'park_view', 'pool_view', 'resort_view', 'river_view', 'sea_view', 'valley_view', 'vineyard_view', 'landmark_view'))
);
--> statement-breakpoint
CREATE TABLE `product_stay_photo_rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`type` text NOT NULL,
	`details_version` integer DEFAULT 1 NOT NULL,
	`sleeping_arrangements` text,
	`private_attached_bathroom` integer,
	`sort_order` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `product_stay_configs`(`organization_id`,`product_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_stay_photo_rooms_type_check" CHECK(type IN ('art_studio', 'backyard', 'balcony', 'bedroom', 'bowling_alley', 'childrens_playroom', 'courtyard', 'darkroom', 'deck', 'dining_area', 'event_room', 'exterior', 'front_yard', 'full_bathroom', 'full_kitchen', 'game_room', 'garage', 'garden', 'gym', 'half_bathroom', 'hot_tub', 'kitchenette', 'laundry_area', 'library', 'living_room', 'movie_theater', 'music_studio', 'office', 'patio', 'photography_studio', 'pool', 'porch', 'rooftop', 'sunroom', 'terrace', 'theme_room', 'wine_cellar', 'woodshop', 'workshop', 'workspace')),
	CONSTRAINT "product_stay_photo_rooms_order_check" CHECK(sort_order >= 0),
	CONSTRAINT "product_stay_photo_rooms_created_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at),
	CONSTRAINT "product_stay_photo_rooms_details_version_check" CHECK(details_version >= 1),
	CONSTRAINT "product_stay_photo_rooms_sleeping_arrangements_check" CHECK(sleeping_arrangements IS NULL OR (json_valid(sleeping_arrangements) AND json_type(sleeping_arrangements) = 'array')),
	CONSTRAINT "product_stay_photo_rooms_private_bathroom_check" CHECK(private_attached_bathroom IS NULL OR (type = 'bedroom' AND private_attached_bathroom IN (0, 1)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_stay_photo_rooms_scope_id_unique` ON `product_stay_photo_rooms` (`organization_id`,`product_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `product_stay_photo_rooms_scope_order_unique` ON `product_stay_photo_rooms` (`organization_id`,`product_id`,`sort_order`);--> statement-breakpoint
CREATE TABLE `product_stay_room_accessibility` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`room_id` text NOT NULL,
	`feature_code` text NOT NULL,
	`available` integer NOT NULL,
	PRIMARY KEY(`organization_id`, `product_id`, `room_id`, `feature_code`),
	FOREIGN KEY (`organization_id`,`product_id`,`room_id`) REFERENCES `product_stay_photo_rooms`(`organization_id`,`product_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_stay_room_accessibility_feature_check" CHECK(feature_code IN ('step_free_access', 'wide_doorway')),
	CONSTRAINT "product_stay_room_accessibility_available_check" CHECK(available IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `product_variants` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`name` text NOT NULL,
	`sku` text,
	`active` integer DEFAULT 1 NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`option_values` text DEFAULT '[]' NOT NULL,
	`media_asset_id` text,
	`weight_grams` integer,
	`length_mm` integer,
	`width_mm` integer,
	`height_mm` integer,
	`hs_code` text,
	`country_of_origin` text,
	`inventory_tracked` integer DEFAULT 0 NOT NULL,
	`inventory_policy` text DEFAULT 'deny' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "product_variants_option_values_check" CHECK(json_valid(option_values) AND json_type(option_values) = 'array' AND json_array_length(option_values) <= 3),
	CONSTRAINT "product_variants_package_check" CHECK((weight_grams IS NULL OR weight_grams > 0) AND (length_mm IS NULL OR length_mm > 0) AND (width_mm IS NULL OR width_mm > 0) AND (height_mm IS NULL OR height_mm > 0)
		AND (hs_code IS NULL OR (length(hs_code) BETWEEN 6 AND 12 AND hs_code NOT GLOB '*[^0-9.]*'))
		AND (country_of_origin IS NULL OR (length(country_of_origin) = 2 AND country_of_origin = upper(country_of_origin) AND country_of_origin NOT GLOB '*[^A-Z]*'))),
	CONSTRAINT "product_variants_inventory_check" CHECK(inventory_tracked IN (0, 1) AND inventory_policy IN ('deny', 'continue')),
	CONSTRAINT "product_variants_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "product_variants_name_not_blank_check" CHECK(trim(name) <> ''),
	CONSTRAINT "product_variants_active_check" CHECK(active IN (0, 1)),
	CONSTRAINT "product_variants_sort_order_check" CHECK(sort_order >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_variants_org_sku_unique` ON `product_variants` (`organization_id`,`sku`) WHERE sku IS NOT NULL;--> statement-breakpoint
CREATE INDEX `product_variants_product_sort_idx` ON `product_variants` (`product_id`,`sort_order`);--> statement-breakpoint
CREATE UNIQUE INDEX `product_variants_org_id_unique` ON `product_variants` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `product_variants_product_id_unique` ON `product_variants` (`organization_id`,`product_id`,`id`);--> statement-breakpoint
CREATE TABLE `products` (
	`kind` text NOT NULL,
	`details_json` text DEFAULT '{}' NOT NULL,
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`active` integer DEFAULT 1 NOT NULL,
	`order_url` text,
	`unit_label` text,
	`marketing_features` text DEFAULT '[]' NOT NULL,
	`metadata` text DEFAULT '{}' NOT NULL,
	`tax_code` text,
	`options` text DEFAULT '[]' NOT NULL,
	`processing_days` integer,
	`made_to_order_days` integer,
	`source` text DEFAULT 'manual' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	`updated_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "products_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)),
	CONSTRAINT "products_name_not_blank_check" CHECK(trim(name) <> ''),
	CONSTRAINT "products_slug_check" CHECK(slug <> '' AND slug = lower(slug) AND slug NOT GLOB '*[^a-z0-9-]*' AND slug NOT LIKE '-%' AND slug NOT LIKE '%-' AND slug NOT LIKE '%--%'),
	CONSTRAINT "products_active_check" CHECK(active IN (0, 1)),
	CONSTRAINT "products_marketing_features_check" CHECK(json_valid(marketing_features) AND json_type(marketing_features) = 'array'),
	CONSTRAINT "products_details_json_check" CHECK(json_valid(details_json) AND json_type(details_json) = 'object'),
	CONSTRAINT "products_metadata_check" CHECK(json_valid(metadata) AND json_type(metadata) = 'object'),
	CONSTRAINT "products_options_check" CHECK(json_valid(options) AND json_type(options) = 'array' AND json_array_length(options) <= 3),
	CONSTRAINT "products_fulfillment_days_check" CHECK((processing_days IS NULL OR processing_days BETWEEN 0 AND 365) AND (made_to_order_days IS NULL OR made_to_order_days BETWEEN 0 AND 365)),
	CONSTRAINT "products_order_url_check" CHECK(order_url IS NULL OR (order_url LIKE 'https://_%' AND instr(order_url, '@') = 0 AND instr(order_url, char(10)) = 0 AND instr(order_url, char(13)) = 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `products_org_id_unique` ON `products` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `products_org_slug_unique` ON `products` (`organization_id`,`slug`);--> statement-breakpoint
CREATE TABLE `public_resource_cache_invalidations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`reason` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`processed_at` text,
	`last_error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "public_resource_cache_invalidations_instants_check" CHECK((processed_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', processed_at, '+0 days') IS processed_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at))
);
--> statement-breakpoint
CREATE INDEX `public_resource_cache_invalidations_status_idx` ON `public_resource_cache_invalidations` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `public_resource_cache_invalidations_org_idx` ON `public_resource_cache_invalidations` (`organization_id`,`status`);--> statement-breakpoint
CREATE TABLE `rate_limits` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text,
	CONSTRAINT "rate_limits_instants_check" CHECK((updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at) AND (expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', expires_at, '+0 days') IS expires_at))
);
--> statement-breakpoint
CREATE INDEX `idx_rate_limits_expires` ON `rate_limits` (`expires_at`);--> statement-breakpoint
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
CREATE TABLE `review_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`location_id` text,
	`booking_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`token` text,
	`expires_at` text NOT NULL,
	`first_sent_at` text,
	`reminder_sent_at` text,
	`submitted_at` text,
	`clicked_at` text,
	`revoked_at` text,
	`send_count` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`user_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`location_id`) REFERENCES `business_locations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "review_requests_instants_check" CHECK((expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', expires_at, '+0 days') IS expires_at) AND (first_sent_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', first_sent_at, '+0 days') IS first_sent_at) AND (reminder_sent_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', reminder_sent_at, '+0 days') IS reminder_sent_at) AND (submitted_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', submitted_at, '+0 days') IS submitted_at) AND (clicked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', clicked_at, '+0 days') IS clicked_at) AND (revoked_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', revoked_at, '+0 days') IS revoked_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_requests_token_hash_unique` ON `review_requests` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_review_requests_active_booking_unique` ON `review_requests` (`booking_id`) WHERE revoked_at IS NULL AND submitted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `review_requests_submitted_booking_unique` ON `review_requests` (`organization_id`,`booking_id`) WHERE submitted_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_review_requests_send_due` ON `review_requests` (`organization_id`,`first_sent_at`,`reminder_sent_at`,`submitted_at`,`expires_at`);--> statement-breakpoint
CREATE INDEX `review_requests_organization_id_idx` ON `review_requests` (`organization_id`);--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text,
	`location_id` text,
	`booking_id` text,
	`user_id` text,
	`product_id` text,
	`author_name` text,
	`rating` integer NOT NULL,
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
	CONSTRAINT "reviews_rating_check" CHECK(rating BETWEEN 1 AND 5),
	CONSTRAINT "reviews_product_scope_check" CHECK(product_id IS NULL OR organization_id IS NOT NULL),
	CONSTRAINT "reviews_owner_entered_provenance_check" CHECK(source != 'owner_entered' OR (organization_id IS NOT NULL AND location_id IS NULL AND entered_by_user_id IS NOT NULL AND collection_method IS NOT NULL AND publication_authorized = 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_google_review_scope_unique` ON `reviews` (`organization_id`,`location_id`,`google_review_id`);--> statement-breakpoint
CREATE INDEX `reviews_booking_idx` ON `reviews` (`booking_id`);--> statement-breakpoint
CREATE INDEX `reviews_org_user_idx` ON `reviews` (`organization_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `idx_reviews_location_status` ON `reviews` (`location_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_reviews_org_status` ON `reviews` (`status`,`created_at`) WHERE location_id IS NULL;--> statement-breakpoint
CREATE INDEX `idx_reviews_product_status_created` ON `reviews` (`product_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `reviews_organization_id_idx` ON `reviews` (`organization_id`);--> statement-breakpoint
CREATE TABLE `scheduled_guest_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text,
	`booking_id` text,
	`conversation_id` text,
	`task_id` text,
	`author_user_id` text,
	`template_id` text,
	`template_title` text,
	`template_version` integer,
	`body` text NOT NULL,
	`due_at` text,
	`timezone` text,
	`status` text NOT NULL,
	`reason` text,
	`error_code` text,
	`error_field` text,
	`message_id` text,
	`started_at` text,
	`sent_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`conversation_id`) REFERENCES `conversations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`template_id`) REFERENCES `message_templates`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "scheduled_guest_messages_kind_check" CHECK((task_id IS NULL AND author_user_id IS NULL AND conversation_id IS NULL AND product_id IS NOT NULL AND booking_id IS NOT NULL AND template_title IS NOT NULL AND template_version IS NOT NULL AND timezone IS NOT NULL) OR (task_id IS NULL AND author_user_id IS NULL AND conversation_id IS NOT NULL AND product_id IS NOT NULL AND booking_id IS NULL AND template_id IS NOT NULL AND template_title IS NOT NULL AND template_version IS NOT NULL AND timezone IS NOT NULL) OR (task_id IS NULL AND author_user_id IS NOT NULL AND conversation_id IS NOT NULL AND due_at IS NOT NULL AND status <> 'skipped' AND product_id IS NULL AND booking_id IS NULL AND template_id IS NULL AND template_title IS NULL AND template_version IS NULL AND timezone IS NULL) OR (task_id IS NOT NULL AND author_user_id IS NULL AND due_at IS NOT NULL AND status <> 'skipped' AND product_id IS NULL AND booking_id IS NULL AND template_id IS NULL AND template_title IS NULL AND template_version IS NULL AND timezone IS NOT NULL)),
	CONSTRAINT "scheduled_guest_messages_status_check" CHECK(status IN ('pending', 'sending', 'sent', 'failed', 'needs_review', 'cancelled', 'skipped')),
	CONSTRAINT "scheduled_guest_messages_due_check" CHECK(due_at IS NOT NULL OR status IN ('failed', 'skipped')),
	CONSTRAINT "scheduled_guest_messages_error_check" CHECK((status NOT IN ('failed', 'needs_review') OR (length(trim(reason)) > 0 AND length(trim(error_code)) > 0 AND length(trim(error_field)) > 0)) IS TRUE),
	CONSTRAINT "scheduled_guest_messages_sent_check" CHECK(status <> 'sent' OR (sent_at IS NOT NULL AND (message_id IS NOT NULL OR (task_id IS NOT NULL AND conversation_id IS NULL)))),
	CONSTRAINT "scheduled_guest_messages_sending_check" CHECK(status <> 'sending' OR started_at IS NOT NULL),
	CONSTRAINT "scheduled_guest_messages_text_check" CHECK(length(trim(body)) BETWEEN 1 AND 5000 AND (template_title IS NULL OR length(trim(template_title)) BETWEEN 1 AND 100) AND (template_version IS NULL OR template_version >= 1)),
	CONSTRAINT "scheduled_guest_messages_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at AND (due_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', due_at, '+0 days') IS due_at) AND (started_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', started_at, '+0 days') IS started_at) AND (sent_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, '+0 days') IS sent_at))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scheduled_guest_messages_template_booking_unique` ON `scheduled_guest_messages` (`template_id`,`booking_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `scheduled_guest_messages_template_session_unique` ON `scheduled_guest_messages` (`template_id`,`conversation_id`) WHERE booking_id IS NULL AND template_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `scheduled_guest_messages_check_in_unique` ON `scheduled_guest_messages` (`booking_id`) WHERE template_id IS NULL AND template_title = 'Check-in instructions';--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_booking_idx` ON `scheduled_guest_messages` (`booking_id`);--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_conversation_idx` ON `scheduled_guest_messages` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_author_idx` ON `scheduled_guest_messages` (`author_user_id`);--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_due_idx` ON `scheduled_guest_messages` (`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_org_created_idx` ON `scheduled_guest_messages` (`organization_id`,`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expiresAt` integer NOT NULL,
	`token` text NOT NULL,
	`createdAt` integer DEFAULT (unixepoch()) NOT NULL,
	`updatedAt` integer DEFAULT (unixepoch()) NOT NULL,
	`ipAddress` text,
	`userAgent` text,
	`activeOrganizationId` text,
	`impersonatedBy` text,
	`userId` text NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_userId_idx` ON `session` (`userId`);--> statement-breakpoint
CREATE TABLE `shipping_rates` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`shipping_zone_id` text NOT NULL,
	`name` text NOT NULL,
	`currency` text NOT NULL,
	`amount` integer NOT NULL,
	`min_weight_grams` integer,
	`max_weight_grams` integer,
	`min_subtotal` integer,
	`delivery_days_min` integer,
	`delivery_days_max` integer,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`shipping_zone_id`) REFERENCES `shipping_zones`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "shipping_rates_name_check" CHECK(length(trim(name)) BETWEEN 1 AND 100),
	CONSTRAINT "shipping_rates_money_check" CHECK(amount >= 0 AND length(currency) = 3 AND currency = upper(currency) AND (min_subtotal IS NULL OR min_subtotal >= 0)),
	CONSTRAINT "shipping_rates_weight_check" CHECK((min_weight_grams IS NULL OR min_weight_grams >= 0) AND (max_weight_grams IS NULL OR max_weight_grams > 0) AND (min_weight_grams IS NULL OR max_weight_grams IS NULL OR max_weight_grams > min_weight_grams)),
	CONSTRAINT "shipping_rates_delivery_check" CHECK((delivery_days_min IS NULL OR delivery_days_min >= 0) AND (delivery_days_max IS NULL OR delivery_days_max >= 0) AND (delivery_days_min IS NULL OR delivery_days_max IS NULL OR delivery_days_max >= delivery_days_min)),
	CONSTRAINT "shipping_rates_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE INDEX `shipping_rates_zone_idx` ON `shipping_rates` (`shipping_zone_id`,`sort_order`);--> statement-breakpoint
CREATE TABLE `shipping_zones` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`location_id` text NOT NULL,
	`name` text NOT NULL,
	`countries` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "shipping_zones_name_check" CHECK(length(trim(name)) BETWEEN 1 AND 100),
	CONSTRAINT "shipping_zones_countries_check" CHECK(json_valid(countries) AND json_type(countries) = 'array' AND json_array_length(countries) > 0),
	CONSTRAINT "shipping_zones_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at)
);
--> statement-breakpoint
CREATE INDEX `shipping_zones_location_idx` ON `shipping_zones` (`organization_id`,`location_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `shipping_zones_org_id_unique` ON `shipping_zones` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `stay_home_setup_drafts` (
	`organization_id` text NOT NULL,
	`member_id` text NOT NULL,
	`payload_json` text NOT NULL,
	`revision` text NOT NULL,
	PRIMARY KEY(`organization_id`, `member_id`),
	FOREIGN KEY (`member_id`,`organization_id`) REFERENCES `member`(`id`,`organizationId`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "stay_home_setup_drafts_payload_check" CHECK(json_valid(payload_json) AND json_type(payload_json) IS 'object')
);
--> statement-breakpoint
CREATE TABLE `stay_nights` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`date` text NOT NULL,
	`booking_id` text NOT NULL,
	PRIMARY KEY(`booking_id`, `date`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`product_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`product_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "stay_nights_date_check" CHECK(date(date, '+0 days') IS date)
);
--> statement-breakpoint
CREATE INDEX `stay_nights_home_date_idx` ON `stay_nights` (`product_id`,`date`);--> statement-breakpoint
CREATE TABLE `stripe_connected_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`stripe_account_id` text,
	`country` text,
	`livemode` integer NOT NULL,
	`status` text DEFAULT 'creating' NOT NULL,
	`card_payments_status` text,
	`surcharge_basis_points` integer,
	`requirements_json` text DEFAULT '[]' NOT NULL,
	`stripe_refreshed_at` text,
	`last_error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "stripe_connected_accounts_country_check" CHECK(country IS NULL OR (length(country) = 2 AND country = upper(country) AND country NOT GLOB '*[^A-Z]*')),
	CONSTRAINT "stripe_connected_accounts_livemode_check" CHECK(livemode IN (0, 1)),
	CONSTRAINT "stripe_connected_accounts_status_check" CHECK(status IN ('creating', 'creation_failed', 'action_required', 'pending_review', 'restricted', 'ready')),
	CONSTRAINT "stripe_connected_accounts_capability_check" CHECK(card_payments_status IS NULL OR card_payments_status IN ('active', 'pending', 'restricted', 'unsupported')),
	CONSTRAINT "stripe_connected_accounts_requirements_check" CHECK(json_valid(requirements_json) AND json_type(requirements_json) = 'array'),
	CONSTRAINT "stripe_connected_accounts_identity_check" CHECK((stripe_account_id IS NULL AND status IN ('creating', 'creation_failed')) OR (trim(stripe_account_id) <> '' AND status IN ('action_required', 'pending_review', 'restricted', 'ready'))),
	CONSTRAINT "stripe_connected_accounts_instants_check" CHECK((stripe_refreshed_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', stripe_refreshed_at, '+0 days') IS stripe_refreshed_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stripe_connected_accounts_stripe_account_id_unique` ON `stripe_connected_accounts` (`stripe_account_id`);--> statement-breakpoint
CREATE INDEX `stripe_connected_accounts_status_idx` ON `stripe_connected_accounts` (`status`,`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `stripe_connected_accounts_org_unique` ON `stripe_connected_accounts` (`organization_id`);--> statement-breakpoint
CREATE TABLE `stripe_connected_customers` (
	`user_id` text NOT NULL,
	`stripe_account_id` text NOT NULL,
	`livemode` integer NOT NULL,
	`stripe_customer_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `stripe_account_id`, `livemode`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `stripe_ga4_subscription_intents` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`stripe_subscription_id` text,
	`action` text NOT NULL,
	`attribution_json` text,
	`client_id` text,
	`session_id` text,
	`session_captured_at` integer,
	`previous_price_id` text,
	`new_price_id` text,
	`effective_timing` text DEFAULT 'immediate' NOT NULL,
	`source` text DEFAULT 'browser' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`lifecycle_sent_at` text,
	`consumed_at` text,
	`consumed_event_id` text,
	`expires_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "stripe_ga4_subscription_intents_attribution_check" CHECK(attribution_json IS NULL OR (json_valid(attribution_json) AND json_type(attribution_json) IS 'object')),
	CONSTRAINT "stripe_ga4_subscription_intents_instants_check" CHECK((lifecycle_sent_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', lifecycle_sent_at, '+0 days') IS lifecycle_sent_at) AND (consumed_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', consumed_at, '+0 days') IS consumed_at) AND (expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', expires_at, '+0 days') IS expires_at) AND (created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at))
);
--> statement-breakpoint
CREATE INDEX `stripe_ga4_subscription_intents_subscription_idx` ON `stripe_ga4_subscription_intents` (`stripe_subscription_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `stripe_ga4_subscription_intents_organization_idx` ON `stripe_ga4_subscription_intents` (`organization_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `stripe_ga4_subscription_intents_expiry_idx` ON `stripe_ga4_subscription_intents` (`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `stripe_ga4_subscription_intents_retention_idx` ON `stripe_ga4_subscription_intents` (`consumed_at`) WHERE status = 'consumed';--> statement-breakpoint
CREATE TABLE `stripe_webhook_events` (
	`id` text PRIMARY KEY NOT NULL,
	`stripe_event_id` text NOT NULL,
	`event_type` text,
	`processor` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`payload` text,
	`error` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "stripe_webhook_events_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at)),
	CONSTRAINT "stripe_webhook_events_payload_check" CHECK(payload IS NULL OR (json_valid(payload)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stripe_webhook_events_stripe_event_id_unique` ON `stripe_webhook_events` (`stripe_event_id`);--> statement-breakpoint
CREATE TABLE `subscription` (
	`id` text PRIMARY KEY NOT NULL,
	`plan` text NOT NULL,
	`referenceId` text NOT NULL,
	`stripeCustomerId` text,
	`stripeSubscriptionId` text,
	`status` text DEFAULT 'incomplete' NOT NULL,
	`periodStart` integer,
	`periodEnd` integer,
	`trialStart` integer,
	`trialEnd` integer,
	`cancelAtPeriodEnd` integer DEFAULT 0 NOT NULL,
	`cancelAt` integer,
	`canceledAt` integer,
	`endedAt` integer,
	`seats` integer,
	`billingInterval` text,
	`stripeScheduleId` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subscription_stripeSubscriptionId_unique` ON `subscription` (`stripeSubscriptionId`);--> statement-breakpoint
CREATE INDEX `subscription_referenceId_idx` ON `subscription` (`referenceId`);--> statement-breakpoint
CREATE INDEX `subscription_status_idx` ON `subscription` (`status`);--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`kind` text NOT NULL,
	`subject_type` text,
	`subject_id` text,
	`product_id` text,
	`location_id` text,
	`title` text,
	`notes` text,
	`assigned_member_id` text,
	`claim_role` text,
	`accepted_member_id` text,
	`accepted_at` text,
	`starts_at` text,
	`due_at` text,
	`timezone` text NOT NULL,
	`status` text NOT NULL,
	`closed_at` text,
	`closed_by_user_id` text,
	`dedupe_key` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_by_user_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`closed_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`product_id`) REFERENCES `products`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "tasks_kind_check" CHECK(kind IN ('turnover', 'message_delivery', 'booking_review', 'booking_change', 'custom', 'stay_ready', 'consultation_prep', 'consultation_follow_up', 'maintenance', 'order_fulfillment', 'payment_due')
    AND (subject_type IS NULL) = (subject_id IS NULL)
    AND (kind <> 'payment_due' OR subject_type IS 'booking')
    AND (subject_type IS NULL OR subject_type IN ('scheduled_guest_message', 'booking', 'product_session', 'message', 'order'))
    AND (kind = 'order_fulfillment') = (subject_type IS 'order')
    AND (kind <> 'custom' OR subject_type IS NULL)
    AND (subject_type IS NOT 'message' OR kind = 'maintenance')
    AND (kind <> 'maintenance' OR ((subject_type IS NULL OR subject_type = 'message') AND title IS NOT NULL AND location_id IS NOT NULL AND claim_role IS NULL))),
	CONSTRAINT "tasks_text_check" CHECK((title IS NULL OR length(trim(title)) BETWEEN 1 AND 200) AND (kind <> 'custom' OR title IS NOT NULL)
    AND (notes IS NULL OR length(trim(notes)) BETWEEN 1 AND 5000)
    AND length(trim(dedupe_key)) > 0 AND timezone <> '' AND timezone NOT GLOB '*[^A-Za-z0-9/_+-]*'),
	CONSTRAINT "tasks_window_check" CHECK(starts_at IS NULL OR due_at IS NULL OR starts_at <= due_at),
	CONSTRAINT "tasks_status_check" CHECK(status IN ('open', 'done', 'skipped', 'cancelled') AND (status = 'open') = (closed_at IS NULL) AND (status <> 'open' OR closed_by_user_id IS NULL) AND version >= 1),
	CONSTRAINT "tasks_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at AND (starts_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', starts_at, '+0 days') IS starts_at) AND (due_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', due_at, '+0 days') IS due_at) AND (closed_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', closed_at, '+0 days') IS closed_at))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tasks_dedupe_key_unique` ON `tasks` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `tasks_status_due_idx` ON `tasks` (`organization_id`,`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `tasks_member_status_due_idx` ON `tasks` (`organization_id`,`assigned_member_id`,`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `tasks_subject_idx` ON `tasks` (`subject_type`,`subject_id`);--> statement-breakpoint
CREATE TABLE `usage_events` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`activity_organization_id` text GENERATED ALWAYS AS (CASE WHEN provider_occurred_at IS NULL THEN organization_id END) VIRTUAL,
	`payment_id` text,
	`billing_basis_json` text,
	`provider_occurred_at` text,
	`delivery_at` text,
	`error` text,
	`resource` text NOT NULL,
	`source` text NOT NULL,
	`provider` text,
	`channel` text,
	`session_id` text,
	`quantity` integer NOT NULL,
	`unit` text NOT NULL,
	`metadata_json` text,
	`idempotency_key` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`activity_organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "usage_events_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at)),
	CONSTRAINT "usage_events_metadata_json_check" CHECK(metadata_json IS NULL OR (json_valid(metadata_json))),
	CONSTRAINT "usage_events_meter_check" CHECK((provider_occurred_at IS NULL AND payment_id IS NULL AND billing_basis_json IS NULL AND delivery_at IS NULL AND error IS NULL)
	  OR (provider_occurred_at IS NOT NULL AND resource IN ('captured_volume', 'stripe_cost', 'stripe_cost_adjustment', 'ad_spend') AND length(unit) = 3 AND unit = upper(unit)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `usage_events_organization_id_idempotency_key_unique` ON `usage_events` (`organization_id`,`idempotency_key`) WHERE provider_occurred_at IS NULL;--> statement-breakpoint
CREATE INDEX `usage_events_organization_resource_created_idx` ON `usage_events` (`organization_id`,`resource`,`created_at`);--> statement-breakpoint
CREATE INDEX `usage_events_org_created_idx` ON `usage_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `usage_events_activity_org_idx` ON `usage_events` (`activity_organization_id`);--> statement-breakpoint
CREATE INDEX `usage_events_pending_meter_idx` ON `usage_events` (`organization_id`,`created_at`) WHERE provider_occurred_at IS NOT NULL AND delivery_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `usage_events_meter_key_unique` ON `usage_events` (`idempotency_key`) WHERE provider_occurred_at IS NOT NULL;--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`emailVerified` integer DEFAULT 0 NOT NULL,
	`image` text,
	`phoneNumber` text,
	`phoneNumberVerified` integer DEFAULT 0 NOT NULL,
	`role` text DEFAULT 'user',
	`banned` integer DEFAULT 0,
	`banReason` text,
	`banExpires` integer,
	`isAnonymous` integer DEFAULT 0 NOT NULL,
	`stripeCustomerId` text,
	`createdAt` integer DEFAULT (unixepoch()) NOT NULL,
	`updatedAt` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `user_phoneNumber_unique` ON `user` (`phoneNumber`);--> statement-breakpoint
CREATE TABLE `user_notification_preferences` (
	`user_id` text NOT NULL,
	`category` text NOT NULL,
	`email_enabled` integer NOT NULL,
	`whatsapp_enabled` integer NOT NULL,
	`push_enabled` integer NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	PRIMARY KEY(`user_id`, `category`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "user_notification_preferences_category_check" CHECK(category IN ('account_security', 'reservations_bookings', 'messages', 'tasks', 'reviews', 'review_requests', 'organization_and_billing', 'product_news')),
	CONSTRAINT "user_notification_preferences_updated_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at),
	CONSTRAINT "user_notification_preferences_account_security_check" CHECK(category != 'account_security' OR email_enabled = 1)
);
--> statement-breakpoint
CREATE TABLE `user_workspace_state` (
	`user_id` text PRIMARY KEY NOT NULL,
	`organization_id` text,
	`location_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`whatsapp_pending_confirmation` text,
	`whatsapp_last_inbound_id` text,
	`whatsapp_updated_at` text,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`location_id`) REFERENCES `business_locations`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "user_workspace_state_instants_check" CHECK((created_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at) AND (updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at) AND (whatsapp_updated_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', whatsapp_updated_at, '+0 days') IS whatsapp_updated_at)),
	CONSTRAINT "user_workspace_state_whatsapp_pending_check" CHECK(whatsapp_pending_confirmation IS NULL OR (json_valid(whatsapp_pending_confirmation) AND json_type(whatsapp_pending_confirmation) IS 'object'))
);
--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expiresAt` integer NOT NULL,
	`createdAt` integer DEFAULT (unixepoch()) NOT NULL,
	`updatedAt` integer DEFAULT (unixepoch()) NOT NULL
);
--> statement-breakpoint
CREATE VIEW `occupied_stay_nights` AS 
  SELECT n.organization_id, n.product_id, n.date, n.booking_id FROM stay_nights n
  UNION ALL
  SELECT n.organization_id, b.booked_product_id, n.date, n.booking_id FROM bookings b
  JOIN stay_nights n ON n.organization_id = b.organization_id AND n.booking_id = b.id
  WHERE b.status = 'confirmed' AND b.booked_product_id IS NOT NULL AND b.booked_product_id <> n.product_id
;--> statement-breakpoint
CREATE VIEW `search_character_folds` AS SELECT '{"65":"a","66":"b","67":"c","68":"d","69":"e","70":"f","71":"g","72":"h","73":"i","74":"j","75":"k","76":"l","77":"m","78":"n","79":"o","80":"p","81":"q","82":"r","83":"s","84":"t","85":"u","86":"v","87":"w","88":"x","89":"y","90":"z","181":"μ","192":"a","193":"a","194":"a","195":"a","196":"a","197":"a","198":"æ","199":"c","200":"e","201":"e","202":"e","203":"e","204":"i","205":"i","206":"i","207":"i","208":"ð","209":"n","210":"o","211":"o","212":"o","213":"o","214":"o","216":"ø","217":"u","218":"u","219":"u","220":"u","221":"y","222":"þ","223":"ss","224":"a","225":"a","226":"a","227":"a","228":"a","229":"a","231":"c","232":"e","233":"e","234":"e","235":"e","236":"i","237":"i","238":"i","239":"i","241":"n","242":"o","243":"o","244":"o","245":"o","246":"o","249":"u","250":"u","251":"u","252":"u","253":"y","255":"y","256":"a","257":"a","258":"a","259":"a","260":"a","261":"a","262":"c","263":"c","264":"c","265":"c","266":"c","267":"c","268":"c","269":"c","270":"d","271":"d","272":"đ","274":"e","275":"e","276":"e","277":"e","278":"e","279":"e","280":"e","281":"e","282":"e","283":"e","284":"g","285":"g","286":"g","287":"g","288":"g","289":"g","290":"g","291":"g","292":"h","293":"h","294":"ħ","296":"i","297":"i","298":"i","299":"i","300":"i","301":"i","302":"i","303":"i","304":"i","306":"ĳ","308":"j","309":"j","310":"k","311":"k","313":"l","314":"l","315":"l","316":"l","317":"l","318":"l","319":"ŀ","321":"ł","323":"n","324":"n","325":"n","326":"n","327":"n","328":"n","329":"ʼn","330":"ŋ","332":"o","333":"o","334":"o","335":"o","336":"o","337":"o","338":"œ","340":"r","341":"r","342":"r","343":"r","344":"r","345":"r","346":"s","347":"s","348":"s","349":"s","350":"s","351":"s","352":"s","353":"s","354":"t","355":"t","356":"t","357":"t","358":"ŧ","360":"u","361":"u","362":"u","363":"u","364":"u","365":"u","366":"u","367":"u","368":"u","369":"u","370":"u","371":"u","372":"w","373":"w","374":"y","375":"y","376":"y","377":"z","378":"z","379":"z","380":"z","381":"z","382":"z","383":"s","385":"ɓ","386":"ƃ","388":"ƅ","390":"ɔ","391":"ƈ","393":"ɖ","394":"ɗ","395":"ƌ","398":"ǝ","399":"ə","400":"ɛ","401":"ƒ","403":"ɠ","404":"ɣ","406":"ɩ","407":"ɨ","408":"ƙ","412":"ɯ","413":"ɲ","415":"ɵ","416":"o","417":"o","418":"ƣ","420":"ƥ","422":"ʀ","423":"ƨ","425":"ʃ","428":"ƭ","430":"ʈ","431":"u","432":"u","433":"ʊ","434":"ʋ","435":"ƴ","437":"ƶ","439":"ʒ","440":"ƹ","444":"ƽ","452":"ǆ","453":"ǆ","455":"ǉ","456":"ǉ","458":"ǌ","459":"ǌ","461":"a","462":"a","463":"i","464":"i","465":"o","466":"o","467":"u","468":"u","469":"u","470":"u","471":"u","472":"u","473":"u","474":"u","475":"u","476":"u","478":"a","479":"a","480":"a","481":"a","482":"æ","483":"æ","484":"ǥ","486":"g","487":"g","488":"k","489":"k","490":"o","491":"o","492":"o","493":"o","494":"ʒ","495":"ʒ","496":"j","497":"ǳ","498":"ǳ","500":"g","501":"g","502":"ƕ","503":"ƿ","504":"n","505":"n","506":"a","507":"a","508":"æ","509":"æ","510":"ø","511":"ø","512":"a","513":"a","514":"a","515":"a","516":"e","517":"e","518":"e","519":"e","520":"i","521":"i","522":"i","523":"i","524":"o","525":"o","526":"o","527":"o","528":"r","529":"r","530":"r","531":"r","532":"u","533":"u","534":"u","535":"u","536":"s","537":"s","538":"t","539":"t","540":"ȝ","542":"h","543":"h","544":"ƞ","546":"ȣ","548":"ȥ","550":"a","551":"a","552":"e","553":"e","554":"o","555":"o","556":"o","557":"o","558":"o","559":"o","560":"o","561":"o","562":"y","563":"y","570":"ⱥ","571":"ȼ","573":"ƚ","574":"ⱦ","577":"ɂ","579":"ƀ","580":"ʉ","581":"ʌ","582":"ɇ","584":"ɉ","586":"ɋ","588":"ɍ","590":"ɏ","768":"","769":"","770":"","771":"","772":"","773":"","774":"","775":"","776":"","777":"","778":"","779":"","780":"","781":"","782":"","783":"","784":"","785":"","786":"","787":"","788":"","789":"","790":"","791":"","792":"","793":"","794":"","795":"","796":"","797":"","798":"","799":"","800":"","801":"","802":"","803":"","804":"","805":"","806":"","807":"","808":"","809":"","810":"","811":"","812":"","813":"","814":"","815":"","816":"","817":"","818":"","819":"","820":"","821":"","822":"","823":"","824":"","825":"","826":"","827":"","828":"","829":"","830":"","831":"","832":"","833":"","834":"","835":"","836":"","837":"ι","838":"","839":"","840":"","841":"","842":"","843":"","844":"","845":"","846":"","847":"","848":"","849":"","850":"","851":"","852":"","853":"","854":"","855":"","856":"","857":"","858":"","859":"","860":"","861":"","862":"","863":"","864":"","865":"","866":"","867":"","868":"","869":"","870":"","871":"","872":"","873":"","874":"","875":"","876":"","877":"","878":"","879":"","880":"ͱ","882":"ͳ","884":"ʹ","886":"ͷ","894":";","895":"ϳ","901":"¨","902":"α","903":"·","904":"ε","905":"η","906":"ι","908":"ο","910":"υ","911":"ω","912":"ι","913":"α","914":"β","915":"γ","916":"δ","917":"ε","918":"ζ","919":"η","920":"θ","921":"ι","922":"κ","923":"λ","924":"μ","925":"ν","926":"ξ","927":"ο","928":"π","929":"ρ","931":"σ","932":"τ","933":"υ","934":"φ","935":"χ","936":"ψ","937":"ω","938":"ι","939":"υ","940":"α","941":"ε","942":"η","943":"ι","944":"υ","962":"σ","970":"ι","971":"υ","972":"ο","973":"υ","974":"ω","975":"ϗ","976":"β","977":"θ","979":"ϒ","980":"ϒ","981":"φ","982":"π","984":"ϙ","986":"ϛ","988":"ϝ","990":"ϟ","992":"ϡ","994":"ϣ","996":"ϥ","998":"ϧ","1000":"ϩ","1002":"ϫ","1004":"ϭ","1006":"ϯ","1008":"κ","1009":"ρ","1012":"θ","1013":"ε","1015":"ϸ","1017":"ϲ","1018":"ϻ","1021":"ͻ","1022":"ͼ","1023":"ͽ","1024":"е","1025":"е","1026":"ђ","1027":"г","1028":"є","1029":"ѕ","1030":"і","1031":"і","1032":"ј","1033":"љ","1034":"њ","1035":"ћ","1036":"к","1037":"и","1038":"у","1039":"џ","1040":"а","1041":"б","1042":"в","1043":"г","1044":"д","1045":"е","1046":"ж","1047":"з","1048":"и","1049":"и","1050":"к","1051":"л","1052":"м","1053":"н","1054":"о","1055":"п","1056":"р","1057":"с","1058":"т","1059":"у","1060":"ф","1061":"х","1062":"ц","1063":"ч","1064":"ш","1065":"щ","1066":"ъ","1067":"ы","1068":"ь","1069":"э","1070":"ю","1071":"я","1081":"и","1104":"е","1105":"е","1107":"г","1111":"і","1116":"к","1117":"и","1118":"у","1120":"ѡ","1122":"ѣ","1124":"ѥ","1126":"ѧ","1128":"ѩ","1130":"ѫ","1132":"ѭ","1134":"ѯ","1136":"ѱ","1138":"ѳ","1140":"ѵ","1142":"ѵ","1143":"ѵ","1144":"ѹ","1146":"ѻ","1148":"ѽ","1150":"ѿ","1152":"ҁ","1155":"","1156":"","1157":"","1158":"","1159":"","1160":"","1161":"","1162":"ҋ","1164":"ҍ","1166":"ҏ","1168":"ґ","1170":"ғ","1172":"ҕ","1174":"җ","1176":"ҙ","1178":"қ","1180":"ҝ","1182":"ҟ","1184":"ҡ","1186":"ң","1188":"ҥ","1190":"ҧ","1192":"ҩ","1194":"ҫ","1196":"ҭ","1198":"ү","1200":"ұ","1202":"ҳ","1204":"ҵ","1206":"ҷ","1208":"ҹ","1210":"һ","1212":"ҽ","1214":"ҿ","1216":"ӏ","1217":"ж","1218":"ж","1219":"ӄ","1221":"ӆ","1223":"ӈ","1225":"ӊ","1227":"ӌ","1229":"ӎ","1232":"а","1233":"а","1234":"а","1235":"а","1236":"ӕ","1238":"е","1239":"е","1240":"ә","1242":"ә","1243":"ә","1244":"ж","1245":"ж","1246":"з","1247":"з","1248":"ӡ","1250":"и","1251":"и","1252":"и","1253":"и","1254":"о","1255":"о","1256":"ө","1258":"ө","1259":"ө","1260":"э","1261":"э","1262":"у","1263":"у","1264":"у","1265":"у","1266":"у","1267":"у","1268":"ч","1269":"ч","1270":"ӷ","1272":"ы","1273":"ы","1274":"ӻ","1276":"ӽ","1278":"ӿ","1280":"ԁ","1282":"ԃ","1284":"ԅ","1286":"ԇ","1288":"ԉ","1290":"ԋ","1292":"ԍ","1294":"ԏ","1296":"ԑ","1298":"ԓ","1300":"ԕ","1302":"ԗ","1304":"ԙ","1306":"ԛ","1308":"ԝ","1310":"ԟ","1312":"ԡ","1314":"ԣ","1316":"ԥ","1318":"ԧ","1320":"ԩ","1322":"ԫ","1324":"ԭ","1326":"ԯ","1329":"ա","1330":"բ","1331":"գ","1332":"դ","1333":"ե","1334":"զ","1335":"է","1336":"ը","1337":"թ","1338":"ժ","1339":"ի","1340":"լ","1341":"խ","1342":"ծ","1343":"կ","1344":"հ","1345":"ձ","1346":"ղ","1347":"ճ","1348":"մ","1349":"յ","1350":"ն","1351":"շ","1352":"ո","1353":"չ","1354":"պ","1355":"ջ","1356":"ռ","1357":"ս","1358":"վ","1359":"տ","1360":"ր","1361":"ց","1362":"ւ","1363":"փ","1364":"ք","1365":"օ","1366":"ֆ","1415":"եւ","1425":"","1426":"","1427":"","1428":"","1429":"","1430":"","1431":"","1432":"","1433":"","1434":"","1435":"","1436":"","1437":"","1438":"","1439":"","1440":"","1441":"","1442":"","1443":"","1444":"","1445":"","1446":"","1447":"","1448":"","1449":"","1450":"","1451":"","1452":"","1453":"","1454":"","1455":"","1456":"","1457":"","1458":"","1459":"","1460":"","1461":"","1462":"","1463":"","1464":"","1465":"","1466":"","1467":"","1468":"","1469":"","1471":"","1473":"","1474":"","1476":"","1477":"","1479":"","1552":"","1553":"","1554":"","1555":"","1556":"","1557":"","1558":"","1559":"","1560":"","1561":"","1562":"","1570":"ا","1571":"ا","1572":"و","1573":"ا","1574":"ي","1611":"","1612":"","1613":"","1614":"","1615":"","1616":"","1617":"","1618":"","1619":"","1620":"","1621":"","1622":"","1623":"","1624":"","1625":"","1626":"","1627":"","1628":"","1629":"","1630":"","1631":"","1648":"","1728":"ە","1730":"ہ","1747":"ے","1750":"","1751":"","1752":"","1753":"","1754":"","1755":"","1756":"","1759":"","1760":"","1761":"","1762":"","1763":"","1764":"","1767":"","1768":"","1770":"","1771":"","1772":"","1773":"","1809":"","1840":"","1841":"","1842":"","1843":"","1844":"","1845":"","1846":"","1847":"","1848":"","1849":"","1850":"","1851":"","1852":"","1853":"","1854":"","1855":"","1856":"","1857":"","1858":"","1859":"","1860":"","1861":"","1862":"","1863":"","1864":"","1865":"","1866":"","1958":"","1959":"","1960":"","1961":"","1962":"","1963":"","1964":"","1965":"","1966":"","1967":"","1968":"","2027":"","2028":"","2029":"","2030":"","2031":"","2032":"","2033":"","2034":"","2035":"","2045":"","2070":"","2071":"","2072":"","2073":"","2075":"","2076":"","2077":"","2078":"","2079":"","2080":"","2081":"","2082":"","2083":"","2085":"","2086":"","2087":"","2089":"","2090":"","2091":"","2092":"","2093":"","2137":"","2138":"","2139":"","2199":"","2200":"","2201":"","2202":"","2203":"","2204":"","2205":"","2206":"","2207":"","2250":"","2251":"","2252":"","2253":"","2254":"","2255":"","2256":"","2257":"","2258":"","2259":"","2260":"","2261":"","2262":"","2263":"","2264":"","2265":"","2266":"","2267":"","2268":"","2269":"","2270":"","2271":"","2272":"","2273":"","2275":"","2276":"","2277":"","2278":"","2279":"","2280":"","2281":"","2282":"","2283":"","2284":"","2285":"","2286":"","2287":"","2288":"","2289":"","2290":"","2291":"","2292":"","2293":"","2294":"","2295":"","2296":"","2297":"","2298":"","2299":"","2300":"","2301":"","2302":"","2303":"","2304":"","2305":"","2306":"","2307":"","2345":"न","2353":"र","2356":"ळ","2362":"","2363":"","2364":"","2366":"","2367":"","2368":"","2369":"","2370":"","2371":"","2372":"","2373":"","2374":"","2375":"","2376":"","2377":"","2378":"","2379":"","2380":"","2381":"","2382":"","2383":"","2385":"","2386":"","2387":"","2388":"","2389":"","2390":"","2391":"","2392":"क","2393":"ख","2394":"ग","2395":"ज","2396":"ड","2397":"ढ","2398":"फ","2399":"य","2402":"","2403":"","2433":"","2434":"","2435":"","2492":"","2494":"","2495":"","2496":"","2497":"","2498":"","2499":"","2500":"","2503":"","2504":"","2507":"","2508":"","2509":"","2519":"","2524":"ড","2525":"ঢ","2527":"য","2530":"","2531":"","2558":"","2561":"","2562":"","2563":"","2611":"ਲ","2614":"ਸ","2620":"","2622":"","2623":"","2624":"","2625":"","2626":"","2631":"","2632":"","2635":"","2636":"","2637":"","2641":"","2649":"ਖ","2650":"ਗ","2651":"ਜ","2654":"ਫ","2672":"","2673":"","2677":"","2689":"","2690":"","2691":"","2748":"","2750":"","2751":"","2752":"","2753":"","2754":"","2755":"","2756":"","2757":"","2759":"","2760":"","2761":"","2763":"","2764":"","2765":"","2786":"","2787":"","2810":"","2811":"","2812":"","2813":"","2814":"","2815":"","2817":"","2818":"","2819":"","2876":"","2878":"","2879":"","2880":"","2881":"","2882":"","2883":"","2884":"","2887":"","2888":"","2891":"","2892":"","2893":"","2901":"","2902":"","2903":"","2908":"ଡ","2909":"ଢ","2914":"","2915":"","2946":"","2964":"ஒ","3006":"","3007":"","3008":"","3009":"","3010":"","3014":"","3015":"","3016":"","3018":"","3019":"","3020":"","3021":"","3031":"","3072":"","3073":"","3074":"","3075":"","3076":"","3132":"","3134":"","3135":"","3136":"","3137":"","3138":"","3139":"","3140":"","3142":"","3143":"","3144":"","3146":"","3147":"","3148":"","3149":"","3157":"","3158":"","3170":"","3171":"","3201":"","3202":"","3203":"","3260":"","3262":"","3263":"","3264":"","3265":"","3266":"","3267":"","3268":"","3270":"","3271":"","3272":"","3274":"","3275":"","3276":"","3277":"","3285":"","3286":"","3298":"","3299":"","3315":"","3328":"","3329":"","3330":"","3331":"","3387":"","3388":"","3390":"","3391":"","3392":"","3393":"","3394":"","3395":"","3396":"","3398":"","3399":"","3400":"","3402":"","3403":"","3404":"","3405":"","3415":"","3426":"","3427":"","3457":"","3458":"","3459":"","3530":"","3535":"","3536":"","3537":"","3538":"","3539":"","3540":"","3542":"","3544":"","3545":"","3546":"","3547":"","3548":"","3549":"","3550":"","3551":"","3570":"","3571":"","3633":"","3636":"","3637":"","3638":"","3639":"","3640":"","3641":"","3642":"","3655":"","3656":"","3657":"","3658":"","3659":"","3660":"","3661":"","3662":"","3761":"","3764":"","3765":"","3766":"","3767":"","3768":"","3769":"","3770":"","3771":"","3772":"","3784":"","3785":"","3786":"","3787":"","3788":"","3789":"","3790":"","3864":"","3865":"","3893":"","3895":"","3897":"","3902":"","3903":"","3907":"ག","3917":"ཌ","3922":"ད","3927":"བ","3932":"ཛ","3945":"ཀ","3953":"","3954":"","3955":"","3956":"","3957":"","3958":"","3959":"","3960":"","3961":"","3962":"","3963":"","3964":"","3965":"","3966":"","3967":"","3968":"","3969":"","3970":"","3971":"","3972":"","3974":"","3975":"","3981":"","3982":"","3983":"","3984":"","3985":"","3986":"","3987":"","3988":"","3989":"","3990":"","3991":"","3993":"","3994":"","3995":"","3996":"","3997":"","3998":"","3999":"","4000":"","4001":"","4002":"","4003":"","4004":"","4005":"","4006":"","4007":"","4008":"","4009":"","4010":"","4011":"","4012":"","4013":"","4014":"","4015":"","4016":"","4017":"","4018":"","4019":"","4020":"","4021":"","4022":"","4023":"","4024":"","4025":"","4026":"","4027":"","4028":"","4038":"","4134":"ဥ","4139":"","4140":"","4141":"","4142":"","4143":"","4144":"","4145":"","4146":"","4147":"","4148":"","4149":"","4150":"","4151":"","4152":"","4153":"","4154":"","4155":"","4156":"","4157":"","4158":"","4182":"","4183":"","4184":"","4185":"","4190":"","4191":"","4192":"","4194":"","4195":"","4196":"","4199":"","4200":"","4201":"","4202":"","4203":"","4204":"","4205":"","4209":"","4210":"","4211":"","4212":"","4226":"","4227":"","4228":"","4229":"","4230":"","4231":"","4232":"","4233":"","4234":"","4235":"","4236":"","4237":"","4239":"","4250":"","4251":"","4252":"","4253":"","4256":"ⴀ","4257":"ⴁ","4258":"ⴂ","4259":"ⴃ","4260":"ⴄ","4261":"ⴅ","4262":"ⴆ","4263":"ⴇ","4264":"ⴈ","4265":"ⴉ","4266":"ⴊ","4267":"ⴋ","4268":"ⴌ","4269":"ⴍ","4270":"ⴎ","4271":"ⴏ","4272":"ⴐ","4273":"ⴑ","4274":"ⴒ","4275":"ⴓ","4276":"ⴔ","4277":"ⴕ","4278":"ⴖ","4279":"ⴗ","4280":"ⴘ","4281":"ⴙ","4282":"ⴚ","4283":"ⴛ","4284":"ⴜ","4285":"ⴝ","4286":"ⴞ","4287":"ⴟ","4288":"ⴠ","4289":"ⴡ","4290":"ⴢ","4291":"ⴣ","4292":"ⴤ","4293":"ⴥ","4295":"ⴧ","4301":"ⴭ","4957":"","4958":"","4959":"","5112":"Ᏸ","5113":"Ᏹ","5114":"Ᏺ","5115":"Ᏻ","5116":"Ᏼ","5117":"Ᏽ","5906":"","5907":"","5908":"","5909":"","5938":"","5939":"","5940":"","5970":"","5971":"","6002":"","6003":"","6068":"","6069":"","6070":"","6071":"","6072":"","6073":"","6074":"","6075":"","6076":"","6077":"","6078":"","6079":"","6080":"","6081":"","6082":"","6083":"","6084":"","6085":"","6086":"","6087":"","6088":"","6089":"","6090":"","6091":"","6092":"","6093":"","6094":"","6095":"","6096":"","6097":"","6098":"","6099":"","6109":"","6155":"","6156":"","6157":"","6159":"","6277":"","6278":"","6313":"","6432":"","6433":"","6434":"","6435":"","6436":"","6437":"","6438":"","6439":"","6440":"","6441":"","6442":"","6443":"","6448":"","6449":"","6450":"","6451":"","6452":"","6453":"","6454":"","6455":"","6456":"","6457":"","6458":"","6459":"","6679":"","6680":"","6681":"","6682":"","6683":"","6741":"","6742":"","6743":"","6744":"","6745":"","6746":"","6747":"","6748":"","6749":"","6750":"","6752":"","6753":"","6754":"","6755":"","6756":"","6757":"","6758":"","6759":"","6760":"","6761":"","6762":"","6763":"","6764":"","6765":"","6766":"","6767":"","6768":"","6769":"","6770":"","6771":"","6772":"","6773":"","6774":"","6775":"","6776":"","6777":"","6778":"","6779":"","6780":"","6783":"","6832":"","6833":"","6834":"","6835":"","6836":"","6837":"","6838":"","6839":"","6840":"","6841":"","6842":"","6843":"","6844":"","6845":"","6846":"","6847":"","6848":"","6849":"","6850":"","6851":"","6852":"","6853":"","6854":"","6855":"","6856":"","6857":"","6858":"","6859":"","6860":"","6861":"","6862":"","6863":"","6864":"","6865":"","6866":"","6867":"","6868":"","6869":"","6870":"","6871":"","6872":"","6873":"","6874":"","6875":"","6876":"","6877":"","6880":"","6881":"","6882":"","6883":"","6884":"","6885":"","6886":"","6887":"","6888":"","6889":"","6890":"","6891":"","6912":"","6913":"","6914":"","6915":"","6916":"","6918":"ᬅ","6920":"ᬇ","6922":"ᬉ","6924":"ᬋ","6926":"ᬍ","6930":"ᬑ","6964":"","6965":"","6966":"","6967":"","6968":"","6969":"","6970":"","6971":"","6972":"","6973":"","6974":"","6975":"","6976":"","6977":"","6978":"","6979":"","6980":"","7019":"","7020":"","7021":"","7022":"","7023":"","7024":"","7025":"","7026":"","7027":"","7040":"","7041":"","7042":"","7073":"","7074":"","7075":"","7076":"","7077":"","7078":"","7079":"","7080":"","7081":"","7082":"","7083":"","7084":"","7085":"","7142":"","7143":"","7144":"","7145":"","7146":"","7147":"","7148":"","7149":"","7150":"","7151":"","7152":"","7153":"","7154":"","7155":"","7204":"","7205":"","7206":"","7207":"","7208":"","7209":"","7210":"","7211":"","7212":"","7213":"","7214":"","7215":"","7216":"","7217":"","7218":"","7219":"","7220":"","7221":"","7222":"","7223":"","7296":"в","7297":"д","7298":"о","7299":"с","7300":"т","7301":"т","7302":"ъ","7303":"ѣ","7304":"ꙋ","7305":"ᲊ","7312":"ა","7313":"ბ","7314":"გ","7315":"დ","7316":"ე","7317":"ვ","7318":"ზ","7319":"თ","7320":"ი","7321":"კ","7322":"ლ","7323":"მ","7324":"ნ","7325":"ო","7326":"პ","7327":"ჟ","7328":"რ","7329":"ს","7330":"ტ","7331":"უ","7332":"ფ","7333":"ქ","7334":"ღ","7335":"ყ","7336":"შ","7337":"ჩ","7338":"ც","7339":"ძ","7340":"წ","7341":"ჭ","7342":"ხ","7343":"ჯ","7344":"ჰ","7345":"ჱ","7346":"ჲ","7347":"ჳ","7348":"ჴ","7349":"ჵ","7350":"ჶ","7351":"ჷ","7352":"ჸ","7353":"ჹ","7354":"ჺ","7357":"ჽ","7358":"ჾ","7359":"ჿ","7376":"","7377":"","7378":"","7380":"","7381":"","7382":"","7383":"","7384":"","7385":"","7386":"","7387":"","7388":"","7389":"","7390":"","7391":"","7392":"","7393":"","7394":"","7395":"","7396":"","7397":"","7398":"","7399":"","7400":"","7405":"","7412":"","7415":"","7416":"","7417":"","7616":"","7617":"","7618":"","7619":"","7620":"","7621":"","7622":"","7623":"","7624":"","7625":"","7626":"","7627":"","7628":"","7629":"","7630":"","7631":"","7632":"","7633":"","7634":"","7635":"","7636":"","7637":"","7638":"","7639":"","7640":"","7641":"","7642":"","7643":"","7644":"","7645":"","7646":"","7647":"","7648":"","7649":"","7650":"","7651":"","7652":"","7653":"","7654":"","7655":"","7656":"","7657":"","7658":"","7659":"","7660":"","7661":"","7662":"","7663":"","7664":"","7665":"","7666":"","7667":"","7668":"","7669":"","7670":"","7671":"","7672":"","7673":"","7674":"","7675":"","7676":"","7677":"","7678":"","7679":"","7680":"a","7681":"a","7682":"b","7683":"b","7684":"b","7685":"b","7686":"b","7687":"b","7688":"c","7689":"c","7690":"d","7691":"d","7692":"d","7693":"d","7694":"d","7695":"d","7696":"d","7697":"d","7698":"d","7699":"d","7700":"e","7701":"e","7702":"e","7703":"e","7704":"e","7705":"e","7706":"e","7707":"e","7708":"e","7709":"e","7710":"f","7711":"f","7712":"g","7713":"g","7714":"h","7715":"h","7716":"h","7717":"h","7718":"h","7719":"h","7720":"h","7721":"h","7722":"h","7723":"h","7724":"i","7725":"i","7726":"i","7727":"i","7728":"k","7729":"k","7730":"k","7731":"k","7732":"k","7733":"k","7734":"l","7735":"l","7736":"l","7737":"l","7738":"l","7739":"l","7740":"l","7741":"l","7742":"m","7743":"m","7744":"m","7745":"m","7746":"m","7747":"m","7748":"n","7749":"n","7750":"n","7751":"n","7752":"n","7753":"n","7754":"n","7755":"n","7756":"o","7757":"o","7758":"o","7759":"o","7760":"o","7761":"o","7762":"o","7763":"o","7764":"p","7765":"p","7766":"p","7767":"p","7768":"r","7769":"r","7770":"r","7771":"r","7772":"r","7773":"r","7774":"r","7775":"r","7776":"s","7777":"s","7778":"s","7779":"s","7780":"s","7781":"s","7782":"s","7783":"s","7784":"s","7785":"s","7786":"t","7787":"t","7788":"t","7789":"t","7790":"t","7791":"t","7792":"t","7793":"t","7794":"u","7795":"u","7796":"u","7797":"u","7798":"u","7799":"u","7800":"u","7801":"u","7802":"u","7803":"u","7804":"v","7805":"v","7806":"v","7807":"v","7808":"w","7809":"w","7810":"w","7811":"w","7812":"w","7813":"w","7814":"w","7815":"w","7816":"w","7817":"w","7818":"x","7819":"x","7820":"x","7821":"x","7822":"y","7823":"y","7824":"z","7825":"z","7826":"z","7827":"z","7828":"z","7829":"z","7830":"h","7831":"t","7832":"w","7833":"y","7834":"aʾ","7835":"s","7838":"ss","7840":"a","7841":"a","7842":"a","7843":"a","7844":"a","7845":"a","7846":"a","7847":"a","7848":"a","7849":"a","7850":"a","7851":"a","7852":"a","7853":"a","7854":"a","7855":"a","7856":"a","7857":"a","7858":"a","7859":"a","7860":"a","7861":"a","7862":"a","7863":"a","7864":"e","7865":"e","7866":"e","7867":"e","7868":"e","7869":"e","7870":"e","7871":"e","7872":"e","7873":"e","7874":"e","7875":"e","7876":"e","7877":"e","7878":"e","7879":"e","7880":"i","7881":"i","7882":"i","7883":"i","7884":"o","7885":"o","7886":"o","7887":"o","7888":"o","7889":"o","7890":"o","7891":"o","7892":"o","7893":"o","7894":"o","7895":"o","7896":"o","7897":"o","7898":"o","7899":"o","7900":"o","7901":"o","7902":"o","7903":"o","7904":"o","7905":"o","7906":"o","7907":"o","7908":"u","7909":"u","7910":"u","7911":"u","7912":"u","7913":"u","7914":"u","7915":"u","7916":"u","7917":"u","7918":"u","7919":"u","7920":"u","7921":"u","7922":"y","7923":"y","7924":"y","7925":"y","7926":"y","7927":"y","7928":"y","7929":"y","7930":"ỻ","7932":"ỽ","7934":"ỿ","7936":"α","7937":"α","7938":"α","7939":"α","7940":"α","7941":"α","7942":"α","7943":"α","7944":"α","7945":"α","7946":"α","7947":"α","7948":"α","7949":"α","7950":"α","7951":"α","7952":"ε","7953":"ε","7954":"ε","7955":"ε","7956":"ε","7957":"ε","7960":"ε","7961":"ε","7962":"ε","7963":"ε","7964":"ε","7965":"ε","7968":"η","7969":"η","7970":"η","7971":"η","7972":"η","7973":"η","7974":"η","7975":"η","7976":"η","7977":"η","7978":"η","7979":"η","7980":"η","7981":"η","7982":"η","7983":"η","7984":"ι","7985":"ι","7986":"ι","7987":"ι","7988":"ι","7989":"ι","7990":"ι","7991":"ι","7992":"ι","7993":"ι","7994":"ι","7995":"ι","7996":"ι","7997":"ι","7998":"ι","7999":"ι","8000":"ο","8001":"ο","8002":"ο","8003":"ο","8004":"ο","8005":"ο","8008":"ο","8009":"ο","8010":"ο","8011":"ο","8012":"ο","8013":"ο","8016":"υ","8017":"υ","8018":"υ","8019":"υ","8020":"υ","8021":"υ","8022":"υ","8023":"υ","8025":"υ","8027":"υ","8029":"υ","8031":"υ","8032":"ω","8033":"ω","8034":"ω","8035":"ω","8036":"ω","8037":"ω","8038":"ω","8039":"ω","8040":"ω","8041":"ω","8042":"ω","8043":"ω","8044":"ω","8045":"ω","8046":"ω","8047":"ω","8048":"α","8049":"α","8050":"ε","8051":"ε","8052":"η","8053":"η","8054":"ι","8055":"ι","8056":"ο","8057":"ο","8058":"υ","8059":"υ","8060":"ω","8061":"ω","8064":"αι","8065":"αι","8066":"αι","8067":"αι","8068":"αι","8069":"αι","8070":"αι","8071":"αι","8072":"αι","8073":"αι","8074":"αι","8075":"αι","8076":"αι","8077":"αι","8078":"αι","8079":"αι","8080":"ηι","8081":"ηι","8082":"ηι","8083":"ηι","8084":"ηι","8085":"ηι","8086":"ηι","8087":"ηι","8088":"ηι","8089":"ηι","8090":"ηι","8091":"ηι","8092":"ηι","8093":"ηι","8094":"ηι","8095":"ηι","8096":"ωι","8097":"ωι","8098":"ωι","8099":"ωι","8100":"ωι","8101":"ωι","8102":"ωι","8103":"ωι","8104":"ωι","8105":"ωι","8106":"ωι","8107":"ωι","8108":"ωι","8109":"ωι","8110":"ωι","8111":"ωι","8112":"α","8113":"α","8114":"αι","8115":"αι","8116":"αι","8118":"α","8119":"αι","8120":"α","8121":"α","8122":"α","8123":"α","8124":"αι","8126":"ι","8129":"¨","8130":"ηι","8131":"ηι","8132":"ηι","8134":"η","8135":"ηι","8136":"ε","8137":"ε","8138":"η","8139":"η","8140":"ηι","8141":"᾿","8142":"᾿","8143":"᾿","8144":"ι","8145":"ι","8146":"ι","8147":"ι","8150":"ι","8151":"ι","8152":"ι","8153":"ι","8154":"ι","8155":"ι","8157":"῾","8158":"῾","8159":"῾","8160":"υ","8161":"υ","8162":"υ","8163":"υ","8164":"ρ","8165":"ρ","8166":"υ","8167":"υ","8168":"υ","8169":"υ","8170":"υ","8171":"υ","8172":"ρ","8173":"¨","8174":"¨","8175":"`","8178":"ωι","8179":"ωι","8180":"ωι","8182":"ω","8183":"ωι","8184":"ο","8185":"ο","8186":"ω","8187":"ω","8188":"ωι","8189":"´","8192":" ","8193":" ","8400":"","8401":"","8402":"","8403":"","8404":"","8405":"","8406":"","8407":"","8408":"","8409":"","8410":"","8411":"","8412":"","8413":"","8414":"","8415":"","8416":"","8417":"","8418":"","8419":"","8420":"","8421":"","8422":"","8423":"","8424":"","8425":"","8426":"","8427":"","8428":"","8429":"","8430":"","8431":"","8432":"","8486":"ω","8490":"k","8491":"a","8498":"ⅎ","8544":"ⅰ","8545":"ⅱ","8546":"ⅲ","8547":"ⅳ","8548":"ⅴ","8549":"ⅵ","8550":"ⅶ","8551":"ⅷ","8552":"ⅸ","8553":"ⅹ","8554":"ⅺ","8555":"ⅻ","8556":"ⅼ","8557":"ⅽ","8558":"ⅾ","8559":"ⅿ","8579":"ↄ","8602":"←","8603":"→","8622":"↔","8653":"⇐","8654":"⇔","8655":"⇒","8708":"∃","8713":"∈","8716":"∋","8740":"∣","8742":"∥","8769":"∼","8772":"≃","8775":"≅","8777":"≈","8800":"=","8802":"≡","8813":"≍","8814":"<","8815":">","8816":"≤","8817":"≥","8820":"≲","8821":"≳","8824":"≶","8825":"≷","8832":"≺","8833":"≻","8836":"⊂","8837":"⊃","8840":"⊆","8841":"⊇","8876":"⊢","8877":"⊨","8878":"⊩","8879":"⊫","8928":"≼","8929":"≽","8930":"⊑","8931":"⊒","8938":"⊲","8939":"⊳","8940":"⊴","8941":"⊵","9001":"〈","9002":"〉","9398":"ⓐ","9399":"ⓑ","9400":"ⓒ","9401":"ⓓ","9402":"ⓔ","9403":"ⓕ","9404":"ⓖ","9405":"ⓗ","9406":"ⓘ","9407":"ⓙ","9408":"ⓚ","9409":"ⓛ","9410":"ⓜ","9411":"ⓝ","9412":"ⓞ","9413":"ⓟ","9414":"ⓠ","9415":"ⓡ","9416":"ⓢ","9417":"ⓣ","9418":"ⓤ","9419":"ⓥ","9420":"ⓦ","9421":"ⓧ","9422":"ⓨ","9423":"ⓩ","10972":"⫝","11264":"ⰰ","11265":"ⰱ","11266":"ⰲ","11267":"ⰳ","11268":"ⰴ","11269":"ⰵ","11270":"ⰶ","11271":"ⰷ","11272":"ⰸ","11273":"ⰹ","11274":"ⰺ","11275":"ⰻ","11276":"ⰼ","11277":"ⰽ","11278":"ⰾ","11279":"ⰿ","11280":"ⱀ","11281":"ⱁ","11282":"ⱂ","11283":"ⱃ","11284":"ⱄ","11285":"ⱅ","11286":"ⱆ","11287":"ⱇ","11288":"ⱈ","11289":"ⱉ","11290":"ⱊ","11291":"ⱋ","11292":"ⱌ","11293":"ⱍ","11294":"ⱎ","11295":"ⱏ","11296":"ⱐ","11297":"ⱑ","11298":"ⱒ","11299":"ⱓ","11300":"ⱔ","11301":"ⱕ","11302":"ⱖ","11303":"ⱗ","11304":"ⱘ","11305":"ⱙ","11306":"ⱚ","11307":"ⱛ","11308":"ⱜ","11309":"ⱝ","11310":"ⱞ","11311":"ⱟ","11360":"ⱡ","11362":"ɫ","11363":"ᵽ","11364":"ɽ","11367":"ⱨ","11369":"ⱪ","11371":"ⱬ","11373":"ɑ","11374":"ɱ","11375":"ɐ","11376":"ɒ","11378":"ⱳ","11381":"ⱶ","11390":"ȿ","11391":"ɀ","11392":"ⲁ","11394":"ⲃ","11396":"ⲅ","11398":"ⲇ","11400":"ⲉ","11402":"ⲋ","11404":"ⲍ","11406":"ⲏ","11408":"ⲑ","11410":"ⲓ","11412":"ⲕ","11414":"ⲗ","11416":"ⲙ","11418":"ⲛ","11420":"ⲝ","11422":"ⲟ","11424":"ⲡ","11426":"ⲣ","11428":"ⲥ","11430":"ⲧ","11432":"ⲩ","11434":"ⲫ","11436":"ⲭ","11438":"ⲯ","11440":"ⲱ","11442":"ⲳ","11444":"ⲵ","11446":"ⲷ","11448":"ⲹ","11450":"ⲻ","11452":"ⲽ","11454":"ⲿ","11456":"ⳁ","11458":"ⳃ","11460":"ⳅ","11462":"ⳇ","11464":"ⳉ","11466":"ⳋ","11468":"ⳍ","11470":"ⳏ","11472":"ⳑ","11474":"ⳓ","11476":"ⳕ","11478":"ⳗ","11480":"ⳙ","11482":"ⳛ","11484":"ⳝ","11486":"ⳟ","11488":"ⳡ","11490":"ⳣ","11499":"ⳬ","11501":"ⳮ","11503":"","11504":"","11505":"","11506":"ⳳ","11647":"","11744":"","11745":"","11746":"","11747":"","11748":"","11749":"","11750":"","11751":"","11752":"","11753":"","11754":"","11755":"","11756":"","11757":"","11758":"","11759":"","11760":"","11761":"","11762":"","11763":"","11764":"","11765":"","11766":"","11767":"","11768":"","11769":"","11770":"","11771":"","11772":"","11773":"","11774":"","11775":"","12330":"","12331":"","12332":"","12333":"","12334":"","12335":"","12364":"か","12366":"き","12368":"く","12370":"け","12372":"こ","12374":"さ","12376":"し","12378":"す","12380":"せ","12382":"そ","12384":"た","12386":"ち","12389":"つ","12391":"て","12393":"と","12400":"は","12401":"は","12403":"ひ","12404":"ひ","12406":"ふ","12407":"ふ","12409":"へ","12410":"へ","12412":"ほ","12413":"ほ","12436":"う","12441":"","12442":"","12446":"ゝ","12460":"カ","12462":"キ","12464":"ク","12466":"ケ","12468":"コ","12470":"サ","12472":"シ","12474":"ス","12476":"セ","12478":"ソ","12480":"タ","12482":"チ","12485":"ツ","12487":"テ","12489":"ト","12496":"ハ","12497":"ハ","12499":"ヒ","12500":"ヒ","12502":"フ","12503":"フ","12505":"ヘ","12506":"ヘ","12508":"ホ","12509":"ホ","12532":"ウ","12535":"ワ","12536":"ヰ","12537":"ヱ","12538":"ヲ","12542":"ヽ","42560":"ꙁ","42562":"ꙃ","42564":"ꙅ","42566":"ꙇ","42568":"ꙉ","42570":"ꙋ","42572":"ꙍ","42574":"ꙏ","42576":"ꙑ","42578":"ꙓ","42580":"ꙕ","42582":"ꙗ","42584":"ꙙ","42586":"ꙛ","42588":"ꙝ","42590":"ꙟ","42592":"ꙡ","42594":"ꙣ","42596":"ꙥ","42598":"ꙧ","42600":"ꙩ","42602":"ꙫ","42604":"ꙭ","42607":"","42608":"","42609":"","42610":"","42612":"","42613":"","42614":"","42615":"","42616":"","42617":"","42618":"","42619":"","42620":"","42621":"","42624":"ꚁ","42626":"ꚃ","42628":"ꚅ","42630":"ꚇ","42632":"ꚉ","42634":"ꚋ","42636":"ꚍ","42638":"ꚏ","42640":"ꚑ","42642":"ꚓ","42644":"ꚕ","42646":"ꚗ","42648":"ꚙ","42650":"ꚛ","42654":"","42655":"","42736":"","42737":"","42786":"ꜣ","42788":"ꜥ","42790":"ꜧ","42792":"ꜩ","42794":"ꜫ","42796":"ꜭ","42798":"ꜯ","42802":"ꜳ","42804":"ꜵ","42806":"ꜷ","42808":"ꜹ","42810":"ꜻ","42812":"ꜽ","42814":"ꜿ","42816":"ꝁ","42818":"ꝃ","42820":"ꝅ","42822":"ꝇ","42824":"ꝉ","42826":"ꝋ","42828":"ꝍ","42830":"ꝏ","42832":"ꝑ","42834":"ꝓ","42836":"ꝕ","42838":"ꝗ","42840":"ꝙ","42842":"ꝛ","42844":"ꝝ","42846":"ꝟ","42848":"ꝡ","42850":"ꝣ","42852":"ꝥ","42854":"ꝧ","42856":"ꝩ","42858":"ꝫ","42860":"ꝭ","42862":"ꝯ","42873":"ꝺ","42875":"ꝼ","42877":"ᵹ","42878":"ꝿ","42880":"ꞁ","42882":"ꞃ","42884":"ꞅ","42886":"ꞇ","42891":"ꞌ","42893":"ɥ","42896":"ꞑ","42898":"ꞓ","42902":"ꞗ","42904":"ꞙ","42906":"ꞛ","42908":"ꞝ","42910":"ꞟ","42912":"ꞡ","42914":"ꞣ","42916":"ꞥ","42918":"ꞧ","42920":"ꞩ","42922":"ɦ","42923":"ɜ","42924":"ɡ","42925":"ɬ","42926":"ɪ","42928":"ʞ","42929":"ʇ","42930":"ʝ","42931":"ꭓ","42932":"ꞵ","42934":"ꞷ","42936":"ꞹ","42938":"ꞻ","42940":"ꞽ","42942":"ꞿ","42944":"ꟁ","42946":"ꟃ","42948":"ꞔ","42949":"ʂ","42950":"ᶎ","42951":"ꟈ","42953":"ꟊ","42955":"ɤ","42956":"ꟍ","42958":"꟏","42960":"ꟑ","42962":"ꟓ","42964":"ꟕ","42966":"ꟗ","42968":"ꟙ","42970":"ꟛ","42972":"ƛ","42997":"ꟶ","43010":"","43014":"","43019":"","43043":"","43044":"","43045":"","43046":"","43047":"","43052":"","43136":"","43137":"","43188":"","43189":"","43190":"","43191":"","43192":"","43193":"","43194":"","43195":"","43196":"","43197":"","43198":"","43199":"","43200":"","43201":"","43202":"","43203":"","43204":"","43205":"","43232":"","43233":"","43234":"","43235":"","43236":"","43237":"","43238":"","43239":"","43240":"","43241":"","43242":"","43243":"","43244":"","43245":"","43246":"","43247":"","43248":"","43249":"","43263":"","43302":"","43303":"","43304":"","43305":"","43306":"","43307":"","43308":"","43309":"","43335":"","43336":"","43337":"","43338":"","43339":"","43340":"","43341":"","43342":"","43343":"","43344":"","43345":"","43346":"","43347":"","43392":"","43393":"","43394":"","43395":"","43443":"","43444":"","43445":"","43446":"","43447":"","43448":"","43449":"","43450":"","43451":"","43452":"","43453":"","43454":"","43455":"","43456":"","43493":"","43561":"","43562":"","43563":"","43564":"","43565":"","43566":"","43567":"","43568":"","43569":"","43570":"","43571":"","43572":"","43573":"","43574":"","43587":"","43596":"","43597":"","43643":"","43644":"","43645":"","43696":"","43698":"","43699":"","43700":"","43703":"","43704":"","43710":"","43711":"","43713":"","43755":"","43756":"","43757":"","43758":"","43759":"","43765":"","43766":"","43888":"Ꭰ","43889":"Ꭱ","43890":"Ꭲ","43891":"Ꭳ","43892":"Ꭴ","43893":"Ꭵ","43894":"Ꭶ","43895":"Ꭷ","43896":"Ꭸ","43897":"Ꭹ","43898":"Ꭺ","43899":"Ꭻ","43900":"Ꭼ","43901":"Ꭽ","43902":"Ꭾ","43903":"Ꭿ","43904":"Ꮀ","43905":"Ꮁ","43906":"Ꮂ","43907":"Ꮃ","43908":"Ꮄ","43909":"Ꮅ","43910":"Ꮆ","43911":"Ꮇ","43912":"Ꮈ","43913":"Ꮉ","43914":"Ꮊ","43915":"Ꮋ","43916":"Ꮌ","43917":"Ꮍ","43918":"Ꮎ","43919":"Ꮏ","43920":"Ꮐ","43921":"Ꮑ","43922":"Ꮒ","43923":"Ꮓ","43924":"Ꮔ","43925":"Ꮕ","43926":"Ꮖ","43927":"Ꮗ","43928":"Ꮘ","43929":"Ꮙ","43930":"Ꮚ","43931":"Ꮛ","43932":"Ꮜ","43933":"Ꮝ","43934":"Ꮞ","43935":"Ꮟ","43936":"Ꮠ","43937":"Ꮡ","43938":"Ꮢ","43939":"Ꮣ","43940":"Ꮤ","43941":"Ꮥ","43942":"Ꮦ","43943":"Ꮧ","43944":"Ꮨ","43945":"Ꮩ","43946":"Ꮪ","43947":"Ꮫ","43948":"Ꮬ","43949":"Ꮭ","43950":"Ꮮ","43951":"Ꮯ","43952":"Ꮰ","43953":"Ꮱ","43954":"Ꮲ","43955":"Ꮳ","43956":"Ꮴ","43957":"Ꮵ","43958":"Ꮶ","43959":"Ꮷ","43960":"Ꮸ","43961":"Ꮹ","43962":"Ꮺ","43963":"Ꮻ","43964":"Ꮼ","43965":"Ꮽ","43966":"Ꮾ","43967":"Ꮿ","44003":"","44004":"","44005":"","44006":"","44007":"","44008":"","44009":"","44010":"","44012":"","44013":"","63744":"豈","63745":"更","63746":"車","63747":"賈","63748":"滑","63749":"串","63750":"句","63751":"龜","63752":"龜","63753":"契","63754":"金","63755":"喇","63756":"奈","63757":"懶","63758":"癩","63759":"羅","63760":"蘿","63761":"螺","63762":"裸","63763":"邏","63764":"樂","63765":"洛","63766":"烙","63767":"珞","63768":"落","63769":"酪","63770":"駱","63771":"亂","63772":"卵","63773":"欄","63774":"爛","63775":"蘭","63776":"鸞","63777":"嵐","63778":"濫","63779":"藍","63780":"襤","63781":"拉","63782":"臘","63783":"蠟","63784":"廊","63785":"朗","63786":"浪","63787":"狼","63788":"郎","63789":"來","63790":"冷","63791":"勞","63792":"擄","63793":"櫓","63794":"爐","63795":"盧","63796":"老","63797":"蘆","63798":"虜","63799":"路","63800":"露","63801":"魯","63802":"鷺","63803":"碌","63804":"祿","63805":"綠","63806":"菉","63807":"錄","63808":"鹿","63809":"論","63810":"壟","63811":"弄","63812":"籠","63813":"聾","63814":"牢","63815":"磊","63816":"賂","63817":"雷","63818":"壘","63819":"屢","63820":"樓","63821":"淚","63822":"漏","63823":"累","63824":"縷","63825":"陋","63826":"勒","63827":"肋","63828":"凜","63829":"凌","63830":"稜","63831":"綾","63832":"菱","63833":"陵","63834":"讀","63835":"拏","63836":"樂","63837":"諾","63838":"丹","63839":"寧","63840":"怒","63841":"率","63842":"異","63843":"北","63844":"磻","63845":"便","63846":"復","63847":"不","63848":"泌","63849":"數","63850":"索","63851":"參","63852":"塞","63853":"省","63854":"葉","63855":"說","63856":"殺","63857":"辰","63858":"沈","63859":"拾","63860":"若","63861":"掠","63862":"略","63863":"亮","63864":"兩","63865":"凉","63866":"梁","63867":"糧","63868":"良","63869":"諒","63870":"量","63871":"勵","63872":"呂","63873":"女","63874":"廬","63875":"旅","63876":"濾","63877":"礪","63878":"閭","63879":"驪","63880":"麗","63881":"黎","63882":"力","63883":"曆","63884":"歷","63885":"轢","63886":"年","63887":"憐","63888":"戀","63889":"撚","63890":"漣","63891":"煉","63892":"璉","63893":"秊","63894":"練","63895":"聯","63896":"輦","63897":"蓮","63898":"連","63899":"鍊","63900":"列","63901":"劣","63902":"咽","63903":"烈","63904":"裂","63905":"說","63906":"廉","63907":"念","63908":"捻","63909":"殮","63910":"簾","63911":"獵","63912":"令","63913":"囹","63914":"寧","63915":"嶺","63916":"怜","63917":"玲","63918":"瑩","63919":"羚","63920":"聆","63921":"鈴","63922":"零","63923":"靈","63924":"領","63925":"例","63926":"禮","63927":"醴","63928":"隸","63929":"惡","63930":"了","63931":"僚","63932":"寮","63933":"尿","63934":"料","63935":"樂","63936":"燎","63937":"療","63938":"蓼","63939":"遼","63940":"龍","63941":"暈","63942":"阮","63943":"劉","63944":"杻","63945":"柳","63946":"流","63947":"溜","63948":"琉","63949":"留","63950":"硫","63951":"紐","63952":"類","63953":"六","63954":"戮","63955":"陸","63956":"倫","63957":"崙","63958":"淪","63959":"輪","63960":"律","63961":"慄","63962":"栗","63963":"率","63964":"隆","63965":"利","63966":"吏","63967":"履","63968":"易","63969":"李","63970":"梨","63971":"泥","63972":"理","63973":"痢","63974":"罹","63975":"裏","63976":"裡","63977":"里","63978":"離","63979":"匿","63980":"溺","63981":"吝","63982":"燐","63983":"璘","63984":"藺","63985":"隣","63986":"鱗","63987":"麟","63988":"林","63989":"淋","63990":"臨","63991":"立","63992":"笠","63993":"粒","63994":"狀","63995":"炙","63996":"識","63997":"什","63998":"茶","63999":"刺","64000":"切","64001":"度","64002":"拓","64003":"糖","64004":"宅","64005":"洞","64006":"暴","64007":"輻","64008":"行","64009":"降","64010":"見","64011":"廓","64012":"兀","64013":"嗀","64016":"塚","64018":"晴","64021":"凞","64022":"猪","64023":"益","64024":"礼","64025":"神","64026":"祥","64027":"福","64028":"靖","64029":"精","64030":"羽","64032":"蘒","64034":"諸","64037":"逸","64038":"都","64042":"飯","64043":"飼","64044":"館","64045":"鶴","64046":"郞","64047":"隷","64048":"侮","64049":"僧","64050":"免","64051":"勉","64052":"勤","64053":"卑","64054":"喝","64055":"嘆","64056":"器","64057":"塀","64058":"墨","64059":"層","64060":"屮","64061":"悔","64062":"慨","64063":"憎","64064":"懲","64065":"敏","64066":"既","64067":"暑","64068":"梅","64069":"海","64070":"渚","64071":"漢","64072":"煮","64073":"爫","64074":"琢","64075":"碑","64076":"社","64077":"祉","64078":"祈","64079":"祐","64080":"祖","64081":"祝","64082":"禍","64083":"禎","64084":"穀","64085":"突","64086":"節","64087":"練","64088":"縉","64089":"繁","64090":"署","64091":"者","64092":"臭","64093":"艹","64094":"艹","64095":"著","64096":"褐","64097":"視","64098":"謁","64099":"謹","64100":"賓","64101":"贈","64102":"辶","64103":"逸","64104":"難","64105":"響","64106":"頻","64107":"恵","64108":"𤋮","64109":"舘","64112":"並","64113":"况","64114":"全","64115":"侀","64116":"充","64117":"冀","64118":"勇","64119":"勺","64120":"喝","64121":"啕","64122":"喙","64123":"嗢","64124":"塚","64125":"墳","64126":"奄","64127":"奔","64128":"婢","64129":"嬨","64130":"廒","64131":"廙","64132":"彩","64133":"徭","64134":"惘","64135":"慎","64136":"愈","64137":"憎","64138":"慠","64139":"懲","64140":"戴","64141":"揄","64142":"搜","64143":"摒","64144":"敖","64145":"晴","64146":"朗","64147":"望","64148":"杖","64149":"歹","64150":"殺","64151":"流","64152":"滛","64153":"滋","64154":"漢","64155":"瀞","64156":"煮","64157":"瞧","64158":"爵","64159":"犯","64160":"猪","64161":"瑱","64162":"甆","64163":"画","64164":"瘝","64165":"瘟","64166":"益","64167":"盛","64168":"直","64169":"睊","64170":"着","64171":"磌","64172":"窱","64173":"節","64174":"类","64175":"絛","64176":"練","64177":"缾","64178":"者","64179":"荒","64180":"華","64181":"蝹","64182":"襁","64183":"覆","64184":"視","64185":"調","64186":"諸","64187":"請","64188":"謁","64189":"諾","64190":"諭","64191":"謹","64192":"變","64193":"贈","64194":"輸","64195":"遲","64196":"醙","64197":"鉶","64198":"陼","64199":"難","64200":"靖","64201":"韛","64202":"響","64203":"頋","64204":"頻","64205":"鬒","64206":"龜","64207":"𢡊","64208":"𢡄","64209":"𣏕","64210":"㮝","64211":"䀘","64212":"䀹","64213":"𥉉","64214":"𥳐","64215":"𧻓","64216":"齃","64217":"龎","64256":"ff","64257":"fi","64258":"fl","64259":"ffi","64260":"ffl","64261":"st","64262":"st","64275":"մն","64276":"մե","64277":"մի","64278":"վն","64279":"մխ","64285":"י","64286":"","64287":"ײ","64298":"ש","64299":"ש","64300":"ש","64301":"ש","64302":"א","64303":"א","64304":"א","64305":"ב","64306":"ג","64307":"ד","64308":"ה","64309":"ו","64310":"ז","64312":"ט","64313":"י","64314":"ך","64315":"כ","64316":"ל","64318":"מ","64320":"נ","64321":"ס","64323":"ף","64324":"פ","64326":"צ","64327":"ק","64328":"ר","64329":"ש","64330":"ת","64331":"ו","64332":"ב","64333":"כ","64334":"פ","65024":"","65025":"","65026":"","65027":"","65028":"","65029":"","65030":"","65031":"","65032":"","65033":"","65034":"","65035":"","65036":"","65037":"","65038":"","65039":"","65056":"","65057":"","65058":"","65059":"","65060":"","65061":"","65062":"","65063":"","65064":"","65065":"","65066":"","65067":"","65068":"","65069":"","65070":"","65071":"","65313":"ａ","65314":"ｂ","65315":"ｃ","65316":"ｄ","65317":"ｅ","65318":"ｆ","65319":"ｇ","65320":"ｈ","65321":"ｉ","65322":"ｊ","65323":"ｋ","65324":"ｌ","65325":"ｍ","65326":"ｎ","65327":"ｏ","65328":"ｐ","65329":"ｑ","65330":"ｒ","65331":"ｓ","65332":"ｔ","65333":"ｕ","65334":"ｖ","65335":"ｗ","65336":"ｘ","65337":"ｙ","65338":"ｚ","66045":"","66272":"","66422":"","66423":"","66424":"","66425":"","66426":"","66560":"𐐨","66561":"𐐩","66562":"𐐪","66563":"𐐫","66564":"𐐬","66565":"𐐭","66566":"𐐮","66567":"𐐯","66568":"𐐰","66569":"𐐱","66570":"𐐲","66571":"𐐳","66572":"𐐴","66573":"𐐵","66574":"𐐶","66575":"𐐷","66576":"𐐸","66577":"𐐹","66578":"𐐺","66579":"𐐻","66580":"𐐼","66581":"𐐽","66582":"𐐾","66583":"𐐿","66584":"𐑀","66585":"𐑁","66586":"𐑂","66587":"𐑃","66588":"𐑄","66589":"𐑅","66590":"𐑆","66591":"𐑇","66592":"𐑈","66593":"𐑉","66594":"𐑊","66595":"𐑋","66596":"𐑌","66597":"𐑍","66598":"𐑎","66599":"𐑏","66736":"𐓘","66737":"𐓙","66738":"𐓚","66739":"𐓛","66740":"𐓜","66741":"𐓝","66742":"𐓞","66743":"𐓟","66744":"𐓠","66745":"𐓡","66746":"𐓢","66747":"𐓣","66748":"𐓤","66749":"𐓥","66750":"𐓦","66751":"𐓧","66752":"𐓨","66753":"𐓩","66754":"𐓪","66755":"𐓫","66756":"𐓬","66757":"𐓭","66758":"𐓮","66759":"𐓯","66760":"𐓰","66761":"𐓱","66762":"𐓲","66763":"𐓳","66764":"𐓴","66765":"𐓵","66766":"𐓶","66767":"𐓷","66768":"𐓸","66769":"𐓹","66770":"𐓺","66771":"𐓻","66928":"𐖗","66929":"𐖘","66930":"𐖙","66931":"𐖚","66932":"𐖛","66933":"𐖜","66934":"𐖝","66935":"𐖞","66936":"𐖟","66937":"𐖠","66938":"𐖡","66940":"𐖣","66941":"𐖤","66942":"𐖥","66943":"𐖦","66944":"𐖧","66945":"𐖨","66946":"𐖩","66947":"𐖪","66948":"𐖫","66949":"𐖬","66950":"𐖭","66951":"𐖮","66952":"𐖯","66953":"𐖰","66954":"𐖱","66956":"𐖳","66957":"𐖴","66958":"𐖵","66959":"𐖶","66960":"𐖷","66961":"𐖸","66962":"𐖹","66964":"𐖻","66965":"𐖼","67017":"𐗒","67044":"𐗚","68097":"","68098":"","68099":"","68101":"","68102":"","68108":"","68109":"","68110":"","68111":"","68152":"","68153":"","68154":"","68159":"","68325":"","68326":"","68736":"𐳀","68737":"𐳁","68738":"𐳂","68739":"𐳃","68740":"𐳄","68741":"𐳅","68742":"𐳆","68743":"𐳇","68744":"𐳈","68745":"𐳉","68746":"𐳊","68747":"𐳋","68748":"𐳌","68749":"𐳍","68750":"𐳎","68751":"𐳏","68752":"𐳐","68753":"𐳑","68754":"𐳒","68755":"𐳓","68756":"𐳔","68757":"𐳕","68758":"𐳖","68759":"𐳗","68760":"𐳘","68761":"𐳙","68762":"𐳚","68763":"𐳛","68764":"𐳜","68765":"𐳝","68766":"𐳞","68767":"𐳟","68768":"𐳠","68769":"𐳡","68770":"𐳢","68771":"𐳣","68772":"𐳤","68773":"𐳥","68774":"𐳦","68775":"𐳧","68776":"𐳨","68777":"𐳩","68778":"𐳪","68779":"𐳫","68780":"𐳬","68781":"𐳭","68782":"𐳮","68783":"𐳯","68784":"𐳰","68785":"𐳱","68786":"𐳲","68900":"","68901":"","68902":"","68903":"","68944":"𐵰","68945":"𐵱","68946":"𐵲","68947":"𐵳","68948":"𐵴","68949":"𐵵","68950":"𐵶","68951":"𐵷","68952":"𐵸","68953":"𐵹","68954":"𐵺","68955":"𐵻","68956":"𐵼","68957":"𐵽","68958":"𐵾","68959":"𐵿","68960":"𐶀","68961":"𐶁","68962":"𐶂","68963":"𐶃","68964":"𐶄","68965":"𐶅","68969":"","68970":"","68971":"","68972":"","68973":"","69291":"","69292":"","69370":"","69371":"","69372":"","69373":"","69374":"","69375":"","69446":"","69447":"","69448":"","69449":"","69450":"","69451":"","69452":"","69453":"","69454":"","69455":"","69456":"","69506":"","69507":"","69508":"","69509":"","69632":"","69633":"","69634":"","69688":"","69689":"","69690":"","69691":"","69692":"","69693":"","69694":"","69695":"","69696":"","69697":"","69698":"","69699":"","69700":"","69701":"","69702":"","69744":"","69747":"","69748":"","69759":"","69760":"","69761":"","69762":"","69786":"𑂙","69788":"𑂛","69803":"𑂥","69808":"","69809":"","69810":"","69811":"","69812":"","69813":"","69814":"","69815":"","69816":"","69817":"","69818":"","69826":"","69888":"","69889":"","69890":"","69927":"","69928":"","69929":"","69930":"","69931":"","69932":"","69933":"","69934":"","69935":"","69936":"","69937":"","69938":"","69939":"","69940":"","69957":"","69958":"","70003":"","70016":"","70017":"","70018":"","70067":"","70068":"","70069":"","70070":"","70071":"","70072":"","70073":"","70074":"","70075":"","70076":"","70077":"","70078":"","70079":"","70080":"","70089":"","70090":"","70091":"","70092":"","70094":"","70095":"","70188":"","70189":"","70190":"","70191":"","70192":"","70193":"","70194":"","70195":"","70196":"","70197":"","70198":"","70199":"","70206":"","70209":"","70367":"","70368":"","70369":"","70370":"","70371":"","70372":"","70373":"","70374":"","70375":"","70376":"","70377":"","70378":"","70400":"","70401":"","70402":"","70403":"","70459":"","70460":"","70462":"","70463":"","70464":"","70465":"","70466":"","70467":"","70468":"","70471":"","70472":"","70475":"","70476":"","70477":"","70487":"","70498":"","70499":"","70502":"","70503":"","70504":"","70505":"","70506":"","70507":"","70508":"","70512":"","70513":"","70514":"","70515":"","70516":"","70531":"𑎂","70533":"𑎄","70542":"𑎋","70545":"𑎐","70584":"","70585":"","70586":"","70587":"","70588":"","70589":"","70590":"","70591":"","70592":"","70594":"","70597":"","70599":"","70600":"","70601":"","70602":"","70604":"","70605":"","70606":"","70607":"","70608":"","70610":"","70625":"","70626":"","70709":"","70710":"","70711":"","70712":"","70713":"","70714":"","70715":"","70716":"","70717":"","70718":"","70719":"","70720":"","70721":"","70722":"","70723":"","70724":"","70725":"","70726":"","70750":"","70832":"","70833":"","70834":"","70835":"","70836":"","70837":"","70838":"","70839":"","70840":"","70841":"","70842":"","70843":"","70844":"","70845":"","70846":"","70847":"","70848":"","70849":"","70850":"","70851":"","71087":"","71088":"","71089":"","71090":"","71091":"","71092":"","71093":"","71096":"","71097":"","71098":"","71099":"","71100":"","71101":"","71102":"","71103":"","71104":"","71132":"","71133":"","71216":"","71217":"","71218":"","71219":"","71220":"","71221":"","71222":"","71223":"","71224":"","71225":"","71226":"","71227":"","71228":"","71229":"","71230":"","71231":"","71232":"","71339":"","71340":"","71341":"","71342":"","71343":"","71344":"","71345":"","71346":"","71347":"","71348":"","71349":"","71350":"","71351":"","71453":"","71454":"","71455":"","71456":"","71457":"","71458":"","71459":"","71460":"","71461":"","71462":"","71463":"","71464":"","71465":"","71466":"","71467":"","71724":"","71725":"","71726":"","71727":"","71728":"","71729":"","71730":"","71731":"","71732":"","71733":"","71734":"","71735":"","71736":"","71737":"","71738":"","71840":"𑣀","71841":"𑣁","71842":"𑣂","71843":"𑣃","71844":"𑣄","71845":"𑣅","71846":"𑣆","71847":"𑣇","71848":"𑣈","71849":"𑣉","71850":"𑣊","71851":"𑣋","71852":"𑣌","71853":"𑣍","71854":"𑣎","71855":"𑣏","71856":"𑣐","71857":"𑣑","71858":"𑣒","71859":"𑣓","71860":"𑣔","71861":"𑣕","71862":"𑣖","71863":"𑣗","71864":"𑣘","71865":"𑣙","71866":"𑣚","71867":"𑣛","71868":"𑣜","71869":"𑣝","71870":"𑣞","71871":"𑣟","71984":"","71985":"","71986":"","71987":"","71988":"","71989":"","71991":"","71992":"","71995":"","71996":"","71997":"","71998":"","72000":"","72002":"","72003":"","72145":"","72146":"","72147":"","72148":"","72149":"","72150":"","72151":"","72154":"","72155":"","72156":"","72157":"","72158":"","72159":"","72160":"","72164":"","72193":"","72194":"","72195":"","72196":"","72197":"","72198":"","72199":"","72200":"","72201":"","72202":"","72243":"","72244":"","72245":"","72246":"","72247":"","72248":"","72249":"","72251":"","72252":"","72253":"","72254":"","72263":"","72273":"","72274":"","72275":"","72276":"","72277":"","72278":"","72279":"","72280":"","72281":"","72282":"","72283":"","72330":"","72331":"","72332":"","72333":"","72334":"","72335":"","72336":"","72337":"","72338":"","72339":"","72340":"","72341":"","72342":"","72343":"","72344":"","72345":"","72544":"","72545":"","72546":"","72547":"","72548":"","72549":"","72550":"","72551":"","72751":"","72752":"","72753":"","72754":"","72755":"","72756":"","72757":"","72758":"","72760":"","72761":"","72762":"","72763":"","72764":"","72765":"","72766":"","72767":"","72850":"","72851":"","72852":"","72853":"","72854":"","72855":"","72856":"","72857":"","72858":"","72859":"","72860":"","72861":"","72862":"","72863":"","72864":"","72865":"","72866":"","72867":"","72868":"","72869":"","72870":"","72871":"","72873":"","72874":"","72875":"","72876":"","72877":"","72878":"","72879":"","72880":"","72881":"","72882":"","72883":"","72884":"","72885":"","72886":"","73009":"","73010":"","73011":"","73012":"","73013":"","73014":"","73018":"","73020":"","73021":"","73023":"","73024":"","73025":"","73026":"","73027":"","73028":"","73029":"","73031":"","73098":"","73099":"","73100":"","73101":"","73102":"","73104":"","73105":"","73107":"","73108":"","73109":"","73110":"","73111":"","73459":"","73460":"","73461":"","73462":"","73472":"","73473":"","73475":"","73524":"","73525":"","73526":"","73527":"","73528":"","73529":"","73530":"","73534":"","73535":"","73536":"","73537":"","73538":"","73562":"","78912":"","78919":"","78920":"","78921":"","78922":"","78923":"","78924":"","78925":"","78926":"","78927":"","78928":"","78929":"","78930":"","78931":"","78932":"","78933":"","90398":"","90399":"","90400":"","90401":"","90402":"","90403":"","90404":"","90405":"","90406":"","90407":"","90408":"","90409":"","90410":"","90411":"","90412":"","90413":"","90414":"","90415":"","92912":"","92913":"","92914":"","92915":"","92916":"","92976":"","92977":"","92978":"","92979":"","92980":"","92981":"","92982":"","93760":"𖹠","93761":"𖹡","93762":"𖹢","93763":"𖹣","93764":"𖹤","93765":"𖹥","93766":"𖹦","93767":"𖹧","93768":"𖹨","93769":"𖹩","93770":"𖹪","93771":"𖹫","93772":"𖹬","93773":"𖹭","93774":"𖹮","93775":"𖹯","93776":"𖹰","93777":"𖹱","93778":"𖹲","93779":"𖹳","93780":"𖹴","93781":"𖹵","93782":"𖹶","93783":"𖹷","93784":"𖹸","93785":"𖹹","93786":"𖹺","93787":"𖹻","93788":"𖹼","93789":"𖹽","93790":"𖹾","93791":"𖹿","93856":"𖺻","93857":"𖺼","93858":"𖺽","93859":"𖺾","93860":"𖺿","93861":"𖻀","93862":"𖻁","93863":"𖻂","93864":"𖻃","93865":"𖻄","93866":"𖻅","93867":"𖻆","93868":"𖻇","93869":"𖻈","93870":"𖻉","93871":"𖻊","93872":"𖻋","93873":"𖻌","93874":"𖻍","93875":"𖻎","93876":"𖻏","93877":"𖻐","93878":"𖻑","93879":"𖻒","93880":"𖻓","94031":"","94033":"","94034":"","94035":"","94036":"","94037":"","94038":"","94039":"","94040":"","94041":"","94042":"","94043":"","94044":"","94045":"","94046":"","94047":"","94048":"","94049":"","94050":"","94051":"","94052":"","94053":"","94054":"","94055":"","94056":"","94057":"","94058":"","94059":"","94060":"","94061":"","94062":"","94063":"","94064":"","94065":"","94066":"","94067":"","94068":"","94069":"","94070":"","94071":"","94072":"","94073":"","94074":"","94075":"","94076":"","94077":"","94078":"","94079":"","94080":"","94081":"","94082":"","94083":"","94084":"","94085":"","94086":"","94087":"","94095":"","94096":"","94097":"","94098":"","94180":"","94192":"","94193":"","113821":"","113822":"","118528":"","118529":"","118530":"","118531":"","118532":"","118533":"","118534":"","118535":"","118536":"","118537":"","118538":"","118539":"","118540":"","118541":"","118542":"","118543":"","118544":"","118545":"","118546":"","118547":"","118548":"","118549":"","118550":"","118551":"","118552":"","118553":"","118554":"","118555":"","118556":"","118557":"","118558":"","118559":"","118560":"","118561":"","118562":"","118563":"","118564":"","118565":"","118566":"","118567":"","118568":"","118569":"","118570":"","118571":"","118572":"","118573":"","118576":"","118577":"","118578":"","118579":"","118580":"","118581":"","118582":"","118583":"","118584":"","118585":"","118586":"","118587":"","118588":"","118589":"","118590":"","118591":"","118592":"","118593":"","118594":"","118595":"","118596":"","118597":"","118598":"","119134":"𝅗","119135":"𝅘","119136":"𝅘","119137":"𝅘","119138":"𝅘","119139":"𝅘","119140":"𝅘","119141":"","119142":"","119143":"","119144":"","119145":"","119149":"","119150":"","119151":"","119152":"","119153":"","119154":"","119163":"","119164":"","119165":"","119166":"","119167":"","119168":"","119169":"","119170":"","119173":"","119174":"","119175":"","119176":"","119177":"","119178":"","119179":"","119210":"","119211":"","119212":"","119213":"","119227":"𝆹","119228":"𝆺","119229":"𝆹","119230":"𝆺","119231":"𝆹","119232":"𝆺","119362":"","119363":"","119364":"","121344":"","121345":"","121346":"","121347":"","121348":"","121349":"","121350":"","121351":"","121352":"","121353":"","121354":"","121355":"","121356":"","121357":"","121358":"","121359":"","121360":"","121361":"","121362":"","121363":"","121364":"","121365":"","121366":"","121367":"","121368":"","121369":"","121370":"","121371":"","121372":"","121373":"","121374":"","121375":"","121376":"","121377":"","121378":"","121379":"","121380":"","121381":"","121382":"","121383":"","121384":"","121385":"","121386":"","121387":"","121388":"","121389":"","121390":"","121391":"","121392":"","121393":"","121394":"","121395":"","121396":"","121397":"","121398":"","121403":"","121404":"","121405":"","121406":"","121407":"","121408":"","121409":"","121410":"","121411":"","121412":"","121413":"","121414":"","121415":"","121416":"","121417":"","121418":"","121419":"","121420":"","121421":"","121422":"","121423":"","121424":"","121425":"","121426":"","121427":"","121428":"","121429":"","121430":"","121431":"","121432":"","121433":"","121434":"","121435":"","121436":"","121437":"","121438":"","121439":"","121440":"","121441":"","121442":"","121443":"","121444":"","121445":"","121446":"","121447":"","121448":"","121449":"","121450":"","121451":"","121452":"","121461":"","121476":"","121499":"","121500":"","121501":"","121502":"","121503":"","121505":"","121506":"","121507":"","121508":"","121509":"","121510":"","121511":"","121512":"","121513":"","121514":"","121515":"","121516":"","121517":"","121518":"","121519":"","122880":"","122881":"","122882":"","122883":"","122884":"","122885":"","122886":"","122888":"","122889":"","122890":"","122891":"","122892":"","122893":"","122894":"","122895":"","122896":"","122897":"","122898":"","122899":"","122900":"","122901":"","122902":"","122903":"","122904":"","122907":"","122908":"","122909":"","122910":"","122911":"","122912":"","122913":"","122915":"","122916":"","122918":"","122919":"","122920":"","122921":"","122922":"","123023":"","123184":"","123185":"","123186":"","123187":"","123188":"","123189":"","123190":"","123566":"","123628":"","123629":"","123630":"","123631":"","124140":"","124141":"","124142":"","124143":"","124398":"","124399":"","124643":"","124646":"","124654":"","124655":"","124661":"","125136":"","125137":"","125138":"","125139":"","125140":"","125141":"","125142":"","125184":"𞤢","125185":"𞤣","125186":"𞤤","125187":"𞤥","125188":"𞤦","125189":"𞤧","125190":"𞤨","125191":"𞤩","125192":"𞤪","125193":"𞤫","125194":"𞤬","125195":"𞤭","125196":"𞤮","125197":"𞤯","125198":"𞤰","125199":"𞤱","125200":"𞤲","125201":"𞤳","125202":"𞤴","125203":"𞤵","125204":"𞤶","125205":"𞤷","125206":"𞤸","125207":"𞤹","125208":"𞤺","125209":"𞤻","125210":"𞤼","125211":"𞤽","125212":"𞤾","125213":"𞤿","125214":"𞥀","125215":"𞥁","125216":"𞥂","125217":"𞥃","125252":"","125253":"","125254":"","125255":"","125256":"","125257":"","125258":"","194560":"丽","194561":"丸","194562":"乁","194563":"𠄢","194564":"你","194565":"侮","194566":"侻","194567":"倂","194568":"偺","194569":"備","194570":"僧","194571":"像","194572":"㒞","194573":"𠘺","194574":"免","194575":"兔","194576":"兤","194577":"具","194578":"𠔜","194579":"㒹","194580":"內","194581":"再","194582":"𠕋","194583":"冗","194584":"冤","194585":"仌","194586":"冬","194587":"况","194588":"𩇟","194589":"凵","194590":"刃","194591":"㓟","194592":"刻","194593":"剆","194594":"割","194595":"剷","194596":"㔕","194597":"勇","194598":"勉","194599":"勤","194600":"勺","194601":"包","194602":"匆","194603":"北","194604":"卉","194605":"卑","194606":"博","194607":"即","194608":"卽","194609":"卿","194610":"卿","194611":"卿","194612":"𠨬","194613":"灰","194614":"及","194615":"叟","194616":"𠭣","194617":"叫","194618":"叱","194619":"吆","194620":"咞","194621":"吸","194622":"呈","194623":"周","194624":"咢","194625":"哶","194626":"唐","194627":"啓","194628":"啣","194629":"善","194630":"善","194631":"喙","194632":"喫","194633":"喳","194634":"嗂","194635":"圖","194636":"嘆","194637":"圗","194638":"噑","194639":"噴","194640":"切","194641":"壮","194642":"城","194643":"埴","194644":"堍","194645":"型","194646":"堲","194647":"報","194648":"墬","194649":"𡓤","194650":"売","194651":"壷","194652":"夆","194653":"多","194654":"夢","194655":"奢","194656":"𡚨","194657":"𡛪","194658":"姬","194659":"娛","194660":"娧","194661":"姘","194662":"婦","194663":"㛮","194664":"㛼","194665":"嬈","194666":"嬾","194667":"嬾","194668":"𡧈","194669":"寃","194670":"寘","194671":"寧","194672":"寳","194673":"𡬘","194674":"寿","194675":"将","194676":"当","194677":"尢","194678":"㞁","194679":"屠","194680":"屮","194681":"峀","194682":"岍","194683":"𡷤","194684":"嵃","194685":"𡷦","194686":"嵮","194687":"嵫","194688":"嵼","194689":"巡","194690":"巢","194691":"㠯","194692":"巽","194693":"帨","194694":"帽","194695":"幩","194696":"㡢","194697":"𢆃","194698":"㡼","194699":"庰","194700":"庳","194701":"庶","194702":"廊","194703":"𪎒","194704":"廾","194705":"𢌱","194706":"𢌱","194707":"舁","194708":"弢","194709":"弢","194710":"㣇","194711":"𣊸","194712":"𦇚","194713":"形","194714":"彫","194715":"㣣","194716":"徚","194717":"忍","194718":"志","194719":"忹","194720":"悁","194721":"㤺","194722":"㤜","194723":"悔","194724":"𢛔","194725":"惇","194726":"慈","194727":"慌","194728":"慎","194729":"慌","194730":"慺","194731":"憎","194732":"憲","194733":"憤","194734":"憯","194735":"懞","194736":"懲","194737":"懶","194738":"成","194739":"戛","194740":"扝","194741":"抱","194742":"拔","194743":"捐","194744":"𢬌","194745":"挽","194746":"拼","194747":"捨","194748":"掃","194749":"揤","194750":"𢯱","194751":"搢","194752":"揅","194753":"掩","194754":"㨮","194755":"摩","194756":"摾","194757":"撝","194758":"摷","194759":"㩬","194760":"敏","194761":"敬","194762":"𣀊","194763":"旣","194764":"書","194765":"晉","194766":"㬙","194767":"暑","194768":"㬈","194769":"㫤","194770":"冒","194771":"冕","194772":"最","194773":"暜","194774":"肭","194775":"䏙","194776":"朗","194777":"望","194778":"朡","194779":"杞","194780":"杓","194781":"𣏃","194782":"㭉","194783":"柺","194784":"枅","194785":"桒","194786":"梅","194787":"𣑭","194788":"梎","194789":"栟","194790":"椔","194791":"㮝","194792":"楂","194793":"榣","194794":"槪","194795":"檨","194796":"𣚣","194797":"櫛","194798":"㰘","194799":"次","194800":"𣢧","194801":"歔","194802":"㱎","194803":"歲","194804":"殟","194805":"殺","194806":"殻","194807":"𣪍","194808":"𡴋","194809":"𣫺","194810":"汎","194811":"𣲼","194812":"沿","194813":"泍","194814":"汧","194815":"洖","194816":"派","194817":"海","194818":"流","194819":"浩","194820":"浸","194821":"涅","194822":"𣴞","194823":"洴","194824":"港","194825":"湮","194826":"㴳","194827":"滋","194828":"滇","194829":"𣻑","194830":"淹","194831":"潮","194832":"𣽞","194833":"𣾎","194834":"濆","194835":"瀹","194836":"瀞","194837":"瀛","194838":"㶖","194839":"灊","194840":"災","194841":"灷","194842":"炭","194843":"𠔥","194844":"煅","194845":"𤉣","194846":"熜","194847":"𤎫","194848":"爨","194849":"爵","194850":"牐","194851":"𤘈","194852":"犀","194853":"犕","194854":"𤜵","194855":"𤠔","194856":"獺","194857":"王","194858":"㺬","194859":"玥","194860":"㺸","194861":"㺸","194862":"瑇","194863":"瑜","194864":"瑱","194865":"璅","194866":"瓊","194867":"㼛","194868":"甤","194869":"𤰶","194870":"甾","194871":"𤲒","194872":"異","194873":"𢆟","194874":"瘐","194875":"𤾡","194876":"𤾸","194877":"𥁄","194878":"㿼","194879":"䀈","194880":"直","194881":"𥃳","194882":"𥃲","194883":"𥄙","194884":"𥄳","194885":"眞","194886":"真","194887":"真","194888":"睊","194889":"䀹","194890":"瞋","194891":"䁆","194892":"䂖","194893":"𥐝","194894":"硎","194895":"碌","194896":"磌","194897":"䃣","194898":"𥘦","194899":"祖","194900":"𥚚","194901":"𥛅","194902":"福","194903":"秫","194904":"䄯","194905":"穀","194906":"穊","194907":"穏","194908":"𥥼","194909":"𥪧","194910":"𥪧","194911":"竮","194912":"䈂","194913":"𥮫","194914":"篆","194915":"築","194916":"䈧","194917":"𥲀","194918":"糒","194919":"䊠","194920":"糨","194921":"糣","194922":"紀","194923":"𥾆","194924":"絣","194925":"䌁","194926":"緇","194927":"縂","194928":"繅","194929":"䌴","194930":"𦈨","194931":"𦉇","194932":"䍙","194933":"𦋙","194934":"罺","194935":"𦌾","194936":"羕","194937":"翺","194938":"者","194939":"𦓚","194940":"𦔣","194941":"聠","194942":"𦖨","194943":"聰","194944":"𣍟","194945":"䏕","194946":"育","194947":"脃","194948":"䐋","194949":"脾","194950":"媵","194951":"𦞧","194952":"𦞵","194953":"𣎓","194954":"𣎜","194955":"舁","194956":"舄","194957":"辞","194958":"䑫","194959":"芑","194960":"芋","194961":"芝","194962":"劳","194963":"花","194964":"芳","194965":"芽","194966":"苦","194967":"𦬼","194968":"若","194969":"茝","194970":"荣","194971":"莭","194972":"茣","194973":"莽","194974":"菧","194975":"著","194976":"荓","194977":"菊","194978":"菌","194979":"菜","194980":"𦰶","194981":"𦵫","194982":"𦳕","194983":"䔫","194984":"蓱","194985":"蓳","194986":"蔖","194987":"𧏊","194988":"蕤","194989":"𦼬","194990":"䕝","194991":"䕡","194992":"𦾱","194993":"𧃒","194994":"䕫","194995":"虐","194996":"虜","194997":"虧","194998":"虩","194999":"蚩","195000":"蚈","195001":"蜎","195002":"蛢","195003":"蝹","195004":"蜨","195005":"蝫","195006":"螆","195007":"䗗","195008":"蟡","195009":"蠁","195010":"䗹","195011":"衠","195012":"衣","195013":"𧙧","195014":"裗","195015":"裞","195016":"䘵","195017":"裺","195018":"㒻","195019":"𧢮","195020":"𧥦","195021":"䚾","195022":"䛇","195023":"誠","195024":"諭","195025":"變","195026":"豕","195027":"𧲨","195028":"貫","195029":"賁","195030":"贛","195031":"起","195032":"𧼯","195033":"𠠄","195034":"跋","195035":"趼","195036":"跰","195037":"𠣞","195038":"軔","195039":"輸","195040":"𨗒","195041":"𨗭","195042":"邔","195043":"郱","195044":"鄑","195045":"𨜮","195046":"鄛","195047":"鈸","195048":"鋗","195049":"鋘","195050":"鉼","195051":"鏹","195052":"鐕","195053":"𨯺","195054":"開","195055":"䦕","195056":"閷","195057":"𨵷","195058":"䧦","195059":"雃","195060":"嶲","195061":"霣","195062":"𩅅","195063":"𩈚","195064":"䩮","195065":"䩶","195066":"韠","195067":"𩐊","195068":"䪲","195069":"𩒖","195070":"頋","195071":"頋","195072":"頩","195073":"𩖶","195074":"飢","195075":"䬳","195076":"餩","195077":"馧","195078":"駂","195079":"駾","195080":"䯎","195081":"𩬰","195082":"鬒","195083":"鱀","195084":"鳽","195085":"䳎","195086":"䳭","195087":"鵧","195088":"𪃎","195089":"䳸","195090":"𪄅","195091":"𪈎","195092":"𪊑","195093":"麻","195094":"䵖","195095":"黹","195096":"黾","195097":"鼅","195098":"鼏","195099":"鼖","195100":"鼻","195101":"𪘀","917760":"","917761":"","917762":"","917763":"","917764":"","917765":"","917766":"","917767":"","917768":"","917769":"","917770":"","917771":"","917772":"","917773":"","917774":"","917775":"","917776":"","917777":"","917778":"","917779":"","917780":"","917781":"","917782":"","917783":"","917784":"","917785":"","917786":"","917787":"","917788":"","917789":"","917790":"","917791":"","917792":"","917793":"","917794":"","917795":"","917796":"","917797":"","917798":"","917799":"","917800":"","917801":"","917802":"","917803":"","917804":"","917805":"","917806":"","917807":"","917808":"","917809":"","917810":"","917811":"","917812":"","917813":"","917814":"","917815":"","917816":"","917817":"","917818":"","917819":"","917820":"","917821":"","917822":"","917823":"","917824":"","917825":"","917826":"","917827":"","917828":"","917829":"","917830":"","917831":"","917832":"","917833":"","917834":"","917835":"","917836":"","917837":"","917838":"","917839":"","917840":"","917841":"","917842":"","917843":"","917844":"","917845":"","917846":"","917847":"","917848":"","917849":"","917850":"","917851":"","917852":"","917853":"","917854":"","917855":"","917856":"","917857":"","917858":"","917859":"","917860":"","917861":"","917862":"","917863":"","917864":"","917865":"","917866":"","917867":"","917868":"","917869":"","917870":"","917871":"","917872":"","917873":"","917874":"","917875":"","917876":"","917877":"","917878":"","917879":"","917880":"","917881":"","917882":"","917883":"","917884":"","917885":"","917886":"","917887":"","917888":"","917889":"","917890":"","917891":"","917892":"","917893":"","917894":"","917895":"","917896":"","917897":"","917898":"","917899":"","917900":"","917901":"","917902":"","917903":"","917904":"","917905":"","917906":"","917907":"","917908":"","917909":"","917910":"","917911":"","917912":"","917913":"","917914":"","917915":"","917916":"","917917":"","917918":"","917919":"","917920":"","917921":"","917922":"","917923":"","917924":"","917925":"","917926":"","917927":"","917928":"","917929":"","917930":"","917931":"","917932":"","917933":"","917934":"","917935":"","917936":"","917937":"","917938":"","917939":"","917940":"","917941":"","917942":"","917943":"","917944":"","917945":"","917946":"","917947":"","917948":"","917949":"","917950":"","917951":"","917952":"","917953":"","917954":"","917955":"","917956":"","917957":"","917958":"","917959":"","917960":"","917961":"","917962":"","917963":"","917964":"","917965":"","917966":"","917967":"","917968":"","917969":"","917970":"","917971":"","917972":"","917973":"","917974":"","917975":"","917976":"","917977":"","917978":"","917979":"","917980":"","917981":"","917982":"","917983":"","917984":"","917985":"","917986":"","917987":"","917988":"","917989":"","917990":"","917991":"","917992":"","917993":"","917994":"","917995":"","917996":"","917997":"","917998":"","917999":""}' AS characters;--> statement-breakpoint
CREATE TRIGGER apply_invited_listing_access
AFTER INSERT ON member
WHEN EXISTS (
  SELECT 1 FROM invitation i JOIN user u ON u.id = NEW.userId
  WHERE i.organizationId = NEW.organizationId AND lower(i.email) = lower(u.email)
    AND i.role = NEW.role AND i.status = 'accepted' AND i.listing_access IS NOT NULL
)
BEGIN
  SELECT CASE WHEN (
    SELECT count(*) FROM invitation i JOIN user u ON u.id = NEW.userId
    WHERE i.organizationId = NEW.organizationId AND lower(i.email) = lower(u.email)
      AND i.role = NEW.role AND i.status = 'accepted' AND i.listing_access IS NOT NULL AND u.emailVerified = 1
  ) <> 1 THEN RAISE(ABORT, 'Invitation listing access has no unique verified recipient') END;
  INSERT INTO listing_message_members (organization_id, listing_id, member_id, access)
    SELECT NEW.organizationId, json_extract(grant.value, '$.listing_id'), NEW.id, json_extract(grant.value, '$.access')
    FROM invitation i JOIN user u ON u.id = NEW.userId, json_each(i.listing_access) grant
    WHERE i.organizationId = NEW.organizationId AND lower(i.email) = lower(u.email)
      AND i.role = NEW.role AND i.status = 'accepted' AND i.listing_access IS NOT NULL;
  UPDATE invitation SET listing_access = NULL
    WHERE organizationId = NEW.organizationId AND lower(email) = (SELECT lower(email) FROM user WHERE id = NEW.userId)
      AND role = NEW.role AND status = 'accepted' AND listing_access IS NOT NULL;
END;

--> statement-breakpoint
CREATE TRIGGER stay_nights_app_occupancy_insert
BEFORE INSERT ON stay_nights
WHEN EXISTS (SELECT 1 FROM bookings WHERE id = NEW.booking_id AND owner = 'app')
AND EXISTS (
  SELECT 1 FROM occupied_stay_nights n
  WHERE n.organization_id = NEW.organization_id AND n.product_id = NEW.product_id
    AND n.date = NEW.date AND n.booking_id <> NEW.booking_id
)
BEGIN
  SELECT RAISE(ABORT, 'STAY_NIGHT_OCCUPIED');
END;
--> statement-breakpoint
CREATE VIRTUAL TABLE search_index USING fts5(text, short_grams, scope, kind, tokenize='trigram case_sensitive 1');
--> statement-breakpoint
CREATE TRIGGER search_index_conversations_insert AFTER INSERT ON conversations BEGIN INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(name, '') || char(10) || COALESCE(json_extract(payload_json, '$.guest.name'), '') || char(10) || COALESCE(json_extract(payload_json, '$.guest.email'), '') || char(10) || COALESCE(json_extract(payload_json, '$.guest.phone'), '') || char(10) || COALESCE(replace(replace(replace(replace(replace(replace(json_extract(payload_json, '$.guest.phone'), ' ', ''), '-', ''), '(', ''), ')', ''), '.', ''), '+', ''), '') || char(10) || COALESCE(json_extract(payload_json, '$.participant.title'), '') FROM conversations WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 0, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't00;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_conversations_update AFTER UPDATE OF organization_id, id, name, payload_json ON conversations BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 0; INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(name, '') || char(10) || COALESCE(json_extract(payload_json, '$.guest.name'), '') || char(10) || COALESCE(json_extract(payload_json, '$.guest.email'), '') || char(10) || COALESCE(json_extract(payload_json, '$.guest.phone'), '') || char(10) || COALESCE(replace(replace(replace(replace(replace(replace(json_extract(payload_json, '$.guest.phone'), ' ', ''), '-', ''), '(', ''), ')', ''), '.', ''), '+', ''), '') || char(10) || COALESCE(json_extract(payload_json, '$.participant.title'), '') FROM conversations WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 0, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't00;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_conversations_delete AFTER DELETE ON conversations BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 0; END;
--> statement-breakpoint
INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(name, '') || char(10) || COALESCE(json_extract(payload_json, '$.guest.name'), '') || char(10) || COALESCE(json_extract(payload_json, '$.guest.email'), '') || char(10) || COALESCE(json_extract(payload_json, '$.guest.phone'), '') || char(10) || COALESCE(replace(replace(replace(replace(replace(replace(json_extract(payload_json, '$.guest.phone'), ' ', ''), '-', ''), '(', ''), ')', ''), '.', ''), '+', ''), '') || char(10) || COALESCE(json_extract(payload_json, '$.participant.title'), '') FROM conversations
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 0, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't00;'
      FROM normalized LEFT JOIN short_terms USING (id);
--> statement-breakpoint
CREATE TRIGGER search_index_messages_insert AFTER INSERT ON messages BEGIN INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(body, '') || char(10) || COALESCE(json_extract(payload_json, '$.meta.name'), '') FROM messages WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 1, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't01;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_messages_update AFTER UPDATE OF organization_id, id, body, payload_json ON messages BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 1; INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(body, '') || char(10) || COALESCE(json_extract(payload_json, '$.meta.name'), '') FROM messages WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 1, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't01;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_messages_delete AFTER DELETE ON messages BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 1; END;
--> statement-breakpoint
INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(body, '') || char(10) || COALESCE(json_extract(payload_json, '$.meta.name'), '') FROM messages
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 1, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't01;'
      FROM normalized LEFT JOIN short_terms USING (id);
--> statement-breakpoint
CREATE TRIGGER search_index_products_insert AFTER INSERT ON products BEGIN INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(name, '') FROM products WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 2, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't02;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_products_update AFTER UPDATE OF organization_id, id, name ON products BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 2; INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(name, '') FROM products WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 2, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't02;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_products_delete AFTER DELETE ON products BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 2; END;
--> statement-breakpoint
INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(name, '') FROM products
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 2, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't02;'
      FROM normalized LEFT JOIN short_terms USING (id);
--> statement-breakpoint
CREATE TRIGGER search_index_product_stay_configs_insert AFTER INSERT ON product_stay_configs BEGIN INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(internal_name, '') FROM product_stay_configs WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 3, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't03;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_product_stay_configs_update AFTER UPDATE OF organization_id, product_id, internal_name ON product_stay_configs BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 3; INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(internal_name, '') FROM product_stay_configs WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 3, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't03;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_product_stay_configs_delete AFTER DELETE ON product_stay_configs BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 3; END;
--> statement-breakpoint
INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(internal_name, '') FROM product_stay_configs
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 3, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't03;'
      FROM normalized LEFT JOIN short_terms USING (id);
--> statement-breakpoint
CREATE TRIGGER search_index_business_locations_insert AFTER INSERT ON business_locations BEGIN INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(title, '') FROM business_locations WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 4, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't04;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_business_locations_update AFTER UPDATE OF organization_id, id, title ON business_locations BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 4; INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(title, '') FROM business_locations WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 4, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't04;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_business_locations_delete AFTER DELETE ON business_locations BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 4; END;
--> statement-breakpoint
INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(title, '') FROM business_locations
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 4, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't04;'
      FROM normalized LEFT JOIN short_terms USING (id);
--> statement-breakpoint
CREATE TRIGGER search_index_bookings_insert AFTER INSERT ON bookings BEGIN INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(id, '') || char(10) || COALESCE(channel_booking_id, '') || char(10) || COALESCE(external_booking_id, '') FROM bookings WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 5, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't05;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_bookings_update AFTER UPDATE OF organization_id, id, channel_booking_id, external_booking_id ON bookings BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 5; INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(id, '') || char(10) || COALESCE(channel_booking_id, '') || char(10) || COALESCE(external_booking_id, '') FROM bookings WHERE rowid = new.rowid
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 5, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't05;'
      FROM normalized LEFT JOIN short_terms USING (id); END;
--> statement-breakpoint
CREATE TRIGGER search_index_bookings_delete AFTER DELETE ON bookings BEGIN DELETE FROM search_index WHERE rowid = old.rowid * 8 + 5; END;
--> statement-breakpoint
INSERT INTO search_index(rowid, text, short_grams, scope, kind)
      WITH RECURSIVE inputs(id, organization_id, value) AS MATERIALIZED (
        SELECT rowid, organization_id, COALESCE(id, '') || char(10) || COALESCE(channel_booking_id, '') || char(10) || COALESCE(external_booking_id, '') FROM bookings
      ), folds(codepoint, folded) AS MATERIALIZED (
        SELECT CAST(key AS INTEGER), value FROM json_each((SELECT characters FROM search_character_folds))
      ), characters(id, position, character) AS (
        SELECT id, 1, substr(value, 1, 1) FROM inputs WHERE length(CAST(value AS BLOB)) > length(value)
        UNION ALL SELECT characters.id, position + 1, substr(inputs.value, position + 1, 1)
        FROM characters JOIN inputs USING (id) WHERE position < length(inputs.value)
      ), normalized(id, organization_id, value) AS MATERIALIZED (
        SELECT id, organization_id, lower(value) FROM inputs WHERE length(CAST(value AS BLOB)) = length(value)
        UNION ALL SELECT characters.id, inputs.organization_id,
          group_concat(COALESCE(folds.folded, lower(characters.character)), '' ORDER BY position)
        FROM characters JOIN inputs USING (id)
        LEFT JOIN folds ON folds.codepoint = unicode(characters.character) GROUP BY characters.id
      ), positions(id, position) AS (
        SELECT id, 1 FROM normalized WHERE length(value) > 0
        UNION ALL SELECT positions.id, position + 1 FROM positions JOIN normalized USING (id)
        WHERE position < length(normalized.value)
      ), terms(id, value) AS (
        SELECT id, 'u' || printf('%06x', unicode(substr(normalized.value, position, 1))) || ';'
        FROM positions JOIN normalized USING (id)
        UNION ALL SELECT id, 'b' || printf('%06x', unicode(substr(normalized.value, position, 1))) || printf('%06x', unicode(substr(normalized.value, position + 1, 1))) || ';'
        FROM positions JOIN normalized USING (id) WHERE position < length(normalized.value)
      ), short_terms(id, value) AS MATERIALIZED (
        SELECT id, group_concat(value, ' ') FROM (SELECT DISTINCT id, value FROM terms) GROUP BY id
      ) SELECT normalized.id * 8 + 5, normalized.value, COALESCE(short_terms.value, ''),
        'o' || lower(hex(normalized.organization_id)) || ';', 't05;'
      FROM normalized LEFT JOIN short_terms USING (id);

CREATE TABLE `condition_report_items` (
	`id` text PRIMARY KEY NOT NULL,
	`report_id` text NOT NULL,
	`room` text NOT NULL,
	`item` text NOT NULL,
	`name` text,
	`rating` text,
	`note` text,
	`cost_minor` integer,
	`photo_ids` text NOT NULL,
	FOREIGN KEY (`report_id`) REFERENCES `condition_reports`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "condition_report_items_rating_check" CHECK(rating IN ('good', 'cosmetic', 'repair')),
	CONSTRAINT "condition_report_items_cost_check" CHECK(cost_minor >= 0),
	CONSTRAINT "condition_report_items_photos_check" CHECK(json_type(photo_ids) = 'array' AND json_array_length(photo_ids) <= 8)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `condition_report_item_room_unique` ON `condition_report_items` (`report_id`,`room`,`item`);--> statement-breakpoint
CREATE TABLE `condition_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`booking_id` text NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`tenant_keys` text NOT NULL,
	`rooms` text NOT NULL,
	`acknowledgements` text NOT NULL,
	`version` integer NOT NULL,
	`submitted_at` text,
	`submitted_by` text,
	FOREIGN KEY (`organization_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "condition_reports_kind_check" CHECK(kind IN ('move_in', 'move_out')),
	CONSTRAINT "condition_reports_status_check" CHECK(status IN ('draft', 'submitted') AND (status = 'submitted') = (submitted_at IS NOT NULL AND submitted_by IS NOT NULL)),
	CONSTRAINT "condition_reports_json_check" CHECK(json_type(tenant_keys) = 'array' AND json_type(rooms) = 'array' AND json_type(acknowledgements) = 'object'),
	CONSTRAINT "condition_reports_version_check" CHECK(version > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `condition_reports_booking_kind_unique` ON `condition_reports` (`organization_id`,`booking_id`,`kind`);--> statement-breakpoint
ALTER TABLE `bookings` ADD `lease_renewal_of` text REFERENCES bookings(id);--> statement-breakpoint
ALTER TABLE `bookings` ADD `lease_end_confirmed_at` text;--> statement-breakpoint
CREATE UNIQUE INDEX `bookings_lease_renewal_unique` ON `bookings` (`lease_renewal_of`) WHERE lease_renewal_of IS NOT NULL AND status <> 'cancelled';

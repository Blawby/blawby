-- A night keeps the home it was slept in: its claim names the booking alone, so a guest moved partway
-- through a stay leaves the nights already slept on the home they were slept in. The view reads stay_nights,
-- so it is dropped before the rebuild and made again after it, unchanged.
DROP VIEW `occupied_stay_nights`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_stay_nights` (
	`organization_id` text NOT NULL,
	`product_id` text NOT NULL,
	`date` text NOT NULL,
	`booking_id` text NOT NULL,
	`held_order` integer,
	PRIMARY KEY(`booking_id`, `date`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "stay_nights_date_check" CHECK(date(date, '+0 days') IS date)
);
--> statement-breakpoint
INSERT INTO `__new_stay_nights`("organization_id", "product_id", "date", "booking_id", "held_order") SELECT "organization_id", "product_id", "date", "booking_id", "held_order" FROM `stay_nights`;--> statement-breakpoint
DROP TABLE `stay_nights`;--> statement-breakpoint
ALTER TABLE `__new_stay_nights` RENAME TO `stay_nights`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `stay_nights_home_date_idx` ON `stay_nights` (`product_id`,`date`,`booking_id`);--> statement-breakpoint
CREATE VIEW `occupied_stay_nights` AS
  SELECT n.organization_id, n.product_id, n.date, n.booking_id,
    COALESCE(n.held_order, (SELECT CAST(ROUND(unixepoch(b.created_at, 'subsec') * 1000) AS INTEGER)
      FROM bookings b WHERE b.organization_id = n.organization_id AND b.id = n.booking_id)) AS held_order
  FROM stay_nights n
  UNION ALL
  SELECT n.organization_id, b.booked_product_id, n.date, n.booking_id,
    COALESCE(n.held_order, CAST(ROUND(unixepoch(b.created_at, 'subsec') * 1000) AS INTEGER)) AS held_order FROM bookings b
  JOIN stay_nights n ON n.organization_id = b.organization_id AND n.booking_id = b.id
  WHERE b.status = 'confirmed' AND b.booked_product_id IS NOT NULL AND b.booked_product_id <> n.product_id
;

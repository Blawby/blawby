ALTER TABLE `stay_nights` ADD `held_order` integer;--> statement-breakpoint
-- Preserve the first-holder order used by the existing staging database.
UPDATE `stay_nights` SET `held_order` = (
  SELECT CAST(ROUND(unixepoch(b.created_at, 'subsec') * 1000) AS INTEGER)
  FROM bookings b WHERE b.organization_id = stay_nights.organization_id AND b.id = stay_nights.booking_id
);--> statement-breakpoint
DROP VIEW `occupied_stay_nights`;--> statement-breakpoint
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

ALTER TABLE `product_stay_configs` ADD `unit_id` text;--> statement-breakpoint
CREATE INDEX `product_stay_configs_org_unit_idx` ON `product_stay_configs` (`organization_id`,`unit_id`);--> statement-breakpoint
CREATE INDEX `product_stay_configs_org_occupancy_idx` ON `product_stay_configs` (`organization_id`,unit_id IS NULL,CASE WHEN unit_id IS NULL THEN product_id ELSE unit_id END);--> statement-breakpoint
CREATE INDEX `bookings_org_booked_product_starts_idx` ON `bookings` (`organization_id`,`booked_product_id`,`starts_at`);--> statement-breakpoint
DROP VIEW `occupied_stay_nights`;--> statement-breakpoint
CREATE VIEW `occupied_stay_nights` AS 
  SELECT n.organization_id, target.product_id, n.date, n.booking_id,
    COALESCE(n.held_order, CAST(ROUND(unixepoch(b.created_at, 'subsec') * 1000) AS INTEGER)) AS held_order,
    source.product_id AS source_product_id, COALESCE(NULLIF(source.internal_name, ''), source_home.name) AS source_internal_name,
    b.product_id AS booking_product_id, b.created_at, b.starts_at, b.ends_at
  FROM product_stay_configs target
  JOIN product_stay_configs source ON source.organization_id = target.organization_id
    AND (source.unit_id IS NULL) = (target.unit_id IS NULL)
    AND (CASE WHEN source.unit_id IS NULL THEN source.product_id ELSE source.unit_id END) = (CASE WHEN target.unit_id IS NULL THEN target.product_id ELSE target.unit_id END)
  JOIN stay_nights n ON n.organization_id = source.organization_id AND n.product_id = source.product_id
  JOIN bookings b ON b.organization_id = n.organization_id AND b.id = n.booking_id
  JOIN products source_home ON source_home.organization_id = source.organization_id AND source_home.id = source.product_id
    AND (source_home.removed_at IS NULL OR b.status = 'confirmed')
  UNION ALL
  SELECT n.organization_id, target.product_id, n.date, n.booking_id,
    COALESCE(n.held_order, CAST(ROUND(unixepoch(b.created_at, 'subsec') * 1000) AS INTEGER)),
    source.product_id AS source_product_id, COALESCE(NULLIF(source.internal_name, ''), source_home.name) AS source_internal_name,
    b.product_id AS booking_product_id, b.created_at, b.starts_at, b.ends_at
  FROM product_stay_configs target
  JOIN product_stay_configs source ON source.organization_id = target.organization_id
    AND (source.unit_id IS NULL) = (target.unit_id IS NULL)
    AND (CASE WHEN source.unit_id IS NULL THEN source.product_id ELSE source.unit_id END) = (CASE WHEN target.unit_id IS NULL THEN target.product_id ELSE target.unit_id END)
  JOIN bookings b ON b.organization_id = source.organization_id AND b.booked_product_id = source.product_id AND b.status = 'confirmed'
  JOIN stay_nights n ON n.organization_id = b.organization_id AND n.booking_id = b.id AND n.product_id <> b.booked_product_id
  JOIN products source_home ON source_home.organization_id = source.organization_id AND source_home.id = source.product_id
;
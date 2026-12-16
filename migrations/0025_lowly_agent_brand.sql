DROP VIEW `occupied_stay_nights`;--> statement-breakpoint
CREATE VIEW `occupied_stay_nights` AS 
  SELECT n.organization_id, target.product_id, n.date, n.booking_id,
    COALESCE(n.held_order, CAST(ROUND(unixepoch(b.created_at, 'subsec') * 1000) AS INTEGER)) AS held_order,
    source.product_id AS source_product_id, source.internal_name AS source_internal_name,
    b.product_id AS booking_product_id, b.created_at, b.starts_at, b.ends_at
  FROM product_stay_configs target
  JOIN product_stay_configs source ON source.organization_id = target.organization_id
    AND (source.product_id = target.product_id OR (target.unit_id IS NOT NULL AND source.unit_id = target.unit_id))
  JOIN stay_nights n ON n.organization_id = source.organization_id AND n.product_id = source.product_id
  JOIN bookings b ON b.organization_id = n.organization_id AND b.id = n.booking_id
  JOIN products source_home ON source_home.organization_id = source.organization_id AND source_home.id = source.product_id
    AND (source_home.removed_at IS NULL OR b.status = 'confirmed')
  UNION ALL
  SELECT n.organization_id, target.product_id, n.date, n.booking_id,
    COALESCE(n.held_order, CAST(ROUND(unixepoch(b.created_at, 'subsec') * 1000) AS INTEGER)),
    source.product_id AS source_product_id, source.internal_name AS source_internal_name,
    b.product_id AS booking_product_id, b.created_at, b.starts_at, b.ends_at
  FROM product_stay_configs target
  JOIN product_stay_configs source ON source.organization_id = target.organization_id
    AND (source.product_id = target.product_id OR (target.unit_id IS NOT NULL AND source.unit_id = target.unit_id))
  JOIN bookings b ON b.organization_id = source.organization_id AND b.booked_product_id = source.product_id AND b.status = 'confirmed'
  JOIN stay_nights n ON n.organization_id = b.organization_id AND n.booking_id = b.id AND n.product_id <> b.booked_product_id
;
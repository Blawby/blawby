ALTER TABLE `product_booking_configs` ADD `weekend_adjustment_percent` real;
--> statement-breakpoint
-- Use the current one-time base offer in the same currency, preferring the home's location.
-- The absolute difference rounds to the nearest hundredth of a percent, with ties away from zero. Stop if a legacy weekend amount has no unambiguous positive base.
WITH weekend_bases AS (
  SELECT c.product_id, c.organization_id, w.unit_amount AS weekend_amount, p.unit_amount AS base_amount,
    DENSE_RANK() OVER (PARTITION BY w.id ORDER BY (p.location_id IS c.location_id) DESC) AS preference
  FROM prices w
  JOIN product_variants v ON v.organization_id = w.organization_id AND v.id = w.product_variant_id
  JOIN product_stay_configs c ON c.organization_id = v.organization_id AND c.product_id = v.product_id
  LEFT JOIN prices p ON p.organization_id = w.organization_id AND p.product_variant_id = w.product_variant_id
    AND p.currency = w.currency AND p.active = 1 AND p.weekend = 0 AND p.stay_date IS NULL AND p.type = 'one_time'
    AND (p.location_id IS NULL OR p.location_id = c.location_id)
    AND (p.valid_from_at IS NULL OR p.valid_from_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    AND (p.valid_until_at IS NULL OR p.valid_until_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  WHERE w.weekend = 1
), rounded AS (
  SELECT *, sign(weekend_amount - base_amount) *
    ((abs(weekend_amount - base_amount) * 20000 + base_amount) / (2 * base_amount)) AS rounded_percent
  FROM weekend_bases WHERE preference = 1
), adjustments AS (
  SELECT product_id, organization_id,
    CASE WHEN count(*) = 1 AND min(base_amount) > 0 AND abs(rounded_percent) <= 9007199254740991
      THEN rounded_percent / 100.0
      ELSE json('Weekend price requires one positive base price') END AS adjustment
  FROM rounded GROUP BY organization_id, product_id
)
UPDATE product_booking_configs AS b SET weekend_adjustment_percent = a.adjustment
FROM adjustments a WHERE a.organization_id = b.organization_id AND a.product_id = b.product_id;
--> statement-breakpoint
DELETE FROM prices AS w WHERE weekend = 1 AND EXISTS (
  SELECT 1 FROM product_variants v JOIN product_booking_configs b ON b.organization_id = v.organization_id AND b.product_id = v.product_id
  WHERE v.organization_id = w.organization_id AND v.id = w.product_variant_id AND b.weekend_adjustment_percent IS NOT NULL
);
--> statement-breakpoint
SELECT CASE WHEN EXISTS (SELECT 1 FROM prices WHERE weekend = 1) THEN json('Unconverted weekend price') END;

ALTER TABLE `bookings` ADD `channex_review_property_id` text;--> statement-breakpoint
ALTER TABLE `tasks` ADD `guest_review_feedback` text;--> statement-breakpoint
UPDATE bookings AS b
SET channex_review_property_id = m.property_id
FROM product_channel_mappings AS m
WHERE b.channex_review_id IS NOT NULL
  AND b.provider = 'channex' AND b.channel = 'airbnb'
  AND m.provider = b.provider AND m.enabled = 1
  AND m.organization_id = b.organization_id
  AND m.product_id = COALESCE(b.booked_product_id, b.product_id);

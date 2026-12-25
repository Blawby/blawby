-- iCal feeds are gone. A night row that exists only because a feed held it
-- carries nothing else (open, imported, no rules, no price), so it goes with
-- the feed, as removing a feed did: those nights read open from here on. A row
-- the host or a channel also set keeps everything except the feed's hold.
-- Production held no feeds when this was written.
DELETE FROM product_nights AS n WHERE n.connected_calendar_ids IS NOT NULL
  AND n.source = 'import' AND n.closed = 0 AND n.closed_for_reservation = 0 AND n.cancellation_policy IS NULL
  AND n.min_stay_arrival IS NULL AND n.max_stay IS NULL AND n.closed_to_arrival = 0 AND n.closed_to_departure = 0
  AND NOT EXISTS (SELECT 1 FROM prices p WHERE p.organization_id = n.organization_id AND p.stay_date = n.date
    AND p.product_variant_id IN (SELECT v.id FROM product_variants v WHERE v.organization_id = n.organization_id AND v.product_id = n.product_id));--> statement-breakpoint
DROP TABLE `stay_connected_calendars`;--> statement-breakpoint
DROP INDEX `product_stay_configs_calendar_export_token_idx`;--> statement-breakpoint
ALTER TABLE `product_stay_configs` DROP COLUMN `calendar_export_token`;--> statement-breakpoint
ALTER TABLE `product_nights` DROP COLUMN `connected_calendar_ids`;

CREATE TABLE `webhook_endpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`url` text NOT NULL,
	`signing_secret_ciphertext` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `webhook_endpoints_organization_url_unique` ON `webhook_endpoints` (`organization_id`,`url`);--> statement-breakpoint
ALTER TABLE `activity_entries` ADD `webhook_enqueued_at` text;--> statement-breakpoint
CREATE INDEX `activity_entries_webhook_pending_idx` ON `activity_entries` (`created_at`,`id`) WHERE webhook_enqueued_at IS NULL AND event_name IN ('reservation.created', 'reservation.updated', 'reservation.cancelled');
--> statement-breakpoint
CREATE TRIGGER reservation_webhook_insert AFTER INSERT ON bookings
    WHEN EXISTS (SELECT 1 FROM webhook_endpoints WHERE organization_id = NEW.organization_id)
    BEGIN
      INSERT INTO activity_entries (id, organization_id, event_name, actor_kind, payload_json, occurred_at, dedupe_key)
      VALUES (lower(hex(randomblob(16))), NEW.organization_id, 'reservation.created', 'system',
        json_object('endpoint_ids', json((SELECT json_group_array(id) FROM webhook_endpoints WHERE organization_id = NEW.organization_id)),
          'data', json_object('booking_id', NEW.id, 'organization_id', NEW.organization_id, 'product_id', NEW.product_id, 'location_id', NEW.location_id, 'status', NEW.status, 'starts_at', NEW.starts_at, 'ends_at', NEW.ends_at, 'timezone', NEW.timezone, 'party_size', NEW.party_size, 'actual_check_out_date', NEW.actual_check_out_date, 'version', NEW.version, 'updated_at', NEW.updated_at)),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        'reservation:' || lower(hex(randomblob(16))));
    END;
--> statement-breakpoint
CREATE TRIGGER reservation_webhook_update AFTER UPDATE ON bookings
    WHEN EXISTS (SELECT 1 FROM webhook_endpoints WHERE organization_id = NEW.organization_id) AND (NEW.product_id IS NOT OLD.product_id OR NEW.location_id IS NOT OLD.location_id OR NEW.status IS NOT OLD.status OR NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR NEW.timezone IS NOT OLD.timezone OR NEW.party_size IS NOT OLD.party_size OR NEW.actual_check_out_date IS NOT OLD.actual_check_out_date)
    BEGIN
      INSERT INTO activity_entries (id, organization_id, event_name, actor_kind, payload_json, occurred_at, dedupe_key)
      VALUES (lower(hex(randomblob(16))), NEW.organization_id, CASE WHEN NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN 'reservation.cancelled' ELSE 'reservation.updated' END, 'system',
        json_object('endpoint_ids', json((SELECT json_group_array(id) FROM webhook_endpoints WHERE organization_id = NEW.organization_id)),
          'data', json_object('booking_id', NEW.id, 'organization_id', NEW.organization_id, 'product_id', NEW.product_id, 'location_id', NEW.location_id, 'status', NEW.status, 'starts_at', NEW.starts_at, 'ends_at', NEW.ends_at, 'timezone', NEW.timezone, 'party_size', NEW.party_size, 'actual_check_out_date', NEW.actual_check_out_date, 'version', NEW.version, 'updated_at', NEW.updated_at)),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        'reservation:' || lower(hex(randomblob(16))));
    END;

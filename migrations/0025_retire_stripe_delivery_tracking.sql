DROP TABLE `payment_fee_reports`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_usage_events` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`activity_organization_id` text GENERATED ALWAYS AS (CASE WHEN provider_occurred_at IS NULL THEN organization_id END) VIRTUAL,
	`payment_id` text,
	`billing_basis_json` text,
	`provider_occurred_at` text,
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
	CONSTRAINT "usage_events_meter_check" CHECK((provider_occurred_at IS NULL AND payment_id IS NULL AND billing_basis_json IS NULL)
	  OR (provider_occurred_at IS NOT NULL AND resource IN ('captured_volume', 'stripe_cost', 'stripe_cost_adjustment', 'ad_spend') AND length(unit) = 3 AND unit = upper(unit)))
);
--> statement-breakpoint
INSERT INTO `__new_usage_events`("id", "organization_id", "payment_id", "billing_basis_json", "provider_occurred_at", "resource", "source", "provider", "channel", "session_id", "quantity", "unit", "metadata_json", "idempotency_key", "created_at") SELECT "id", "organization_id", "payment_id", "billing_basis_json", "provider_occurred_at", "resource", "source", "provider", "channel", "session_id", "quantity", "unit", "metadata_json", "idempotency_key", "created_at" FROM `usage_events`;--> statement-breakpoint
DROP TABLE `usage_events`;--> statement-breakpoint
ALTER TABLE `__new_usage_events` RENAME TO `usage_events`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `usage_events_organization_id_idempotency_key_unique` ON `usage_events` (`organization_id`,`idempotency_key`) WHERE provider_occurred_at IS NULL;--> statement-breakpoint
CREATE INDEX `usage_events_organization_resource_created_idx` ON `usage_events` (`organization_id`,`resource`,`created_at`);--> statement-breakpoint
CREATE INDEX `usage_events_org_created_idx` ON `usage_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `usage_events_activity_org_idx` ON `usage_events` (`activity_organization_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `usage_events_meter_key_unique` ON `usage_events` (`idempotency_key`) WHERE provider_occurred_at IS NOT NULL;
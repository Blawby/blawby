CREATE TABLE `__new_offline_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`booking_id` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`method` text NOT NULL,
	`paid_on` text NOT NULL,
	`reference` text,
	`note` text,
	`purpose` text DEFAULT 'payment' NOT NULL,
	`period_start` text,
	`payment_id` text,
	`refund_id` text,
	`idempotency_key` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`created_by` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`refund_id`) REFERENCES `payment_refunds`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`organization_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "offline_payments_amount_check" CHECK(amount_minor <> 0 AND length(currency) = 3 AND currency = upper(currency)),
	CONSTRAINT "offline_payments_method_check" CHECK(method IN ('cash', 'bank_transfer', 'card_external', 'other', 'blawby_payment')),
	CONSTRAINT "offline_payments_paid_on_check" CHECK(date(paid_on, '+0 days') IS paid_on),
	CONSTRAINT "offline_payments_created_at_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at)
);
--> statement-breakpoint
INSERT INTO `__new_offline_payments`("id", "organization_id", "booking_id", "amount_minor", "currency", "method", "paid_on", "reference", "note", "purpose", "period_start", "idempotency_key", "created_at", "created_by") SELECT "id", "organization_id", "booking_id", "amount_minor", "currency", "method", "paid_on", "reference", "note", "purpose", "period_start", "idempotency_key", "created_at", "created_by" FROM `offline_payments`;--> statement-breakpoint
DROP TABLE `offline_payments`;--> statement-breakpoint
ALTER TABLE `__new_offline_payments` RENAME TO `offline_payments`;--> statement-breakpoint
CREATE INDEX `offline_payments_booking_idx` ON `offline_payments` (`booking_id`,`paid_on`);--> statement-breakpoint
CREATE UNIQUE INDEX `offline_payments_idempotency_unique` ON `offline_payments` (`organization_id`,`idempotency_key`);--> statement-breakpoint
ALTER TABLE `bookings` ADD `deposit_nonrefundable_minor` integer;

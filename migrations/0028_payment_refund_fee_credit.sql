ALTER TABLE `payment_refunds` ADD `voluntary_refund` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `payments` ADD `fee_returns_json` text;
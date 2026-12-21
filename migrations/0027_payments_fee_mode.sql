ALTER TABLE `payment_servicing_tenants` ADD `fee_mode` text DEFAULT 'separate' NOT NULL;--> statement-breakpoint
ALTER TABLE `payments` ADD `capture_balance_json` text;--> statement-breakpoint
ALTER TABLE `stripe_connected_accounts` ADD `fee_mode` text DEFAULT 'separate' NOT NULL;--> statement-breakpoint
ALTER TABLE `stripe_connected_accounts` ADD `fee_terms_version` text;--> statement-breakpoint
ALTER TABLE `stripe_connected_accounts` ADD `fee_terms_accepted_by` text;
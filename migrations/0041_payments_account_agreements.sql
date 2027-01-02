ALTER TABLE `payment_servicing_tenants` ADD `fee_terms_version` text;--> statement-breakpoint
ALTER TABLE `payment_servicing_tenants` ADD `fee_terms_accepted_by` text;--> statement-breakpoint
ALTER TABLE `payment_servicing_tenants` ADD `fee_terms_accepted_at` text;--> statement-breakpoint
ALTER TABLE `stripe_connected_accounts` ADD `fee_terms_accepted_at` text;
ALTER TABLE `payment_refunds` ADD `fee_refund_order` integer;--> statement-breakpoint
ALTER TABLE `payment_refunds` ADD `fee_credit_json` text;--> statement-breakpoint
ALTER TABLE `payments` ADD `application_fee_refund_json` text;
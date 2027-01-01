-- Preserve the only dependent rows before replacing the delivery-method constraint.
CREATE TABLE __gift_migration_order_lines AS
  SELECT id, organization_id, order_id, product_id, product_variant_id, title, variant_title, sku,
    quantity, unit_amount, made_to_order_quantity, stock_taken, sort_order FROM order_lines;
--> statement-breakpoint
DROP TABLE order_lines;
--> statement-breakpoint
CREATE TABLE `__new_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`number` integer NOT NULL,
	`buyer_user_id` text,
	`conversation_id` text,
	`location_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`delivery_method` text NOT NULL,
	`shipping_details` text,
	`shipping_rate_name` text,
	`shipping_amount` integer DEFAULT 0 NOT NULL,
	`currency` text NOT NULL,
	`subtotal_amount` integer NOT NULL,
	`ship_by` text,
	`carrier` text,
	`tracking_number` text,
	`tracking_url` text,
	`ready_at` text,
	`fulfilled_at` text,
	`paid_at` text,
	`cancelled_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`buyer_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`organization_id`,`location_id`) REFERENCES `business_locations`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`conversation_id`) REFERENCES `conversations`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "orders_number_check" CHECK(number >= 1001),
	CONSTRAINT "orders_status_check" CHECK(status IN ('pending', 'paid', 'released', 'cancelled') AND (status IN ('paid', 'cancelled')) = (paid_at IS NOT NULL) AND (status = 'cancelled') = (cancelled_at IS NOT NULL) AND (status IN ('paid', 'cancelled')) = (conversation_id IS NOT NULL)),
	CONSTRAINT "orders_delivery_check" CHECK(delivery_method IN ('shipping', 'pickup', 'email') AND (delivery_method = 'shipping') = (shipping_details IS NOT NULL) AND (delivery_method = 'shipping') = (shipping_rate_name IS NOT NULL)
		AND (shipping_details IS NULL OR (json_valid(shipping_details) AND json_type(shipping_details, '$.name') = 'text' AND json_type(shipping_details, '$.address.country') = 'text' AND json_type(shipping_details, '$.address.line1') = 'text'))),
	CONSTRAINT "orders_money_check" CHECK(subtotal_amount >= 0 AND shipping_amount >= 0 AND length(currency) = 3 AND currency = upper(currency) AND (delivery_method = 'shipping' OR shipping_amount = 0)),
	CONSTRAINT "orders_fulfillment_check" CHECK((fulfilled_at IS NULL OR status = 'paid' OR status = 'cancelled') AND (tracking_number IS NULL OR fulfilled_at IS NOT NULL) AND (tracking_url IS NULL OR tracking_url LIKE 'https://_%')
		AND (ship_by IS NULL OR date(ship_by, '+0 days') IS ship_by)),
	CONSTRAINT "orders_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at
		AND (paid_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', paid_at, '+0 days') IS paid_at) AND (cancelled_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', cancelled_at, '+0 days') IS cancelled_at)
		AND (fulfilled_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', fulfilled_at, '+0 days') IS fulfilled_at))
);
--> statement-breakpoint
INSERT INTO `__new_orders`("id", "organization_id", "number", "buyer_user_id", "conversation_id", "location_id", "status", "delivery_method", "shipping_details", "shipping_rate_name", "shipping_amount", "currency", "subtotal_amount", "ship_by", "carrier", "tracking_number", "tracking_url", "ready_at", "fulfilled_at", "paid_at", "cancelled_at", "created_at", "updated_at") SELECT "id", "organization_id", "number", "buyer_user_id", "conversation_id", "location_id", "status", "delivery_method", "shipping_details", "shipping_rate_name", "shipping_amount", "currency", "subtotal_amount", "ship_by", "carrier", "tracking_number", "tracking_url", "ready_at", "fulfilled_at", "paid_at", "cancelled_at", "created_at", "updated_at" FROM `orders`;--> statement-breakpoint
DROP TABLE `orders`;--> statement-breakpoint
ALTER TABLE `__new_orders` RENAME TO `orders`;--> statement-breakpoint
CREATE UNIQUE INDEX `orders_conversation_unique` ON `orders` (`conversation_id`) WHERE conversation_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX `orders_org_status_idx` ON `orders` (`organization_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `orders_buyer_idx` ON `orders` (`buyer_user_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `orders_org_id_unique` ON `orders` (`organization_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `orders_org_number_unique` ON `orders` (`organization_id`,`number`);
--> statement-breakpoint
CREATE TABLE `order_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`order_id` text NOT NULL,
	`product_id` text NOT NULL,
	`product_variant_id` text NOT NULL,
	`title` text NOT NULL,
	`variant_title` text,
	`sku` text,
	`quantity` integer NOT NULL,
	`unit_amount` integer NOT NULL,
	`made_to_order_quantity` integer DEFAULT 0 NOT NULL,
	`stock_taken` integer DEFAULT 0 NOT NULL,
	`sort_order` integer NOT NULL,
	FOREIGN KEY (`organization_id`,`order_id`) REFERENCES `orders`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "order_lines_quantity_check" CHECK(quantity BETWEEN 1 AND 99 AND unit_amount >= 0 AND made_to_order_quantity BETWEEN 0 AND quantity AND sort_order >= 0)
);
--> statement-breakpoint
CREATE INDEX `order_lines_order_idx` ON `order_lines` (`order_id`,`sort_order`);
--> statement-breakpoint
CREATE INDEX `order_lines_variant_idx` ON `order_lines` (`organization_id`,`product_variant_id`);
--> statement-breakpoint
INSERT INTO order_lines (id, organization_id, order_id, product_id, product_variant_id, title,
  variant_title, sku, quantity, unit_amount, made_to_order_quantity, stock_taken, sort_order)
SELECT id, organization_id, order_id, product_id, product_variant_id, title, variant_title,
  sku, quantity, unit_amount, made_to_order_quantity, stock_taken, sort_order FROM __gift_migration_order_lines;
--> statement-breakpoint
DROP TABLE __gift_migration_order_lines;
--> statement-breakpoint
CREATE TABLE `gift_voucher_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`voucher_id` text,
	`kind` text NOT NULL,
	`currency` text NOT NULL,
	`amount` integer NOT NULL,
	`covered_amount` integer,
	`order_line_id` text,
	`unit` integer,
	`code_hash` text,
	`eligible_product_id` text,
	`payment_id` text,
	`booking_id` text,
	`order_id` text,
	`tax_json` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`voucher_id`) REFERENCES `gift_voucher_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_line_id`) REFERENCES `order_lines`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "gift_voucher_entry_check" CHECK((
		(kind = 'issued' AND voucher_id IS NULL AND order_line_id IS NOT NULL AND unit IS NOT NULL AND unit BETWEEN 1 AND 99 AND code_hash IS NOT NULL
			AND payment_id IS NOT NULL AND amount > 0 AND booking_id IS NULL AND order_id IS NULL AND covered_amount IS NULL)
		OR (kind IN ('redeemed', 'returned') AND voucher_id IS NOT NULL AND order_line_id IS NULL AND unit IS NULL
			AND code_hash IS NULL AND eligible_product_id IS NULL AND covered_amount IS NOT NULL AND covered_amount > 0
			AND ((kind = 'redeemed' AND amount < 0 AND (payment_id IS NOT NULL OR booking_id IS NOT NULL))
				OR (kind = 'returned' AND amount > 0 AND (booking_id IS NOT NULL OR order_id IS NOT NULL)))))
		AND (tax_json IS NULL OR (kind <> 'issued' AND json_valid(tax_json) AND json_type(tax_json, '$.tax') = 'integer' AND json_type(tax_json, '$.tax_included') = 'integer')))
);
--> statement-breakpoint
CREATE INDEX `gift_voucher_entries_voucher_idx` ON `gift_voucher_entries` (`voucher_id`);--> statement-breakpoint
CREATE INDEX `gift_voucher_entries_org_idx` ON `gift_voucher_entries` (`organization_id`,`kind`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `gift_voucher_units_unique` ON `gift_voucher_entries` (`order_line_id`,`unit`);--> statement-breakpoint
CREATE UNIQUE INDEX `gift_voucher_codes_unique` ON `gift_voucher_entries` (`code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `gift_voucher_booking_entry_unique` ON `gift_voucher_entries` (`booking_id`,`kind`);--> statement-breakpoint
CREATE UNIQUE INDEX `gift_voucher_order_entry_unique` ON `gift_voucher_entries` (`order_id`,`kind`);--> statement-breakpoint
CREATE UNIQUE INDEX `gift_voucher_payment_entry_unique` ON `gift_voucher_entries` (`payment_id`,`kind`,`voucher_id`);--> statement-breakpoint

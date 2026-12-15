ALTER TABLE `bookings` ADD COLUMN `channex_review_id` text;--> statement-breakpoint
ALTER TABLE `bookings` ADD COLUMN `guest_review` text;--> statement-breakpoint
ALTER TABLE `bookings` ADD COLUMN `guest_review_submitted_at` text;--> statement-breakpoint
ALTER TABLE `bookings` ADD COLUMN `guest_review_expires_at` text;--> statement-breakpoint
ALTER TABLE `bookings` ADD COLUMN `guest_review_claimed_at` text;

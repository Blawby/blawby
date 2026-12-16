PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_message_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`schedule_json` text,
	`schedule_enabled_at` text,
	`version` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "message_templates_text_check" CHECK(length(trim(title)) BETWEEN 1 AND 100 AND length(trim(body)) BETWEEN 1 AND 5000),
	CONSTRAINT "message_templates_version_check" CHECK(version >= 1),
	CONSTRAINT "message_templates_schedule_check" CHECK((schedule_json IS NULL AND schedule_enabled_at IS NULL) OR (schedule_json IS NOT NULL AND schedule_enabled_at IS NOT NULL AND json_valid(schedule_json) AND json_type(schedule_json) IS 'object' AND json_type(schedule_json, '$.product_ids') IS 'array' AND json_array_length(schedule_json, '$.product_ids') BETWEEN 1 AND 100 AND ((json_extract(schedule_json, '$.trigger') = 'booking_received' AND json_type(schedule_json, '$.delay_minutes') IN ('integer', 'real') AND json_extract(schedule_json, '$.delay_minutes') IN (0, 1, 5) AND json_type(schedule_json, '$.send_if_booked_late') IS NULL) OR (json_extract(schedule_json, '$.trigger') IN ('check_in', 'check_out') AND (json_type(schedule_json, '$.send_if_booked_late') IS NULL OR (json_extract(schedule_json, '$.trigger') IN ('check_in', 'check_out') AND json_type(schedule_json, '$.send_if_booked_late') IS 'true')) AND ((json_type(schedule_json, '$.offset_hours') IS NULL AND json_type(schedule_json, '$.offset_days') IS 'integer' AND json_extract(schedule_json, '$.offset_days') BETWEEN -365 AND 365 AND (json_type(schedule_json, '$.local_time') IS NULL OR (json_extract(schedule_json, '$.local_time') GLOB '[0-2][0-9]:[0-5][0-9]' AND json_extract(schedule_json, '$.local_time') < '24:00'))) OR (json_type(schedule_json, '$.offset_days') IS NULL AND json_type(schedule_json, '$.local_time') IS NULL AND json_type(schedule_json, '$.offset_hours') IS 'integer' AND json_extract(schedule_json, '$.offset_hours') BETWEEN -72 AND 72))))) IS TRUE),
	CONSTRAINT "message_templates_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at AND (schedule_enabled_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', schedule_enabled_at, '+0 days') IS schedule_enabled_at))
);
--> statement-breakpoint
INSERT INTO `__new_message_templates`("id", "organization_id", "title", "body", "schedule_json", "schedule_enabled_at", "version", "created_at", "updated_at") SELECT "id", "organization_id", "title", "body", "schedule_json", "schedule_enabled_at", "version", "created_at", "updated_at" FROM `message_templates`;--> statement-breakpoint
DROP TABLE `message_templates`;--> statement-breakpoint
ALTER TABLE `__new_message_templates` RENAME TO `message_templates`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `message_templates_org_updated_idx` ON `message_templates` (`organization_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `message_templates_org_id_unique` ON `message_templates` (`organization_id`,`id`);
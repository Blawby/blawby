-- Keep the existing outbox rows while the referenced template table is rebuilt.
CREATE TABLE `__scheduled_guest_messages_saved` AS SELECT * FROM `scheduled_guest_messages`;--> statement-breakpoint
DROP TABLE `scheduled_guest_messages`;--> statement-breakpoint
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
	CONSTRAINT "message_templates_schedule_check" CHECK(
		(schedule_json IS NULL AND schedule_enabled_at IS NULL) OR (
			schedule_json IS NOT NULL AND schedule_enabled_at IS NOT NULL AND json_valid(schedule_json)
			AND json_type(schedule_json) IS 'object' AND (
				(json_type(schedule_json, '$.product_ids') IS 'array' AND json_array_length(schedule_json, '$.product_ids') BETWEEN 1 AND 100 AND (
					(json_extract(schedule_json, '$.trigger') = 'booking_received'
						AND json_type(schedule_json, '$.delay_minutes') IN ('integer', 'real')
						AND json_extract(schedule_json, '$.delay_minutes') IN (0, 1, 5)
						AND json_type(schedule_json, '$.send_if_booked_late') IS NULL)
					OR (json_extract(schedule_json, '$.trigger') IN ('check_in', 'check_out')
						AND (json_type(schedule_json, '$.send_if_booked_late') IS NULL OR (
							json_extract(schedule_json, '$.trigger') = 'check_in' AND json_type(schedule_json, '$.send_if_booked_late') IS 'true'))
						AND (
							(json_type(schedule_json, '$.offset_hours') IS NULL AND json_type(schedule_json, '$.offset_days') IS 'integer'
								AND json_extract(schedule_json, '$.offset_days') BETWEEN -365 AND 365 AND (
									json_type(schedule_json, '$.local_time') IS NULL OR (
										json_extract(schedule_json, '$.local_time') GLOB '[0-2][0-9]:[0-5][0-9]' AND json_extract(schedule_json, '$.local_time') < '24:00')))
							OR (json_type(schedule_json, '$.offset_days') IS NULL AND json_type(schedule_json, '$.local_time') IS NULL
								AND json_type(schedule_json, '$.offset_hours') IS 'integer' AND json_extract(schedule_json, '$.offset_hours') BETWEEN -72 AND 72)
						))
				)) OR (json_type(schedule_json, '$.product_ids') IS NULL
					AND json_extract(schedule_json, '$.provider') IN ('instagram', 'facebook')
					AND json_type(schedule_json, '$.target_id') IS 'text' AND length(trim(json_extract(schedule_json, '$.target_id'))) > 0
					AND (
						(json_extract(schedule_json, '$.trigger') = 'first_message' AND json_type(schedule_json, '$.keywords') IS NULL
							AND json_type(schedule_json, '$.public_reply') IS NULL)
						OR (json_extract(schedule_json, '$.trigger') = 'comment' AND json_type(schedule_json, '$.keywords') IS 'array'
							AND json_array_length(schedule_json, '$.keywords') BETWEEN 1 AND 50
							AND (json_type(schedule_json, '$.public_reply') IS NULL OR json_type(schedule_json, '$.public_reply') IS 'text'))
					)
				)
			)
		) IS TRUE),
	CONSTRAINT "message_templates_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at AND (schedule_enabled_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', schedule_enabled_at, '+0 days') IS schedule_enabled_at))
);
--> statement-breakpoint
INSERT INTO `__new_message_templates`("id", "organization_id", "title", "body", "schedule_json", "schedule_enabled_at", "version", "created_at", "updated_at") SELECT "id", "organization_id", "title", "body", "schedule_json", "schedule_enabled_at", "version", "created_at", "updated_at" FROM `message_templates`;--> statement-breakpoint
DROP TABLE `message_templates`;--> statement-breakpoint
ALTER TABLE `__new_message_templates` RENAME TO `message_templates`;--> statement-breakpoint
CREATE INDEX `message_templates_org_updated_idx` ON `message_templates` (`organization_id`,`updated_at`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `message_templates_org_id_unique` ON `message_templates` (`organization_id`,`id`);--> statement-breakpoint
CREATE TABLE `scheduled_guest_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`product_id` text,
	`booking_id` text,
	`conversation_id` text,
	`task_id` text,
	`author_user_id` text,
	`template_id` text,
	`template_title` text,
	`template_version` integer,
	`body` text NOT NULL,
	`due_at` text,
	`timezone` text,
	`status` text NOT NULL,
	`reason` text,
	`error_code` text,
	`error_field` text,
	`message_id` text,
	`started_at` text,
	`sent_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`conversation_id`) REFERENCES `conversations`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`organization_id`,`template_id`) REFERENCES `message_templates`(`organization_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`organization_id`,`booking_id`) REFERENCES `bookings`(`organization_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "scheduled_guest_messages_kind_check" CHECK((task_id IS NULL AND author_user_id IS NULL AND conversation_id IS NULL AND product_id IS NOT NULL AND booking_id IS NOT NULL AND template_title IS NOT NULL AND template_version IS NOT NULL AND timezone IS NOT NULL) OR (task_id IS NULL AND author_user_id IS NULL AND conversation_id IS NOT NULL AND product_id IS NOT NULL AND booking_id IS NULL AND template_id IS NOT NULL AND template_title IS NOT NULL AND template_version IS NOT NULL AND timezone IS NOT NULL) OR (task_id IS NULL AND author_user_id IS NOT NULL AND conversation_id IS NOT NULL AND due_at IS NOT NULL AND status <> 'skipped' AND product_id IS NULL AND booking_id IS NULL AND template_id IS NULL AND template_title IS NULL AND template_version IS NULL AND timezone IS NULL) OR (task_id IS NOT NULL AND author_user_id IS NULL AND due_at IS NOT NULL AND status <> 'skipped' AND product_id IS NULL AND booking_id IS NULL AND template_id IS NULL AND template_title IS NULL AND template_version IS NULL AND timezone IS NOT NULL)),
	CONSTRAINT "scheduled_guest_messages_status_check" CHECK(status IN ('pending', 'sending', 'sent', 'failed', 'needs_review', 'cancelled', 'skipped')),
	CONSTRAINT "scheduled_guest_messages_due_check" CHECK(due_at IS NOT NULL OR status IN ('failed', 'skipped')),
	CONSTRAINT "scheduled_guest_messages_error_check" CHECK((status NOT IN ('failed', 'needs_review') OR (length(trim(reason)) > 0 AND length(trim(error_code)) > 0 AND length(trim(error_field)) > 0)) IS TRUE),
	CONSTRAINT "scheduled_guest_messages_sent_check" CHECK(status <> 'sent' OR (sent_at IS NOT NULL AND (message_id IS NOT NULL OR (task_id IS NOT NULL AND conversation_id IS NULL)))),
	CONSTRAINT "scheduled_guest_messages_sending_check" CHECK(status <> 'sending' OR started_at IS NOT NULL),
	CONSTRAINT "scheduled_guest_messages_text_check" CHECK(length(trim(body)) BETWEEN 1 AND 5000 AND (template_title IS NULL OR length(trim(template_title)) BETWEEN 1 AND 100) AND (template_version IS NULL OR template_version >= 1)),
	CONSTRAINT "scheduled_guest_messages_instants_check" CHECK(strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 days') IS created_at AND strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0 days') IS updated_at AND (due_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', due_at, '+0 days') IS due_at) AND (started_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', started_at, '+0 days') IS started_at) AND (sent_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', sent_at, '+0 days') IS sent_at))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scheduled_guest_messages_template_booking_unique` ON `scheduled_guest_messages` (`template_id`,`booking_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `scheduled_guest_messages_template_session_unique` ON `scheduled_guest_messages` (`template_id`,`conversation_id`) WHERE booking_id IS NULL AND template_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `scheduled_guest_messages_check_in_unique` ON `scheduled_guest_messages` (`booking_id`) WHERE template_id IS NULL AND template_title = 'Check-in instructions';--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_booking_idx` ON `scheduled_guest_messages` (`booking_id`);--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_conversation_idx` ON `scheduled_guest_messages` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_author_idx` ON `scheduled_guest_messages` (`author_user_id`);--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_due_idx` ON `scheduled_guest_messages` (`status`,`due_at`);--> statement-breakpoint
CREATE INDEX `scheduled_guest_messages_org_created_idx` ON `scheduled_guest_messages` (`organization_id`,`created_at`,`id`);--> statement-breakpoint
INSERT INTO `scheduled_guest_messages` SELECT * FROM `__scheduled_guest_messages_saved`;--> statement-breakpoint
DROP TABLE `__scheduled_guest_messages_saved`;

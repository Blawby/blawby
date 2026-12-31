ALTER TABLE `guest_thread_deliveries` ADD `dismissed_at` text;--> statement-breakpoint
ALTER TABLE `scheduled_guest_messages` ADD `dismissed_at` text;--> statement-breakpoint
-- Failures recorded before this migration were raised as tasks then; they light no mark now.
UPDATE guest_thread_deliveries
SET dismissed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE purpose IN ('member_reply', 'scheduled_message')
  AND (status = 'failed' OR (status = 'pending' AND error IS NOT NULL));--> statement-breakpoint
UPDATE scheduled_guest_messages
SET dismissed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE status = 'failed' OR (status = 'sending' AND reason IS NOT NULL);--> statement-breakpoint
-- A failed send is no longer a task.
UPDATE tasks
SET status = 'cancelled',
    closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    closed_by_user_id = NULL,
    version = version + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE kind = 'message_delivery' AND subject_type = 'scheduled_guest_message' AND status = 'open';

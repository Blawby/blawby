-- A job's due reminder that the outbox stopped stored no cancellation code. A task still open means its time had passed; otherwise the job changed.
UPDATE scheduled_guest_messages
SET error_code = CASE WHEN EXISTS (
  SELECT 1 FROM tasks
  WHERE tasks.organization_id = scheduled_guest_messages.organization_id AND tasks.id = scheduled_guest_messages.task_id AND tasks.status = 'open'
) THEN 'job_reminder_passed' ELSE 'job_changed' END
WHERE status = 'cancelled' AND error_code IS NULL AND reason IS NULL AND task_id IS NOT NULL;

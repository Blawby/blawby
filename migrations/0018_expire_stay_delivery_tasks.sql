UPDATE tasks
SET status = 'cancelled',
    closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    closed_by_user_id = NULL,
    version = version + 1,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE kind = 'message_delivery'
  AND status = 'open'
  AND EXISTS (
    SELECT 1
    FROM scheduled_guest_messages m
    JOIN bookings b ON b.id = m.booking_id AND b.organization_id = m.organization_id
    WHERE m.id = tasks.subject_id AND m.organization_id = tasks.organization_id
      AND b.product_session_id IS NULL
      AND (
        b.status = 'cancelled' OR b.actual_check_out_date IS NOT NULL
        OR (length(b.ends_at) > 10 AND julianday(b.ends_at) <= julianday('now'))
        -- A date without a checkout time has elapsed in every home once UTC−12 passes it.
        OR (length(b.ends_at) = 10 AND b.ends_at < date('now', '-12 hours'))
      )
  );

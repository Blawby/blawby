UPDATE scheduled_guest_messages
SET error_code = CASE reason
  WHEN 'Cancelled by a workspace manager.' THEN 'cancelled_by_manager'
  WHEN 'Cancelled by its author.' THEN 'cancelled_by_author'
  WHEN 'The automatic message was deleted.' THEN 'template_deleted'
  WHEN 'The stay was cancelled.' THEN 'stay_cancelled'
  WHEN 'The booking was cancelled.' THEN 'booking_cancelled'
  WHEN 'The automatic message no longer includes this booking channel.' THEN 'channel_removed'
  WHEN 'The automatic message no longer includes this offering.' THEN 'offering_removed'
  WHEN 'Nobody is booked into this date any more.' THEN 'empty_session'
  WHEN 'Everyone booked into this date reads it together in its conversation.' THEN 'shared_conversation'
  WHEN 'The automatic message is now sent in each booking’s own conversation.' THEN 'individual_conversations'
  WHEN 'The stay is not confirmed.' THEN 'stay_unconfirmed'
  WHEN 'The home has no check-in instructions.' THEN 'missing_check_in_instructions'
  WHEN 'The stay has no guest conversation to send through.' THEN 'missing_guest_conversation'
  WHEN 'The job changed' THEN 'job_changed'
END, reason = NULL
WHERE status = 'cancelled' AND error_code IS NULL AND reason IN (
  'Cancelled by a workspace manager.',
  'Cancelled by its author.',
  'The automatic message was deleted.',
  'The stay was cancelled.',
  'The booking was cancelled.',
  'The automatic message no longer includes this booking channel.',
  'The automatic message no longer includes this offering.',
  'Nobody is booked into this date any more.',
  'Everyone booked into this date reads it together in its conversation.',
  'The automatic message is now sent in each booking’s own conversation.',
  'The stay is not confirmed.',
  'The home has no check-in instructions.',
  'The stay has no guest conversation to send through.',
  'The job changed'
);

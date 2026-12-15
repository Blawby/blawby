-- Existing homes keep the direct booking method their workspace used.
UPDATE product_booking_configs AS config
SET confirmation_mode = COALESCE(
  (SELECT json_extract(settings_json, '$.lodging_booking.confirmation_mode')
   FROM organization WHERE id = config.organization_id),
  'instant'
)
WHERE config.unit = 'nights';

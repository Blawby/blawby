// Installed by the D1 migration and the integration harness's fresh schema.
export function reservationWebhookTriggers(): string[] {
  const recipients = '(SELECT json_group_array(id) FROM webhook_endpoints WHERE organization_id = NEW.organization_id)'
  const fields = [
    'organization_id', 'product_id', 'location_id', 'status', 'starts_at', 'ends_at',
    'timezone', 'party_size', 'actual_check_out_date', 'version', 'updated_at',
  ]
  const payload = fields.map(field => `'${field}', NEW.${field}`).join(', ')
  const subscribed = 'EXISTS (SELECT 1 FROM webhook_endpoints WHERE organization_id = NEW.organization_id)'
  const changed = fields.filter(field => !['organization_id', 'version', 'updated_at'].includes(field))
    .map(field => `NEW.${field} IS NOT OLD.${field}`).join(' OR ')
  const create = (operation: 'INSERT' | 'UPDATE', condition: string, type: string) => `
    CREATE TRIGGER reservation_webhook_${operation.toLowerCase()} AFTER ${operation} ON bookings
    WHEN ${subscribed}${condition}
    BEGIN
      INSERT INTO activity_entries (id, organization_id, event_name, actor_kind, payload_json, occurred_at, dedupe_key)
      VALUES (lower(hex(randomblob(16))), NEW.organization_id, ${type}, 'system',
        json_object('endpoint_ids', json(${recipients}),
          'data', json_object('booking_id', NEW.id, ${payload})),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        'reservation:' || lower(hex(randomblob(16))));
    END;`.trim()

  return [
    create('INSERT', '', "'reservation.created'"),
    create('UPDATE', ` AND (${changed})`,
      "CASE WHEN NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN 'reservation.cancelled' ELSE 'reservation.updated' END"),
  ]
}

WITH viewer AS MATERIALIZED (SELECT o.id AS organization_id, o.name, o.slug, m.id AS member_id, m.userId AS user_id, m.role,
        EXISTS (SELECT 1 FROM json_each('["owner","admin","property_manager","restaurant_manager"]') allowed
    WHERE instr(',' || replace(m.role, ' ', '') || ',', ',' || allowed.value || ',') > 0) AS organization_wide, o.theme_id, o.vertical, o.subdomain,
  (SELECT domain FROM organization_domains WHERE organization_id = o.id AND role = 'canonical' AND status = 'active' AND type = 'custom') AS custom_domain,
  (SELECT 'https://' || domain FROM organization_domains WHERE organization_id = o.id AND role = 'canonical' AND status = 'active') AS public_url,
  o.status, o.onboarding_status, o.default_currency, o.timezone
      FROM organization o JOIN member m ON m.organizationId = o.id AND m.userId = (SELECT id FROM user WHERE email=?) WHERE o.slug = ?), merged_set AS MATERIALIZED (SELECT json_group_array(id) AS ids FROM (SELECT json_object('booking_id', booking_id, 'organization_id', organization_id, 'unit', unit, 'manages', manages, 'can_read_payments', can_read_payments, 'conversation_id', conversation_id, 'conversation_location_id', conversation_location_id, 'status', status, 'respond_by', respond_by, 'product_id', product_id, 'location_id', location_id, 'product_kind', product_kind, 'assigned', assigned, 'granted', granted, 'operates', operates) AS id FROM (SELECT b.id AS booking_id, b.organization_id, b.unit,
        (SELECT organization_wide FROM viewer) AS manages,
        EXISTS (SELECT 1 FROM json_each('["owner","admin"]') allowed
    WHERE instr(',' || replace((SELECT role FROM viewer), ' ', '') || ',', ',' || allowed.value || ',') > 0) AS can_read_payments, c.id AS conversation_id, c.location_id AS conversation_location_id, b.status, b.respond_by, b.product_id, b.location_id, b.product_kind,
        (EXISTS (SELECT 1 FROM json_each('["member","attorney"]') allowed
    WHERE instr(',' || replace((SELECT role FROM viewer), ' ', '') || ',', ',' || allowed.value || ',') > 0) AND EXISTS (SELECT 1 FROM member assigned
    WHERE assigned.id = b.assigned_member_id AND assigned.organizationId = b.organization_id AND assigned.userId = (SELECT user_id FROM viewer))) AS assigned,
        (EXISTS (SELECT 1 FROM json_each('["member","host","attorney","paralegal"]') allowed
    WHERE instr(',' || replace((SELECT role FROM viewer), ' ', '') || ',', ',' || allowed.value || ',') > 0) AND EXISTS (SELECT 1 FROM listing_message_members access
    WHERE access.organization_id = b.organization_id AND access.listing_id = b.product_id
      AND access.member_id = (SELECT member_id FROM viewer) AND access.access IN ('calendar_and_messaging', 'operations'))) AS granted,
        (EXISTS (SELECT 1 FROM json_each('["member","host","attorney"]') allowed
    WHERE instr(',' || replace((SELECT role FROM viewer), ' ', '') || ',', ',' || allowed.value || ',') > 0) AND EXISTS (SELECT 1 FROM listing_message_members access
    WHERE access.organization_id = b.organization_id AND access.listing_id = b.product_id
      AND access.member_id = (SELECT member_id FROM viewer) AND access.access IN ('operations'))) AS operates
      FROM (
    SELECT b.id, (SELECT conv.id FROM conversations conv WHERE conv.booking_id = b.id AND conv.kind = 'booking') AS conversation_id,
           (SELECT sconv.id FROM conversations sconv WHERE sconv.organization_id = b.organization_id AND sconv.kind = 'session' AND sconv.product_session_id = b.product_session_id) AS session_conversation_id,
           b.organization_id, b.status, b.channel, b.actual_check_out_date, b.party_size, b.party_size_is_minimum, b.starts_at, b.ends_at, b.timezone,
           b.location_id, b.product_id, CASE WHEN b.product_session_id IS NULL THEN 'nights' ELSE 'slot' END AS unit,
           p.kind AS product_kind, b.product_id AS offering_id, p.name AS product_name, sc.internal_name AS product_internal_name, c.assigned_member_id, b.user_id,
           b.created_at, b.received_at, b.updated_at, b.version, json_extract(b.policy_json, '$.stay_request.respond_by') AS respond_by,
           json_extract(b.policy_json, '$.advance_notice_minutes') AS advance_notice_minutes,
           json_array(b.version, b.status, b.product_id, b.product_session_id, b.starts_at, b.ends_at, b.timezone, b.channel, b.actual_check_out_date, b.updated_at) AS fingerprint
      FROM bookings b
      JOIN products p ON p.id = b.product_id AND p.organization_id = b.organization_id
      LEFT JOIN product_booking_configs c ON c.product_id = b.product_id AND c.organization_id = b.organization_id
      LEFT JOIN product_stay_configs sc ON sc.product_id = b.product_id AND sc.organization_id = b.organization_id
  ) b
      JOIN conversations c ON c.booking_id=b.id AND c.organization_id=b.organization_id AND c.kind='booking'
      WHERE b.organization_id = (SELECT organization_id FROM viewer) AND b.id = ?))), access_row AS MATERIALIZED (SELECT json_extract(json_extract(ids, '$[0]'), '$.booking_id') AS booking_id, json_extract(json_extract(ids, '$[0]'), '$.organization_id') AS organization_id, json_extract(json_extract(ids, '$[0]'), '$.unit') AS unit, json_extract(json_extract(ids, '$[0]'), '$.manages') AS manages, json_extract(json_extract(ids, '$[0]'), '$.can_read_payments') AS can_read_payments, json_extract(json_extract(ids, '$[0]'), '$.conversation_id') AS conversation_id, json_extract(json_extract(ids, '$[0]'), '$.conversation_location_id') AS conversation_location_id, json_extract(json_extract(ids, '$[0]'), '$.status') AS status, json_extract(json_extract(ids, '$[0]'), '$.respond_by') AS respond_by, json_extract(json_extract(ids, '$[0]'), '$.product_id') AS product_id, json_extract(json_extract(ids, '$[0]'), '$.location_id') AS location_id, json_extract(json_extract(ids, '$[0]'), '$.product_kind') AS product_kind, json_extract(json_extract(ids, '$[0]'), '$.assigned') AS assigned, json_extract(json_extract(ids, '$[0]'), '$.granted') AS granted, json_extract(json_extract(ids, '$[0]'), '$.operates') AS operates FROM merged_set) SELECT (SELECT json_group_array(json_object('booking_id', "booking_id", 'organization_id', "organization_id", 'unit', "unit", 'manages', "manages", 'can_read_payments', "can_read_payments", 'conversation_id', "conversation_id", 'conversation_location_id', "conversation_location_id", 'status', "status", 'respond_by', "respond_by", 'product_id', "product_id", 'location_id', "location_id", 'product_kind', "product_kind", 'assigned', "assigned", 'granted', "granted", 'operates', "operates")) FROM (SELECT booking_id, organization_id, unit, manages, can_read_payments, conversation_id, conversation_location_id, status, respond_by, product_id, location_id, product_kind, assigned, granted, operates FROM (SELECT access_row.booking_id AS booking_id, access_row.organization_id AS organization_id, access_row.unit AS unit, access_row.manages AS manages, access_row.can_read_payments AS can_read_payments, access_row.conversation_id AS conversation_id, access_row.conversation_location_id AS conversation_location_id, access_row.status AS status, access_row.respond_by AS respond_by, access_row.product_id AS product_id, access_row.location_id AS location_id, access_row.product_kind AS product_kind, access_row.assigned AS assigned, access_row.granted AS granted, access_row.operates AS operates WHERE access_row.booking_id IS NOT NULL) target)) AS part_0, (SELECT json_group_array(json_object('booking_id', "booking_id", 'version', "version", 'organization_id', "organization_id", 'organization_name', "organization_name", 'vertical', "vertical", 'assigned_member_id', "assigned_member_id", 'policy_json', "policy_json", 'product_kind', "product_kind", 'location_id', "location_id", 'location_slug', "location_slug", 'location_title', "location_title", 'location_address', "location_address", 'location_latitude', "location_latitude", 'location_longitude', "location_longitude", 'location_maps_url', "location_maps_url", 'contact_phone', "contact_phone", 'assigned_member_name', "assigned_member_name", 'host_json', "host_json", 'guest_name', "guest_name", 'guest_email', "guest_email", 'guest_phone', "guest_phone", 'guest_image_url', "guest_image_url", 'party_size', "party_size", 'starts_at', "starts_at", 'ends_at', "ends_at", 'timezone', "timezone", 'status', "status", 'notes', "notes", 'product_id', "product_id", 'name', "name", 'product_session_id', "product_session_id", 'conversation_id', "conversation_id", 'answers_json', "answers_json", 'cancellation_used_at', "cancellation_used_at", 'created_at', "created_at", 'updated_at', "updated_at", 'no_show_at', "no_show_at", 'private_notes', "private_notes", 'total_minor', "total_minor", 'total_currency', "total_currency", 'owner', "owner", 'channel', "channel", 'offline_payments_json', "offline_payments_json", 'installments_json', "installments_json", 'online_payments_json', "online_payments_json")) FROM (WITH selected_booking AS (SELECT * FROM (SELECT access_row.booking_id AS booking_id, access_row.organization_id AS organization_id, access_row.unit AS unit, access_row.manages AS manages, access_row.can_read_payments AS can_read_payments, access_row.conversation_id AS conversation_id, access_row.conversation_location_id AS conversation_location_id, access_row.status AS status, access_row.respond_by AS respond_by, access_row.product_id AS product_id, access_row.location_id AS location_id, access_row.product_kind AS product_kind, access_row.assigned AS assigned, access_row.granted AS granted, access_row.operates AS operates WHERE access_row.booking_id IS NOT NULL) target WHERE (manages = 1 OR assigned = 1 OR granted = 1) AND unit = 'slot') SELECT record.id AS booking_id, record.version, r.organization_id, s.name AS organization_name, s.vertical,
    record.assigned_member_id, record.policy_json, record.product_kind, record.location_id,
    l.slug AS location_slug, l.title AS location_title, l.address AS location_address,
    l.latitude AS location_latitude, l.longitude AS location_longitude, l.maps_url AS location_maps_url,
    CASE WHEN record.location_id IS NULL THEN s.contact_phone WHEN l.status = 'active' THEN l.phone END AS contact_phone,
    COALESCE(NULLIF(ms.public_name,''), u.name, u.email) AS assigned_member_name,
    CASE WHEN ms.public_approved=1 AND length(trim(ms.public_name))>0 THEN json_object('name', ms.public_name, 'photo_url', ms.public_photo_url, 'bio', ms.public_bio)
  WHEN length(trim(u.name))>0 THEN json_object('name', u.name, 'photo_url', NULL, 'bio', NULL) END AS host_json,
    json_extract(r.payload_json, '$.guest.name') AS guest_name, json_extract(r.payload_json, '$.guest.email') AS guest_email, json_extract(r.payload_json, '$.guest.phone') AS guest_phone,
    (SELECT u.image FROM user u WHERE u.id = r.user_id) AS guest_image_url, record.party_size, record.starts_at, record.ends_at, record.timezone, record.status,
    (SELECT m.body FROM messages m WHERE m.conversation_id = r.id AND m.event_name = 'thread.guest_note' ORDER BY m.sequence LIMIT 1) AS notes,
    record.product_id, record.name, record.product_session_id,
    r.id AS conversation_id, record.answers AS answers_json, json_extract(r.payload_json, '$.cancellation.used_at') AS cancellation_used_at, record.created_at, record.updated_at, (SELECT m.occurred_at FROM messages m
    WHERE m.organization_id = r.organization_id AND m.conversation_id = r.id
      AND m.event_name IN ('booking.no_show', 'stay.no_show', 'reservation.no_show')
    ORDER BY m.sequence LIMIT 1) AS no_show_at, record.private_notes,
    record.total_minor, record.currency AS total_currency, record.owner, record.channel, 
    CASE WHEN record.total_minor IS NOT NULL THEN (SELECT json_group_array(json_object('id', id, 'booking_id', booking_id, 'amount_minor', amount_minor, 'currency', currency,
      'method', method, 'paid_on', paid_on, 'reference', reference, 'note', note, 'period_start', period_start, 'created_at', created_at, 'created_by', created_by))
      FROM (SELECT * FROM offline_payments WHERE organization_id = record.organization_id AND booking_id = record.id AND purpose = 'payment' ORDER BY paid_on, created_at)
    ) END AS offline_payments_json,
    CASE WHEN record.total_minor IS NOT NULL THEN (SELECT json_extract(price_snapshot_json, '$.installments') FROM payments WHERE organization_id = record.organization_id AND subject_type = 'booking' AND subject_id = record.id ORDER BY created_at, id LIMIT 1) END AS installments_json,
    CASE WHEN record.total_minor IS NOT NULL THEN (SELECT json_group_array(json_object('payment_id', id, 'period_start', json_extract(price_snapshot_json, '$.installment.period_start'), 'currency', currency, 'amount_minor', amount, 'captured_minor', captured_amount,
      'refunded_minor', refunded_amount, 'receipt_url', receipt_url, 'created_at', created_at))
      FROM (SELECT * FROM payments WHERE organization_id = record.organization_id AND subject_type = 'booking' AND subject_id = record.id ORDER BY created_at, id)
    ) END AS online_payments_json
    FROM conversations r
    JOIN organization s ON s.id = r.organization_id
    JOIN (
      SELECT b.id, b.version, b.organization_id, b.status, b.party_size, b.starts_at, b.ends_at, b.timezone, b.location_id, b.product_id, p.name, b.product_session_id, cfg.assigned_member_id, b.created_at, b.updated_at, b.policy_json, p.kind AS product_kind, b.answers, b.private_notes, b.total_minor, b.currency, b.owner, b.channel
        FROM bookings b JOIN products p ON p.id = b.product_id
        LEFT JOIN product_booking_configs cfg ON cfg.product_id = b.product_id AND cfg.organization_id = b.organization_id
    ) record ON record.id = r.booking_id AND record.organization_id = r.organization_id
    LEFT JOIN business_locations l ON l.id = record.location_id AND l.organization_id = record.organization_id
    LEFT JOIN member_scheduling ms ON ms.organization_id = record.organization_id AND ms.member_id = record.assigned_member_id
    LEFT JOIN member host_member ON host_member.organizationId = record.organization_id AND host_member.id = record.assigned_member_id
    LEFT JOIN user u ON u.id = host_member.userId
    WHERE record.id = (SELECT booking_id FROM selected_booking) AND record.product_session_id IS NOT NULL AND r.kind = ? AND r.organization_id = (SELECT organization_id FROM selected_booking))) AS part_1, (SELECT json_group_array(json_object('id', "id", 'title', "title")) FROM (WITH selected_booking AS (SELECT * FROM (SELECT access_row.booking_id AS booking_id, access_row.organization_id AS organization_id, access_row.unit AS unit, access_row.manages AS manages, access_row.can_read_payments AS can_read_payments, access_row.conversation_id AS conversation_id, access_row.conversation_location_id AS conversation_location_id, access_row.status AS status, access_row.respond_by AS respond_by, access_row.product_id AS product_id, access_row.location_id AS location_id, access_row.product_kind AS product_kind, access_row.assigned AS assigned, access_row.granted AS granted, access_row.operates AS operates WHERE access_row.booking_id IS NOT NULL) target WHERE (manages = 1 OR assigned = 1 OR granted = 1) AND unit = 'slot') SELECT DISTINCT l.id, l.title
    FROM business_locations l JOIN selected_booking selection ON l.organization_id = selection.organization_id
    WHERE l.id = selection.location_id
       OR (selection.product_kind = 'table' AND l.status='active' AND EXISTS (
         SELECT 1 FROM product_locations pl
         JOIN products p ON p.id = pl.product_id AND p.organization_id = pl.organization_id AND p.kind = 'table'
         JOIN product_booking_configs c ON c.organization_id = p.organization_id AND c.product_id = p.id
         WHERE pl.organization_id = l.organization_id AND pl.location_id = l.id
           AND pl.active=1 AND pl.published=1 AND p.active=1 AND c.duration_minutes>0
           AND EXISTS (SELECT 1 FROM product_publications pub
             WHERE pub.organization_id=p.organization_id AND pub.product_id=p.id AND pub.published=1)
       )) ORDER BY l.title)) AS part_2, (SELECT json_group_array(json_object('placement_id', "placement_id", 'owner_type', "owner_type", 'owner_id', "owner_id", 'slot', "slot", 'sort_order', "sort_order", 'presentation_json', "presentation_json", 'id', "id", 'organization_id', "organization_id", 'kind', "kind", 'provider', "provider", 'source', "source", 'cloudflare_image_id', "cloudflare_image_id", 'r2_key', "r2_key", 'public_url', "public_url", 'thumbnail_url', "thumbnail_url", 'mime_type', "mime_type", 'file_name', "file_name", 'file_size', "file_size", 'width', "width", 'height', "height", 'duration', "duration", 'alt_text', "alt_text", 'generation_key', "generation_key", 'category', "category", 'status', "status", 'created_by_user_id', "created_by_user_id", 'created_at', "created_at", 'updated_at', "updated_at")) FROM (WITH selected_booking AS (SELECT * FROM (SELECT access_row.booking_id AS booking_id, access_row.organization_id AS organization_id, access_row.unit AS unit, access_row.manages AS manages, access_row.can_read_payments AS can_read_payments, access_row.conversation_id AS conversation_id, access_row.conversation_location_id AS conversation_location_id, access_row.status AS status, access_row.respond_by AS respond_by, access_row.product_id AS product_id, access_row.location_id AS location_id, access_row.product_kind AS product_kind, access_row.assigned AS assigned, access_row.granted AS granted, access_row.operates AS operates WHERE access_row.booking_id IS NOT NULL) target WHERE (manages = 1 OR assigned = 1 OR granted = 1) AND unit = 'slot') SELECT mp.id AS placement_id, mp.owner_type, mp.owner_id, mp.slot, mp.sort_order, mp.presentation_json,
           ma.id, ma.organization_id, ma.kind, ma.provider, ma.source, ma.cloudflare_image_id, ma.r2_key, ma.public_url, ma.thumbnail_url, ma.mime_type, ma.file_name, ma.file_size, ma.width, ma.height, ma.duration, ma.alt_text, ma.generation_key, ma.category, ma.status, ma.created_by_user_id, ma.created_at, ma.updated_at
      FROM media_placements mp
      JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id
     -- A named owner type reads by owner, so the business's other placements are not walked.
     WHERE +mp.organization_id = (SELECT organization_id FROM selected_booking)
       AND ((mp.owner_type = ? AND mp.owner_id IN (SELECT id FROM (SELECT DISTINCT l.id, l.title
    FROM business_locations l JOIN selected_booking selection ON l.organization_id = selection.organization_id
    WHERE l.id = selection.location_id
       OR (selection.product_kind = 'table' AND l.status='active' AND EXISTS (
         SELECT 1 FROM product_locations pl
         JOIN products p ON p.id = pl.product_id AND p.organization_id = pl.organization_id AND p.kind = 'table'
         JOIN product_booking_configs c ON c.organization_id = p.organization_id AND c.product_id = p.id
         WHERE pl.organization_id = l.organization_id AND pl.location_id = l.id
           AND pl.active=1 AND pl.published=1 AND p.active=1 AND c.duration_minutes>0
           AND EXISTS (SELECT 1 FROM product_publications pub
             WHERE pub.organization_id=p.organization_id AND pub.product_id=p.id AND pub.published=1)
       )))))
         OR (mp.owner_type = 'organization' AND mp.owner_id = (SELECT organization_id FROM selected_booking) AND mp.slot = 'social_share'))
       -- A turnover checklist's reference photos are read only by the checklist (server/domain/turnover-checklists.ts).
       AND mp.slot NOT GLOB 'turnover_checklist.*'
       AND (mp.status = 'active' ) AND ma.status = 'active'
       -- A private slot's file (a conversation's photo, a booking's PDF, a listing's template) is read by its owner's own read, with a link that expires, never as public media.
       AND NOT ((mp.owner_type || ':' || mp.slot) IN ('message:attachments', 'message:agreement', 'message:checklist_references', 'product:agreement_template') OR (mp.owner_type = 'product' AND mp.slot GLOB 'turnover_checklist.*'))
     ORDER BY mp.owner_id, mp.slot, mp.sort_order
  )) AS part_3, (SELECT json_group_array(json_object('placement_id', "placement_id", 'owner_type', "owner_type", 'owner_id', "owner_id", 'slot', "slot", 'sort_order', "sort_order", 'presentation_json', "presentation_json", 'id', "id", 'organization_id', "organization_id", 'kind', "kind", 'provider', "provider", 'source', "source", 'cloudflare_image_id', "cloudflare_image_id", 'r2_key', "r2_key", 'public_url', "public_url", 'thumbnail_url', "thumbnail_url", 'mime_type', "mime_type", 'file_name', "file_name", 'file_size', "file_size", 'width', "width", 'height', "height", 'duration', "duration", 'alt_text', "alt_text", 'generation_key', "generation_key", 'category', "category", 'status', "status", 'created_by_user_id', "created_by_user_id", 'created_at', "created_at", 'updated_at', "updated_at")) FROM (WITH booked AS (SELECT * FROM (SELECT access_row.booking_id AS booking_id, access_row.organization_id AS organization_id, access_row.unit AS unit, access_row.manages AS manages, access_row.can_read_payments AS can_read_payments, access_row.conversation_id AS conversation_id, access_row.conversation_location_id AS conversation_location_id, access_row.status AS status, access_row.respond_by AS respond_by, access_row.product_id AS product_id, access_row.location_id AS location_id, access_row.product_kind AS product_kind, access_row.assigned AS assigned, access_row.granted AS granted, access_row.operates AS operates WHERE access_row.booking_id IS NOT NULL) target WHERE (manages = 1 OR assigned = 1 OR granted = 1)) SELECT mp.id AS placement_id, mp.owner_type, mp.owner_id, mp.slot, mp.sort_order, mp.presentation_json,
           ma.id, ma.organization_id, ma.kind, ma.provider, ma.source, ma.cloudflare_image_id, ma.r2_key, ma.public_url, ma.thumbnail_url, ma.mime_type, ma.file_name, ma.file_size, ma.width, ma.height, ma.duration, ma.alt_text, ma.generation_key, ma.category, ma.status, ma.created_by_user_id, ma.created_at, ma.updated_at
      FROM media_placements mp
      JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id
     -- A named owner type reads by owner, so the business's other placements are not walked.
     WHERE mp.organization_id = (SELECT organization_id FROM booked)
       AND ((mp.owner_type = (SELECT CASE WHEN product_kind = 'table' THEN 'business_location' ELSE 'product' END FROM booked) AND mp.owner_id IN (SELECT CASE WHEN product_kind = 'table' THEN location_id ELSE product_id END FROM booked))
         )
       -- A turnover checklist's reference photos are read only by the checklist (server/domain/turnover-checklists.ts).
       AND mp.slot NOT GLOB 'turnover_checklist.*'
       AND (mp.status = 'active' ) AND ma.status = 'active'
       -- A private slot's file (a conversation's photo, a booking's PDF, a listing's template) is read by its owner's own read, with a link that expires, never as public media.
       AND NOT ((mp.owner_type || ':' || mp.slot) IN ('message:attachments', 'message:agreement', 'message:checklist_references', 'product:agreement_template') OR (mp.owner_type = 'product' AND mp.slot GLOB 'turnover_checklist.*'))
     ORDER BY mp.owner_id, mp.slot, mp.sort_order
  )) AS part_4 FROM merged_set, access_row

/** A listing's provider mapping and its home's inventory. */
export const AIRBNB_MAPPINGS = `(
  SELECT l.listing_id, l.channel_id, l.organization_id, l.product_id, i.provider, i.property_id, i.room_type_id,
    i.rate_plan_id,
    CASE WHEN l.import_stage = 'property' AND i.import_stage = 'complete' THEN 'content'
      WHEN l.import_stage = 'property' THEN i.import_stage ELSE l.import_stage END AS import_stage,
    l.import_stage AS listing_stage, i.import_stage AS inventory_stage, i.enabled AS inventory_enabled, i.import_property,
    l.import_content, l.import_written, l.enabled, l.created_at, l.updated_at
  FROM product_airbnb_listings l JOIN product_channel_mappings i
    ON i.organization_id = l.organization_id AND i.product_id = l.product_id AND i.provider = 'channex'
)`

/** The home a provider property belongs to. */
export const CHANNEX_PROPERTY_HOME = `SELECT organization_id, product_id, property_id, enabled, import_stage
FROM product_channel_mappings WHERE provider = 'channex' AND property_id = ?`

import { selectPrice, type Price } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { firstMenuSetupApplies, parseOnboardingDraftPayload } from '~/server/utils/onboarding-drafts'

export type FirstMenuStep = 'section' | 'dish' | 'photo' | 'description' | 'price'

/** Read the existing guide's draft, creation receipt and offering in the caller's batch. */
export function firstMenuProgressSql(organization: string) {
  return `(WITH menu AS (
    SELECT d.organization_id, d.payload_json, o.default_currency, l.id AS location_id, l.slug AS location_slug,
      p.id AS product_id, p.description,
      (SELECT count(*) FROM product_variants v WHERE v.organization_id = d.organization_id AND v.product_id = p.id) AS variant_count,
      (SELECT count(*) FROM products other JOIN product_locations pl ON pl.organization_id = other.organization_id AND pl.product_id = other.id
        WHERE other.organization_id = d.organization_id AND other.kind = 'dish' AND pl.location_id = l.id) AS product_count,
      EXISTS (SELECT 1 FROM product_publications pp WHERE pp.organization_id = d.organization_id AND pp.product_id = p.id AND pp.published = 1) AS published,
      EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = d.organization_id AND pl.product_id = p.id AND pl.location_id = l.id AND pl.active = 1 AND pl.published = 0) AS placed,
      EXISTS (SELECT 1 FROM media_placements mp WHERE mp.organization_id = d.organization_id AND mp.owner_type = 'product' AND mp.owner_id = p.id AND mp.slot = 'image' AND mp.status = 'active') AS photo,
      (SELECT json_group_array(json_object('id', pr.id, 'active', pr.active, 'currency', pr.currency, 'location_id', pr.location_id,
        'type', pr.type, 'recurring_interval', pr.recurring_interval, 'recurring_interval_count', pr.recurring_interval_count,
        'valid_from_at', pr.valid_from_at, 'valid_until_at', pr.valid_until_at))
        FROM product_variants v JOIN prices pr ON pr.organization_id = v.organization_id AND pr.product_variant_id = v.id
        WHERE v.organization_id = d.organization_id AND v.product_id = p.id) AS prices
    FROM onboarding_drafts d JOIN organization o ON o.id = d.organization_id
      JOIN business_locations l ON l.organization_id = d.organization_id AND l.status = 'active'
      LEFT JOIN activity_entries e ON e.organization_id = d.organization_id AND e.dedupe_key = 'create:product:' || d.organization_id || ':first-menu-setup:' || l.id
      LEFT JOIN products p ON p.organization_id = d.organization_id AND p.id = json_extract(e.payload_json, '$.entityId') AND p.kind = 'dish'
    WHERE d.organization_id = ${organization} AND d.status = 'committed' AND o.vertical = 'restaurant'
  ) SELECT json_group_array(json_object('payload_json', payload_json, 'currency', default_currency, 'location_id', location_id,
      'location_slug', location_slug, 'product_id', product_id, 'description', description, 'variant_count', variant_count,
      'product_count', product_count, 'published', published, 'placed', placed, 'photo', photo, 'prices', json(prices))) FROM menu)`
}

interface MenuProgressRow {
  payload_json: string
  currency: string
  location_id: string
  location_slug: string | null
  product_id: string | null
  description: string | null
  variant_count: number
  product_count: number
  published: number
  placed: number
  photo: number
  prices: Array<Pick<Price, 'id' | 'currency' | 'location_id' | 'type' | 'recurring_interval' | 'recurring_interval_count' | 'valid_from_at' | 'valid_until_at'> & { active: number }>
}

/** One progress decision for both the guide itself and its Today resume action. */
export function firstMenuProgress(raw: string) {
  const rows = JSON.parse(raw) as MenuProgressRow[]
  const locations = new Map<string, { slug: string | null; product_id: string | null; step: FirstMenuStep | null }>()
  for (const row of rows) {
    if (locations.has(row.location_id)) throw new Error('Multiple committed first-menu drafts for one location')
    const payload = parseOnboardingDraftPayload(row.payload_json)
    if (!firstMenuSetupApplies(payload)) continue
    const dish = row.product_id !== null && row.variant_count === 1 && !row.published && row.placed === 1
    if (row.product_count && !dish) continue
    if (!isCurrencyCode(row.currency)) throw new Error('First-menu setup has no pricing currency')
    const price = selectPrice(row.prices.map(price => ({ ...price, active: price.active === 1 })), {
      currency: row.currency, location_id: row.location_id, billing: { type: 'one_time' },
    })
    const skips = row.product_id ? payload.first_menu_skips?.[row.product_id] : undefined
    const step: FirstMenuStep | null = !dish ? 'section'
      : !row.photo && !skips?.photo ? 'photo'
        : !row.description?.trim() && !skips?.description ? 'description'
          : !price && !skips?.price ? 'price' : null
    locations.set(row.location_id, { slug: row.location_slug, product_id: dish ? row.product_id : null, step })
  }
  return locations
}

import { selectPrice, type Price } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { firstMenuSetupApplies, parseOnboardingDraftPayload } from '~/server/utils/onboarding-drafts'
import { resolveProductCreation } from '~/server/utils/organization-events'

/** The same saved optional steps and current offering facts decide both guide and Today progress. */
export function firstMenuResumeStep(input: {
  section: boolean; dish: boolean; photo: boolean; description: boolean; price: boolean
  skips?: { photo?: true; description?: true; price?: true }
}): 'section' | 'dish' | 'photo' | 'description' | 'price' | undefined {
  if (!input.dish) return input.section ? 'dish' : 'section'
  if (!input.photo && !input.skips?.photo) return 'photo'
  if (!input.description && !input.skips?.description) return 'description'
  if (!input.price && !input.skips?.price) return 'price'
}

/** Only the requested location, or onboarding's main location, within Today's existing facts read. */
export function firstMenuProgressSql(organization: string, locationId?: string) {
  return {
    sql: `(SELECT json_object('organization_id', d.organization_id, 'payload_json', d.payload_json, 'currency', menu_organization.default_currency, 'location_id', l.id,
      'section_ids', (SELECT json_group_array(c.id) FROM collections c WHERE c.organization_id = d.organization_id AND (c.location_id = l.id OR c.location_id IS NULL)),
      'product_count', (SELECT count(*) FROM products other JOIN product_locations pl ON pl.organization_id = other.organization_id AND pl.product_id = other.id
        WHERE other.organization_id = d.organization_id AND other.kind = 'dish' AND pl.location_id = l.id),
      'receipts', (SELECT json_group_array(json_object('dedupe_key', e.dedupe_key, 'payload_json', e.payload_json,
        'entity_exists', EXISTS (SELECT 1 FROM products existing WHERE existing.organization_id = d.organization_id AND existing.id = json_extract(e.payload_json, '$.entityId')),
        'product_id', p.id, 'description', p.description,
        'eligible', p.id IS NOT NULL AND (SELECT count(*) FROM product_variants v WHERE v.organization_id = d.organization_id AND v.product_id = p.id) = 1
          AND NOT EXISTS (SELECT 1 FROM product_publications pp WHERE pp.organization_id = d.organization_id AND pp.product_id = p.id AND pp.published = 1)
          AND EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = d.organization_id AND pl.product_id = p.id AND pl.location_id = l.id AND pl.active = 1 AND pl.published = 0),
        'photo', EXISTS (SELECT 1 FROM media_placements mp WHERE mp.organization_id = d.organization_id AND mp.owner_type = 'product' AND mp.owner_id = p.id AND mp.slot = 'image' AND mp.status = 'active'),
        'prices', (SELECT json_group_array(json_object('id', pr.id, 'active', pr.active, 'currency', pr.currency, 'location_id', pr.location_id,
          'type', pr.type, 'recurring_interval', pr.recurring_interval, 'recurring_interval_count', pr.recurring_interval_count,
          'valid_from_at', pr.valid_from_at, 'valid_until_at', pr.valid_until_at))
          FROM product_variants v JOIN prices pr ON pr.organization_id = v.organization_id AND pr.product_variant_id = v.id
          WHERE v.organization_id = d.organization_id AND v.product_id = p.id)))
        FROM activity_entries e LEFT JOIN products p ON p.organization_id = d.organization_id AND p.id = json_extract(e.payload_json, '$.entityId') AND p.kind = 'dish'
        WHERE e.organization_id = d.organization_id AND (e.dedupe_key = 'create:product:' || d.organization_id || ':first-menu-setup:' || l.id
          OR substr(e.dedupe_key, 1, length('create:product:' || d.organization_id || ':first-menu-setup:' || l.id || ':after:')) = 'create:product:' || d.organization_id || ':first-menu-setup:' || l.id || ':after:')))
      FROM onboarding_drafts d JOIN organization menu_organization ON menu_organization.id = d.organization_id AND menu_organization.vertical = 'restaurant'
        JOIN business_locations l ON l.organization_id = d.organization_id AND l.status = 'active' AND ${locationId ? 'l.id = ?' : "l.slug = 'main'"}
      WHERE d.organization_id = ${organization} AND d.status = 'committed' AND json_array_length(d.payload_json, '$.preview.products') = 0)`,
    params: locationId ? [locationId] : [],
  }
}

type ProgressPrice = Pick<Price, 'id' | 'currency' | 'location_id' | 'type' | 'recurring_interval' | 'recurring_interval_count' | 'valid_from_at' | 'valid_until_at'> & { active: number }
interface MenuProgress {
  organization_id: string; payload_json: string; currency: string; location_id: string
  section_ids: string[]; product_count: number
  receipts: Array<{ dedupe_key: string; payload_json: string; entity_exists: number
    product_id: string | null; description: string | null; eligible: number; photo: number; prices: ProgressPrice[] }>
}

export function firstMenuProgress(raw: string | null) {
  if (raw === null) return null
  const row = JSON.parse(raw) as MenuProgress
  const payload = parseOnboardingDraftPayload(row.payload_json)
  if (!firstMenuSetupApplies(payload)) return null
  const creation = resolveProductCreation(row.organization_id, `first-menu-setup:${row.location_id}`,
    new Map(row.receipts.map(receipt => [receipt.dedupe_key, receipt])))
  const dish = row.receipts.find(receipt => receipt.product_id === creation.productId && receipt.eligible === 1)
  if (row.product_count && !dish) return null
  if (!isCurrencyCode(row.currency)) throw new Error('First-menu setup has no pricing currency')
  const price = dish && selectPrice(dish.prices.map(price => ({ ...price, active: price.active === 1 })), {
    currency: row.currency, location_id: row.location_id, billing: { type: 'one_time' },
  })
  const selected = payload.first_menu_section_ids?.[row.location_id]
  const step = firstMenuResumeStep({ section: selected ? row.section_ids.includes(selected) : row.section_ids.length === 1,
    dish: Boolean(dish), photo: dish?.photo === 1, description: Boolean(dish?.description?.trim()), price: Boolean(price),
    skips: dish?.product_id ? payload.first_menu_skips?.[dish.product_id] : undefined })
  return step ? { location_id: row.location_id, product_id: dish?.product_id ?? null, step } : null
}

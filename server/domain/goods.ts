/**
 * Goods: stock, pickup, shipping zones, and orders (Shopify's model, Stripe's
 * money). An order is priced here from the catalog, frozen on its payment, and
 * becomes paid in the same batch that writes its conversation, takes its
 * stock and opens its fulfilment task, before Stripe captures the charge.
 */
import { GIFT_CARD_TAX_CODE, quoteVoucherSpend, redeemVoucherQueries, requireCardRemainder, returnVoucherQuery, settleVoucherQueries, spendOnTax, voucherCardAmount, voucherCodeHash, orderVoucherSql, voucherPaidSql, voucherUnavailable, voucherWriteRefused, type VoucherSpend, type VoucherTax } from '~/server/domain/gift-vouchers'
import { calculatePurchaseTax, orderTaxLines, orderTaxLocation, voucherTaxFrom } from '~/server/domain/payments/tax'
import { HTTPError } from 'nitro'
import { d1JsonArray, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import type { CloudflareEnv } from '~/server/utils/auth'
import { publishEvent } from '~/server/events'
import { formatMinorAmount, selectPrice, AmbiguousPriceError, type Price } from '~/shared/prices'
import { addBusinessDays, countryCodeSchema, madeToOrderQuantity, postalAddressText, rateApplies, shippingAddressLines, shippingDetailsSchema, variantTitle, type DeliveryMethod, type InventoryPolicy, type OrderVoucher, type ShippingDetails } from '~/shared/goods'
import { localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { requireStripeCheckoutAcceptance, paymentsStripe, validatedSurchargeBasisPoints } from '~/server/utils/stripe-connect'
import type { readCheckoutSeller } from '~/server/utils/billing-access'
import { connectedBuyerCustomer, type ConnectedBuyer } from '~/server/utils/billing-customer'
import { conversionOriginSnapshotQuery } from '~/server/utils/organization-conversions'
import { quotePaymentsBillingFx } from '~/server/domain/payments/fx'
import { paymentFeeMode } from '~/server/domain/payments/fee-treatment'
import { tokenHash } from '~/server/domain/payments/buyer'
import { openPaymentIntent, readCheckoutAttempt, type PaymentHandoff } from '~/server/domain/payments/checkout'
import { assertBookingBatchWrite, bookingBatchWriteRefused } from '~/server/utils/availability'
import { requestInsertQueries } from '~/server/domain/requests'
import { jobAssigneeSql } from '~/server/domain/tasks'
import { MEMBER_REPLY_EVENT, messageQueries } from '~/server/domain/conversations'
import { isRecord } from '~/server/utils/type-guards'
import type { Payment } from '~/server/domain/payments'
import { roleAllows, type ResolvedMembership } from '~/server/utils/member-access'
import { isEmailAddress } from '~/shared/email-address'

function fail(statusCode: number, code: string, message: string, field?: string, detail: Record<string, unknown> = {}): never {
  throw new HTTPError({ statusCode, statusMessage: message, data: { code, ...(field ? { field } : {}), ...detail } })
}

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

export interface InventoryLevel { product_variant_id: string; location_id: string; available: number; updated_at: string }

export async function readInventoryLevels(db: DbClient, organizationId: string, productId: string): Promise<InventoryLevel[]> {
  return queryAll<InventoryLevel>(db, `SELECT l.product_variant_id, l.location_id, l.available, l.updated_at FROM inventory_levels l
    JOIN product_variants v ON v.organization_id = l.organization_id AND v.id = l.product_variant_id
    WHERE l.organization_id = ? AND v.product_id = ? ORDER BY v.sort_order, l.location_id`, [organizationId, productId])
}

/** The writes that set stock counts (Shopify's "set" adjustment) for variants of one product at locations offering it; a product save can carry them in its own batch. */
export function inventoryLevelQueries(input: { organizationId: string; productId: string; actorId: string; now: string
  levels: Array<{ product_variant_id: string; location_id: string; available: number }> }): BatchQuery[] {
  if (!Array.isArray(input.levels) || input.levels.length === 0 || input.levels.length > 300) fail(400, 'VALIDATION_ERROR', 'levels must list 1–300 stock counts', 'levels')
  const queries: BatchQuery[] = []
  for (const [index, level] of input.levels.entries()) {
    if (typeof level?.product_variant_id !== 'string' || typeof level.location_id !== 'string' || !Number.isSafeInteger(level.available) || level.available < 0 || level.available > 1_000_000) {
      fail(400, 'VALIDATION_ERROR', `levels[${index}] needs a variant, a location and a whole-number count from 0 to 1,000,000`, `levels[${index}]`)
    }
    queries.push(assertBookingBatchWrite({ query: `EXISTS (SELECT 1 FROM product_variants v JOIN products p ON p.organization_id = v.organization_id AND p.id = v.product_id
        JOIN product_locations pl ON pl.organization_id = p.organization_id AND pl.product_id = p.id AND pl.location_id = ?
        WHERE v.organization_id = ? AND v.id = ? AND p.id = ? AND p.kind = 'item')`, params: [level.location_id, input.organizationId, level.product_variant_id, input.productId] }))
    queries.push({ query: `INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, available, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (product_variant_id, location_id) DO UPDATE SET available = excluded.available, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      params: [input.organizationId, level.product_variant_id, level.location_id, level.available, input.now, input.actorId] })
  }
  return queries
}

/** Sets stock counts for variants of one product at locations offering it. */
export async function setInventoryLevels(db: DbClient, input: { organizationId: string; productId: string; actorId: string
  levels: Array<{ product_variant_id: string; location_id: string; available: number }> }): Promise<InventoryLevel[]> {
  try { await executeBatch(db, [...inventoryLevelQueries({ ...input, now: new Date().toISOString() }), publicResourceCacheInvalidationQuery(input.organizationId, 'inventory')], { operation: 'Set stock' }) }
  catch (error) {
    if (error instanceof Error && /BOOKING_WRITE_REFUSED/.test(error.message)) fail(409, 'INVENTORY_TARGET_INVALID', 'Stock is counted for a physical item\'s variants at locations that offer it')
    throw error
  }
  return readInventoryLevels(db, input.organizationId, input.productId)
}

/** Stripe's address shape, from a location's stored Google postal address. */
export interface StripeAddress { line1: string; line2: string | null; city: string | null; state: string | null; postal_code: string | null; country: string }
function stripeAddress(stored: string | null): StripeAddress | null {
  if (!stored) return null
  const address = JSON.parse(stored) as { regionCode: string; addressLines: string[]; locality?: string; administrativeArea?: string; postalCode?: string }
  const [line1, ...rest] = address.addressLines
  if (!line1) return null
  return { line1, line2: rest.join(', ') || null, city: address.locality ?? null, state: address.administrativeArea ?? null, postal_code: address.postalCode ?? null, country: address.regionCode }
}

// ---------------------------------------------------------------------------
// Shipping zones and pickup
// ---------------------------------------------------------------------------

export interface ShippingRate { id: string; name: string; currency: string; amount: number; min_weight_grams: number | null; max_weight_grams: number | null; min_subtotal: number | null; delivery_days_min: number | null; delivery_days_max: number | null }
/** `updated_at` is the zone's revision: a replacement names the one it was edited from. */
export interface ShippingZone { id: string; location_id: string; name: string; countries: string[]; updated_at: string; rates: ShippingRate[] }

/** The zones, their rates and the active locations, as statements a screen's batch carries. */
export function shippingSettingsQueries(organizationId: string | { sql: string }): BatchQuery[] {
  const [org, params] = typeof organizationId === 'string' ? ['?', [organizationId]] : [organizationId.sql, []]
  return [
    { query: `SELECT id, location_id, name, countries, updated_at FROM shipping_zones WHERE organization_id = ${org} ORDER BY location_id, created_at, id`, params },
    { query: `SELECT * FROM shipping_rates WHERE organization_id = ${org} ORDER BY sort_order, id`, params },
    { query: `SELECT id, title, pickup_enabled FROM business_locations WHERE organization_id = ${org} AND status = 'active' ORDER BY created_at, id`, params },
  ]
}

export function shippingSettingsFrom([zoneRows, rateRows, locationRows]: D1Result[]) {
  const zones = (zoneRows?.results ?? []) as Array<{ id: string; location_id: string; name: string; countries: string; updated_at: string }>
  const rates = (rateRows?.results ?? []) as Array<ShippingRate & { shipping_zone_id: string }>
  const locations = (locationRows?.results ?? []) as Array<{ id: string; title: string; pickup_enabled: number }>
  return {
    zones: zones.map(zone => ({ ...zone, countries: JSON.parse(zone.countries) as string[], rates: rates.filter(rate => rate.shipping_zone_id === zone.id).map(({ shipping_zone_id: _zone, ...rate }) => rate) })),
    locations: locations.map(location => ({ ...location, pickup_enabled: location.pickup_enabled === 1 })),
  }
}

export async function listShippingZones(db: DbClient, organizationId: string): Promise<ShippingZone[]> {
  return shippingSettingsFrom(await executeBatch(db, shippingSettingsQueries(organizationId), { operation: 'Read shipping settings' })).zones
}

export interface ShippingZoneInput {
  location_id: string; name: string; countries: string[]
  /** The revision a replacement was edited from; required to replace a zone. */
  updated_at: string | null
  /** A rate restated with its id keeps it, so a buyer who chose it can still check out. */
  rates: Array<Omit<ShippingRate, 'id' | 'currency'> & { id: string | null }>
}

function shippingZoneInput(value: unknown): ShippingZoneInput {
  if (!isRecord(value)) fail(400, 'VALIDATION_ERROR', 'A shipping zone is required')
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  if (!name || name.length > 100) fail(400, 'VALIDATION_ERROR', 'name must be 1–100 characters', 'name')
  if (typeof value.location_id !== 'string' || !value.location_id) fail(400, 'VALIDATION_ERROR', 'location_id is required', 'location_id')
  if (!Array.isArray(value.countries) || value.countries.length === 0 || value.countries.length > 250) fail(400, 'VALIDATION_ERROR', 'countries must list 1–250 country codes', 'countries')
  const countries = [...new Set(value.countries.map((country, index) => {
    const parsed = countryCodeSchema.safeParse(country)
    if (!parsed.success) fail(400, 'VALIDATION_ERROR', `countries[${index}] must be a two-letter country code`, `countries[${index}]`)
    return parsed.data
  }))]
  if (!Array.isArray(value.rates) || value.rates.length > 20) fail(400, 'VALIDATION_ERROR', 'rates must list up to 20 rates', 'rates')
  const whole = (entry: Record<string, unknown>, field: string, index: number, min = 0) => {
    const raw = entry[field]
    if (raw === undefined || raw === null) return null
    if (!Number.isSafeInteger(raw) || (raw as number) < min) fail(400, 'VALIDATION_ERROR', `rates[${index}].${field} must be a whole number of at least ${min}`, `rates[${index}].${field}`)
    return raw as number
  }
  const rates = value.rates.map((entry, index) => {
    if (!isRecord(entry)) fail(400, 'VALIDATION_ERROR', `rates[${index}] must be an object`)
    const rateName = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (!rateName || rateName.length > 100) fail(400, 'VALIDATION_ERROR', `rates[${index}].name must be 1–100 characters`, `rates[${index}].name`)
    const amount = whole(entry, 'amount', index)
    if (amount === null) fail(400, 'VALIDATION_ERROR', `rates[${index}].amount is required`, `rates[${index}].amount`)
    if (entry.id !== undefined && (typeof entry.id !== 'string' || !entry.id)) fail(400, 'VALIDATION_ERROR', `rates[${index}].id must be a saved rate id`, `rates[${index}].id`)
    const rate = { id: typeof entry.id === 'string' ? entry.id : null, name: rateName, amount, min_weight_grams: whole(entry, 'min_weight_grams', index), max_weight_grams: whole(entry, 'max_weight_grams', index, 1),
      min_subtotal: whole(entry, 'min_subtotal', index), delivery_days_min: whole(entry, 'delivery_days_min', index), delivery_days_max: whole(entry, 'delivery_days_max', index) }
    // A year is the longest delivery promise, as the dashboard editor takes it.
    if ((rate.delivery_days_min ?? 0) > 365 || (rate.delivery_days_max ?? 0) > 365) fail(400, 'VALIDATION_ERROR', `rates[${index}] delivery days are at most 365`, `rates[${index}].delivery_days_max`)
    if (rate.min_weight_grams !== null && rate.max_weight_grams !== null && rate.max_weight_grams <= rate.min_weight_grams) fail(400, 'VALIDATION_ERROR', `rates[${index}] weight band is empty`, `rates[${index}].max_weight_grams`)
    if (rate.delivery_days_min !== null && rate.delivery_days_max !== null && rate.delivery_days_max < rate.delivery_days_min) fail(400, 'VALIDATION_ERROR', `rates[${index}] delivery days are reversed`, `rates[${index}].delivery_days_max`)
    return rate
  })
  if (value.updated_at !== undefined && typeof value.updated_at !== 'string') fail(400, 'VALIDATION_ERROR', 'updated_at is the zone revision being replaced', 'updated_at')
  return { location_id: value.location_id, name, countries, rates, updated_at: typeof value.updated_at === 'string' ? value.updated_at : null }
}

/** Creates or replaces one zone and its rates, in the organization's currency. A country is in at most one zone per location. */
export async function saveShippingZone(db: DbClient, organizationId: string, zoneId: string | null, value: unknown): Promise<ShippingZone> {
  const input = shippingZoneInput(value)
  if (zoneId && !input.updated_at) fail(400, 'VALIDATION_ERROR', 'Replacing a zone names the revision it was edited from (updated_at)', 'updated_at')
  const organization = await queryFirst<{ default_currency: string | null; location: string | null; taken: string | null }>(db, `SELECT o.default_currency,
      (SELECT id FROM business_locations WHERE organization_id = o.id AND id = ?) AS location,
      (SELECT group_concat(c.value) FROM shipping_zones z, json_each(z.countries) c WHERE z.organization_id = o.id AND z.location_id = ? AND z.id IS NOT ? AND c.value IN (SELECT value FROM json_each(?))) AS taken
    FROM organization o WHERE o.id = ?`, [input.location_id, input.location_id, zoneId, JSON.stringify(input.countries), organizationId])
  if (!organization) fail(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found')
  if (!organization.default_currency) fail(409, 'CURRENCY_REQUIRED', 'Set the business currency before adding shipping rates')
  if (!organization.location) fail(404, 'LOCATION_NOT_FOUND', 'Location not found', 'location_id')
  if (organization.taken) fail(409, 'COUNTRY_IN_ANOTHER_ZONE', `Already shipped to in another zone: ${organization.taken}`, 'countries')
  const id = zoneId ?? crypto.randomUUID()
  const now = new Date().toISOString()
  const queries: BatchQuery[] = [
  // A save edited from an older revision (another editor saved meanwhile, perhaps adding a rate) is refused, so it cannot delete what it never saw.
  ...(zoneId ? [{ query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM shipping_zones WHERE organization_id = ? AND id = ? AND updated_at <> ?) THEN json_extract('{}', 'SHIPPING_ZONE_CHANGED') ELSE 1 END`, params: [organizationId, zoneId, input.updated_at] }] : []),
  zoneId
    // The revision always advances, even within the same millisecond as the last save, so no two saves share one.
    ? { query: `UPDATE shipping_zones SET location_id = ?, name = ?, countries = ?, updated_at = CASE WHEN ? > updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds') END
        WHERE organization_id = ? AND id = ?`, params: [input.location_id, input.name, JSON.stringify(input.countries), now, now, organizationId, id] }
    : { query: 'INSERT INTO shipping_zones (id, organization_id, location_id, name, countries, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', params: [id, organizationId, input.location_id, input.name, JSON.stringify(input.countries), now, now] },
  assertBookingBatchWrite({ query: 'changes() = 1', params: [] }),
  // A concurrent save can give a country to another zone of this location after the read above; the batch refuses it.
  { query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM shipping_zones z, json_each(z.countries) c WHERE z.organization_id = ? AND z.location_id = ? AND z.id <> ? AND c.value IN (SELECT value FROM json_each(?)))
      THEN json_extract('{}', 'COUNTRY_IN_ANOTHER_ZONE') ELSE 1 END`, params: [organizationId, input.location_id, id, JSON.stringify(input.countries)] },
  { query: 'DELETE FROM shipping_rates WHERE organization_id = ? AND shipping_zone_id = ? AND id NOT IN (SELECT value FROM json_each(?))', params: [organizationId, id, d1JsonArray(input.rates.flatMap(rate => rate.id ? [rate.id] : []))] },
  // A restated id updates a rate this zone still has; one deleted meanwhile (another editor's save) is refused, not recreated.
  assertBookingBatchWrite({ query: '(SELECT count(*) FROM shipping_rates WHERE organization_id = ? AND shipping_zone_id = ? AND id IN (SELECT value FROM json_each(?))) = ?',
    params: [organizationId, id, d1JsonArray(input.rates.flatMap(rate => rate.id ? [rate.id] : [])), input.rates.filter(rate => rate.id).length] }),
  ...input.rates.map((rate, index) => ({
    query: `INSERT INTO shipping_rates (id, organization_id, shipping_zone_id, name, currency, amount, min_weight_grams, max_weight_grams, min_subtotal, delivery_days_min, delivery_days_max, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, currency = excluded.currency, amount = excluded.amount, min_weight_grams = excluded.min_weight_grams, max_weight_grams = excluded.max_weight_grams,
        min_subtotal = excluded.min_subtotal, delivery_days_min = excluded.delivery_days_min, delivery_days_max = excluded.delivery_days_max, sort_order = excluded.sort_order, updated_at = excluded.updated_at
      WHERE shipping_rates.organization_id = excluded.organization_id AND shipping_rates.shipping_zone_id = excluded.shipping_zone_id`,
    params: [rate.id ?? crypto.randomUUID(), organizationId, id, rate.name, organization.default_currency, rate.amount, rate.min_weight_grams, rate.max_weight_grams, rate.min_subtotal, rate.delivery_days_min, rate.delivery_days_max, index, now, now],
  })),
  // A restated id that belongs to another zone wrote nothing: it is refused, not silently dropped.
  assertBookingBatchWrite({ query: '(SELECT count(*) FROM shipping_rates WHERE organization_id = ? AND shipping_zone_id = ?) = ?', params: [organizationId, id, input.rates.length] })]
  try { await executeBatch(db, queries, { operation: 'Save shipping zone' }) }
  catch (error) {
    if (error instanceof Error && /SHIPPING_ZONE_CHANGED/.test(error.message)) fail(409, 'SHIPPING_ZONE_CHANGED', 'This zone was changed since you opened it. Nothing was saved; reload it and try again.')
    if (error instanceof Error && /COUNTRY_IN_ANOTHER_ZONE/.test(error.message)) fail(409, 'COUNTRY_IN_ANOTHER_ZONE', 'A country in this zone is already shipped to in another zone', 'countries')
    if (error instanceof Error && /BOOKING_WRITE_REFUSED/.test(error.message)) fail(404, 'SHIPPING_ZONE_NOT_FOUND', 'Shipping zone or rate not found')
    throw error
  }
  const zone = (await listShippingZones(db, organizationId)).find(entry => entry.id === id)
  if (!zone) throw new Error('Saved shipping zone was not read back')
  return zone
}

export async function deleteShippingZone(db: DbClient, organizationId: string, zoneId: string): Promise<void> {
  // The zone's rates go with it, so the changed-row count is not the number of zones deleted.
  const [deleted] = await executeBatch(db, [{ query: 'DELETE FROM shipping_zones WHERE organization_id = ? AND id = ? RETURNING id', params: [organizationId, zoneId] }], { operation: 'Delete shipping zone' })
  if (deleted?.results.length !== 1) fail(404, 'SHIPPING_ZONE_NOT_FOUND', 'Shipping zone not found')
}

export async function setLocationPickup(db: DbClient, organizationId: string, locationId: string, enabled: boolean): Promise<void> {
  if (typeof enabled !== 'boolean') fail(400, 'VALIDATION_ERROR', 'pickup_enabled must be true or false', 'pickup_enabled')
  const [written] = await executeBatch(db, [{ query: 'UPDATE business_locations SET pickup_enabled = ?, updated_at = ? WHERE organization_id = ? AND id = ?', params: [enabled ? 1 : 0, new Date().toISOString(), organizationId, locationId] },
    // A dish's page offers the cart where the location takes pickup orders.
    publicResourceCacheInvalidationQuery(organizationId, 'location-pickup', { query: 'changes() = 1', params: [] })], { operation: 'Set pickup' })
  if (written?.meta.changes !== 1) fail(404, 'LOCATION_NOT_FOUND', 'Location not found')
}

// ---------------------------------------------------------------------------
// Pricing an order
// ---------------------------------------------------------------------------

export interface OrderLineInput { product_variant_id: string; quantity: number }
export type OrderDelivery = { method: 'shipping'; country: string; shipping_rate_id?: string } | { method: 'pickup'; location_id: string } | { method: 'email'; location_id: string }

export interface QuotedLine {
  product_id: string; product_variant_id: string; title: string; variant_title: string | null; sku: string | null
  quantity: number; price_id: string; unit_amount: number; amount: number; tax_code: string | null; tax_behavior: Price['tax_behavior']
  made_to_order_quantity: number; image_asset_id: string | null; image_url: string | null
  /** Stock left at the order's location when tracked; null when not counted. */
  available: number | null
}
export interface OrderQuote {
  currency: string
  quote_revision: string
  requires_pickup_location: boolean
  /** Where the order is sent from or collected at; `address` is the location's postal address in Stripe's shape, or null when it has none. */
  location: { id: string; title: string; timezone: string; address: StripeAddress | null }
  lines: QuotedLine[]; subtotal: number; weight_grams: number | null
  /** Null while the buyer has not chosen how it reaches them: the cart is priced at the first location offering it. */
  delivery_method: DeliveryMethod | null
  eligible_product_id?: string | null
  /** Where the buyer may collect these items for free. */
  pickup_locations: Array<{ id: string; title: string; address: string | null }>
  /** The countries a location offering these items ships to. */
  ship_to_countries: string[]
  /**
   * Each line's ship-by date for each way payment can find its stock: all from
   * stock, part made to order, all made to order. Settlement picks by what it
   * takes and ships the order on the latest; null where a time is unknown.
   */
  ship_dates: Array<{ product_variant_id: string; stock: string | null; mixed: string | null; made: string | null }>
  /** The rates the buyer may choose, cheapest first; empty for pickup. */
  shipping_rates: Array<ShippingRate & { applies: true }>
  /** The local date the order should leave by, when the products state their shipping times. */
  ship_by: string | null
}

interface VariantFacts {
  id: string; product_id: string; name: string; sku: string | null; active: number; option_values: string; media_asset_id: string | null; weight_grams: number | null
  inventory_tracked: number; inventory_policy: InventoryPolicy; kind: string; product_name: string; product_active: number; published: number | null
  gift_voucher: number | null; eligible_product_id: string | null; eligible_voucher_location: number
  order_url: string | null; tax_code: string | null; processing_days: number | null; made_to_order_days: number | null; image_url: string | null
}

/**
 * Prices a cart for one location: the first location (in the order the business
 * added them, Shopify's location priority) that offers every product and can
 * deliver it — ships to the country, or is the pickup location chosen.
 */
export async function quoteOrder(db: DbClient, organizationId: string, input: { lines: unknown; delivery: unknown }, at = new Date()): Promise<OrderQuote> {
  if (!Array.isArray(input.lines) || input.lines.length === 0 || input.lines.length > 50) fail(400, 'VALIDATION_ERROR', 'An order lists 1–50 items', 'lines')
  const lines = input.lines.map((line, index) => {
    if (!isRecord(line) || typeof line.product_variant_id !== 'string' || !Number.isSafeInteger(line.quantity) || (line.quantity as number) < 1 || (line.quantity as number) > 99) fail(400, 'VALIDATION_ERROR', `lines[${index}] needs a variant and a quantity of 1–99`, `lines[${index}]`)
    return { product_variant_id: line.product_variant_id, quantity: line.quantity as number }
  })
  if (new Set(lines.map(line => line.product_variant_id)).size !== lines.length) fail(400, 'VALIDATION_ERROR', 'Each variant is listed once with its quantity', 'lines')
  const delivery = input.delivery === undefined || input.delivery === null ? null : input.delivery
  if (delivery !== null && (!isRecord(delivery) || (delivery.method !== 'shipping' && delivery.method !== 'pickup' && delivery.method !== 'email'))) fail(400, 'VALIDATION_ERROR', 'Choose how to receive this order', 'delivery.method')
  const country = delivery?.method === 'shipping' ? countryCodeSchema.safeParse(delivery.country) : null
  if (country && !country.success) fail(400, 'VALIDATION_ERROR', 'delivery.country must be a two-letter country code', 'delivery.country')
  if ((delivery?.method === 'pickup' || delivery?.method === 'email') && (typeof delivery.location_id !== 'string' || !delivery.location_id)) fail(400, 'VALIDATION_ERROR', 'Choose a location', 'delivery.location_id')
  const ids = d1JsonArray(lines.map(line => line.product_variant_id))
  const [variantRows, priceRows, offerRows, stockRows, locationRows, zoneRows, currencyRows] = await executeBatch(db, [
    { query: `SELECT v.id, v.product_id, v.name, v.sku, v.active, v.option_values, v.media_asset_id, v.weight_grams, v.inventory_tracked, v.inventory_policy,
        p.kind, json_extract(p.details_json, '$.gift_voucher') AS gift_voucher,
        json_extract(p.details_json, '$.eligible_product_id') AS eligible_product_id,
        EXISTS (SELECT 1 FROM products target JOIN product_booking_configs c ON c.organization_id=target.organization_id AND c.product_id=target.id
          WHERE target.organization_id=p.organization_id AND target.id=json_extract(p.details_json, '$.eligible_product_id')
            AND target.kind IN ('experience','service','table') AND target.active=1 AND target.removed_at IS NULL
            AND EXISTS (SELECT 1 FROM product_locations t WHERE t.organization_id=target.organization_id AND t.product_id=target.id AND t.location_id=? AND t.active=1)) AS eligible_voucher_location,
        p.name AS product_name, p.active AS product_active, pub.published, p.order_url, p.tax_code, p.processing_days, p.made_to_order_days,
        COALESCE(ma.public_url, (SELECT pa.public_url FROM media_placements mp JOIN media_assets pa ON pa.id = mp.asset_id
          WHERE mp.organization_id = p.organization_id AND mp.owner_type = 'product' AND mp.owner_id = p.id AND mp.slot = 'image' AND mp.status = 'active' AND pa.status = 'active' ORDER BY mp.sort_order LIMIT 1)) AS image_url
      FROM product_variants v JOIN products p ON p.organization_id = v.organization_id AND p.id = v.product_id
      LEFT JOIN product_publications pub ON pub.organization_id = p.organization_id AND pub.product_id = p.id
      LEFT JOIN media_assets ma ON ma.id = v.media_asset_id AND ma.organization_id = v.organization_id
      WHERE v.organization_id = ? AND v.id IN (SELECT value FROM json_each(?))`, params: [delivery?.location_id ?? null, organizationId, ids] },
    { query: `SELECT * FROM prices WHERE organization_id = ? AND product_variant_id IN (SELECT value FROM json_each(?)) AND stay_date IS NULL AND weekend = 0`, params: [organizationId, ids] },
    { query: `SELECT pl.product_id, pl.location_id, pl.published FROM product_locations pl
      WHERE pl.organization_id = ? AND pl.active = 1 AND pl.product_id IN (
        SELECT product_id FROM product_variants WHERE organization_id = pl.organization_id AND id IN (SELECT value FROM json_each(?)))`, params: [organizationId, ids] },
    { query: 'SELECT product_variant_id, location_id, available FROM inventory_levels WHERE organization_id = ? AND product_variant_id IN (SELECT value FROM json_each(?))', params: [organizationId, ids] },
    { query: "SELECT id, title, timezone, pickup_enabled, address FROM business_locations WHERE organization_id = ? AND status = 'active' ORDER BY created_at, id", params: [organizationId] },
    { query: `SELECT z.id AS zone_id, z.location_id, z.countries, r.* FROM shipping_zones z JOIN shipping_rates r ON r.organization_id = z.organization_id AND r.shipping_zone_id = z.id
      WHERE z.organization_id = ? ORDER BY r.amount, r.sort_order`, params: [organizationId] },
    { query: 'SELECT default_currency FROM organization WHERE id = ?', params: [organizationId] },
  ], { operation: 'Price order' })
  const variants = (variantRows?.results ?? []) as unknown as VariantFacts[]
  const prices = (priceRows?.results ?? []) as unknown as Price[]
  const offers = (offerRows?.results ?? []) as Array<{ product_id: string; location_id: string; published: number }>
  const stock = (stockRows?.results ?? []) as Array<{ product_variant_id: string; location_id: string; available: number }>
  const locations = (locationRows?.results ?? []) as Array<{ id: string; title: string; timezone: string; pickup_enabled: number; address: string | null }>
  const zoneRates = (zoneRows?.results ?? []) as Array<ShippingRate & { zone_id: string; location_id: string; countries: string }>
  const currency = (currencyRows?.results[0] as { default_currency: string | null } | undefined)?.default_currency
  if (!currency) fail(409, 'CURRENCY_REQUIRED', 'This business has not set its currency')
  for (const line of lines) {
    const variant = variants.find(row => row.id === line.product_variant_id)
    if (!variant || (variant.kind !== 'item' && variant.kind !== 'dish') || variant.order_url?.trim() || variant.active !== 1 || variant.product_active !== 1 || variant.published !== 1) fail(409, 'ITEM_UNAVAILABLE', 'An item in the order is no longer for sale', 'lines', { product_variant_id: line.product_variant_id })
  }
  const digital = delivery?.method === 'email'
  if (digital ? variants.length !== 1 || variants[0]?.gift_voucher !== 1 : variants.some(variant => variant.gift_voucher === 1)) {
    fail(409, 'VOUCHER_DELIVERY_REQUIRED', 'Buy a gift voucher from its listing to send it by email', 'delivery')
  }
  const voucherProduct = digital ? variants[0]! : null
  if (voucherProduct?.eligible_product_id && !voucherProduct.eligible_voucher_location) {
    fail(409, 'VOUCHER_LOCATION_UNAVAILABLE', 'This voucher is unavailable at that location', 'delivery.location_id')
  }
  const dishes = new Set(variants.filter(variant => variant.kind === 'dish').map(variant => variant.product_id))
  if (dishes.size && delivery?.method !== 'pickup') fail(409, 'DISH_PICKUP_REQUIRED', 'Choose a pickup location for the food and drinks in this cart', 'delivery.location_id')
  const productIds = [...new Set(variants.map(variant => variant.product_id))]
  const offering = locations.filter(location => productIds.every(productId => offers.some(offer =>
    offer.product_id === productId && offer.location_id === location.id && (!digital && !dishes.has(productId) || offer.published === 1))))
  const at_ = at.toISOString()
  const weights = lines.map(line => variants.find(row => row.id === line.product_variant_id)!.weight_grams)
  const weight = !dishes.size && weights.every(value => value !== null) ? lines.reduce((sum, line, index) => sum + (weights[index] as number) * line.quantity, 0) : null
  // The variant named so the buyer's cart can offer to remove it.
  type Failure = { failure: { status: number; code: string; message: string; product_variant_id: string } }
  // The cart as one location sells it: its prices and its stock, or why it cannot.
  const priceAt = (location: typeof locations[number]): { lines: QuotedLine[]; subtotal: number } | Failure => {
    const quoted: QuotedLine[] = []
    for (const line of lines) {
      const variant = variants.find(row => row.id === line.product_variant_id)!
      let price: Price | null
      try { price = selectPrice(prices.filter(row => row.product_variant_id === variant.id).map(row => ({ ...row, active: Boolean(row.active) })), { currency, location_id: location.id, at: at_ }) }
      catch (error) { if (error instanceof AmbiguousPriceError) throw new Error(`Variant ${variant.id} has ambiguous prices`, { cause: error }); throw error }
      if (!price || (digital && price.unit_amount <= 0)) return { failure: { status: 409, code: 'ITEM_UNPRICED', message: `${variant.product_name} has no price here`, product_variant_id: variant.id } }
      const available = stock.find(row => row.product_variant_id === variant.id && row.location_id === location.id)?.available ?? 0
      const madeToOrder = madeToOrderQuantity({ inventory_tracked: variant.inventory_tracked === 1, inventory_policy: variant.inventory_policy, available }, line.quantity)
      if (madeToOrder > 0 && (digital || variant.inventory_policy === 'deny')) return { failure: { status: 409, code: 'OUT_OF_STOCK', message: `Only ${available} of ${variant.product_name} left`, product_variant_id: variant.id } }
      const optionValues = JSON.parse(variant.option_values) as string[]
      quoted.push({
        product_id: variant.product_id, product_variant_id: variant.id, title: variant.product_name,
        variant_title: variant.kind === 'dish' && variant.name !== variant.product_name ? variant.name : optionValues.length ? variantTitle(optionValues) : null, sku: variant.sku,
        quantity: line.quantity, price_id: price.id, unit_amount: price.unit_amount, amount: price.unit_amount * line.quantity,
        tax_code: variant.gift_voucher === 1 ? GIFT_CARD_TAX_CODE : variant.tax_code, tax_behavior: price.tax_behavior, made_to_order_quantity: madeToOrder, image_asset_id: variant.media_asset_id, image_url: variant.image_url,
        available: variant.inventory_tracked === 1 ? available : null,
      })
    }
    return { lines: quoted, subtotal: quoted.reduce((sum, line) => sum + line.amount, 0) }
  }
  // The rates a location offers a country for this parcel and subtotal, cheapest first.
  // A parcel of unknown weight takes only rates without a weight band.
  const qualifies = (rate: typeof zoneRates[number], subtotal: number) => rate.currency === currency
    && (weight === null ? rate.min_weight_grams === null && rate.max_weight_grams === null : true) && rateApplies(rate, { weight_grams: weight ?? 0, subtotal })
  const ratesAt = (locationId: string, destination: string, subtotal: number) => zoneRates
    .filter(rate => rate.location_id === locationId && qualifies(rate, subtotal) && (JSON.parse(rate.countries) as string[]).includes(destination))
    .map(rate => ({ id: rate.id, name: rate.name, currency: rate.currency, amount: rate.amount, min_weight_grams: rate.min_weight_grams,
      max_weight_grams: rate.max_weight_grams, min_subtotal: rate.min_subtotal, delivery_days_min: rate.delivery_days_min, delivery_days_max: rate.delivery_days_max, applies: true as const }))
  // Shopify's location priority: the first location, in the order the business added them, that can sell and deliver the whole cart.
  const eligible = dishes.size ? offering.filter(candidate => candidate.id === delivery?.location_id) : offering
  const candidates = delivery === null ? eligible
    : delivery.method === 'shipping' ? eligible : eligible.filter(candidate => candidate.id === delivery.location_id && (digital || candidate.pickup_enabled === 1))
  let chosen: { location: typeof locations[number]; priced: { lines: QuotedLine[]; subtotal: number }; rates: ReturnType<typeof ratesAt> } | null = null
  let firstFailure: Failure['failure'] | null = null
  const pricesAt = new Map(eligible.map(candidate => [candidate.id, priceAt(candidate)]))
  for (const candidate of candidates) {
    const priced = pricesAt.get(candidate.id)!
    if ('failure' in priced) { firstFailure ??= priced.failure; continue }
    const rates = delivery?.method === 'shipping' ? ratesAt(candidate.id, country!.data!, priced.subtotal) : []
    if (delivery?.method === 'shipping' && !rates.length) continue
    // A rate the buyer chose is honoured at the location that offers it, even if an earlier one has since restocked.
    if (delivery?.method === 'shipping' && delivery.shipping_rate_id && !rates.some(rate => rate.id === delivery.shipping_rate_id)) continue
    chosen = { location: candidate, priced, rates }
    break
  }
  if (!chosen) {
    if (firstFailure) fail(firstFailure.status, firstFailure.code, firstFailure.message, 'lines', { product_variant_id: firstFailure.product_variant_id })
    fail(409, delivery === null || digital ? 'ITEM_UNAVAILABLE' : delivery.method === 'pickup' ? 'PICKUP_UNAVAILABLE' : 'SHIPPING_UNAVAILABLE',
      digital ? 'This voucher is unavailable at that location' : delivery === null ? 'These items are not offered together at one location' : delivery.method === 'pickup' ? 'These items cannot be collected there' : 'No shipping rate covers this order to that country', 'delivery')
  }
  const { location, priced: { lines: quoted, subtotal }, rates: shippingRates } = chosen
  // Each line waits for the longer of the times that apply to its units: those from stock, and those made to order.
  const productDays = quoted.flatMap(line => {
    const variant = variants.find(row => row.id === line.product_variant_id)!
    return [...(line.quantity > line.made_to_order_quantity ? [variant.processing_days] : []), ...(line.made_to_order_quantity > 0 ? [variant.made_to_order_days] : [])]
  })
  const shipBy = !digital && !dishes.size && productDays.every(days => days !== null) ? addBusinessDays(localDateAt(at, location.timezone), Math.max(0, ...(productDays as number[]))) : null
  const today = localDateAt(at, location.timezone)
  const dateAfter = (days: Array<number | null>) => days.every(value => value !== null) ? addBusinessDays(today, Math.max(0, ...(days as number[]))) : null
  const shipDates = digital || dishes.size ? [] : quoted.map(line => {
    const variant = variants.find(row => row.id === line.product_variant_id)!
    return { product_variant_id: line.product_variant_id, stock: dateAfter([variant.processing_days]), mixed: dateAfter([variant.processing_days, variant.made_to_order_days]), made: dateAfter([variant.made_to_order_days]) }
  })
  // Where else the cart can be bought: each location offering it that can price and stock it, priced once.
  const sellable = eligible.flatMap(candidate => {
    const priced = pricesAt.get(candidate.id)!
    return 'failure' in priced ? [] : [{ candidate, subtotal: priced.subtotal }]
  })
  // The countries those locations deliver it to, each rate's conditions checked once.
  const shipToCountries = new Set<string>()
  for (const { candidate, subtotal } of digital || dishes.size ? [] : sellable) {
    for (const rate of zoneRates) {
      if (rate.location_id === candidate.id && qualifies(rate, subtotal)) for (const destination of JSON.parse(rate.countries) as string[]) shipToCountries.add(destination)
    }
  }
  const quotedLocation = { id: location.id, title: location.title, timezone: location.timezone, address: stripeAddress(location.address) }
  const quote_revision = await tokenHash(JSON.stringify({
    currency, location: quotedLocation, method: delivery?.method, country: country?.data, eligible_product_id: voucherProduct?.eligible_product_id,
    lines: quoted.map(({ image_url: _url, image_asset_id: _asset, available: _available, ...line }) => line), shippingRates,
  }))
  return { currency, quote_revision, requires_pickup_location: dishes.size > 0, location: quotedLocation, lines: quoted, subtotal, weight_grams: weight,
    delivery_method: delivery === null ? null : delivery.method as DeliveryMethod,
    ship_to_countries: [...shipToCountries].sort(),
    pickup_locations: sellable.filter(({ candidate }) => candidate.pickup_enabled === 1).map(({ candidate }) => ({ id: candidate.id, title: candidate.title, address: postalAddressText(stripeAddress(candidate.address)) })),
    shipping_rates: shippingRates, ship_by: shipBy, ship_dates: shipDates,
    ...(voucherProduct ? { eligible_product_id: voucherProduct.eligible_product_id } : {}) }
}

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

export interface OrderSnapshot {
  quote_revision?: string
  voucher_recipient?: { recipient_email: string; gift_message: string | null; eligible_product_id: string | null }
  id: string; number: number; location_id: string; delivery_method: DeliveryMethod
  lines: Array<Pick<QuotedLine, 'product_id' | 'product_variant_id' | 'title' | 'variant_title' | 'quantity' | 'unit_amount' | 'amount' | 'tax_code' | 'tax_behavior'> & { price_id?: string }>
  shipping: { rate_id: string; name: string; amount: number } | null
  shipping_details: ShippingDetails | null
  guest: { name: string; email: string; phone: string | null }
  note: string | null
  ship_by: string | null
  /** Each line's possible ship-by dates (OrderQuote.ship_dates) and each date's due instant, from which settlement dates the order by the stock it takes. */
  ship_dates: OrderQuote['ship_dates']
  ship_dues: Record<string, string>
  /** A pickup order is taxed where it is collected: the location's address. */
  pickup_address?: StripeAddress | null
  /** Where a pickup order is collected, as the buyer reads it (never the street address). */
  pickup_location_title?: string
}

export function orderSnapshotOf(snapshot: Record<string, unknown>): OrderSnapshot | null {
  return isRecord(snapshot.order) ? snapshot.order as unknown as OrderSnapshot : null
}

export interface OrderCheckoutInput {
  organizationId: string; buyerUserId: string | null; buyer?: ConnectedBuyer | null
  lines: unknown; delivery: unknown; shipping_details: unknown; quote_revision?: unknown
  guest: { name: unknown; email: unknown; phone: unknown }; note: unknown
  recipient_email?: unknown; gift_message?: unknown
  /** A gift voucher spent on the goods. */
  voucher_code?: unknown
  idempotencyKey: string
  admitNewPurchase?: () => Promise<void>
  origin: { request: { headers: Headers }; pageEventId: string | null } | null
  seller?: Awaited<ReturnType<typeof readCheckoutSeller>>
}

const trimmedText = (value: unknown, field: string, max: number, required: boolean) => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (required && !text) fail(400, 'VALIDATION_ERROR', `${field} is required`, field)
  if (text.length > max) fail(400, 'VALIDATION_ERROR', `${field} is at most ${max} characters`, field)
  return text || null
}

/** Freezes the order and its price on a payment, then opens its PaymentIntent. A retry with the same key reopens it. */
export async function createOrderCheckout(db: DbClient, env: CloudflareEnv, input: OrderCheckoutInput, attempt = 1): Promise<PaymentHandoff> {
  const key = input.idempotencyKey.trim()
  if (!key || key.length > 200) fail(400, 'VALIDATION_ERROR', 'An idempotency key of 1–200 characters is required', 'idempotency_key')
  const guest = {
    name: trimmedText(input.guest.name, 'guest_name', 200, true)!,
    email: trimmedText(input.guest.email, 'guest_email', 254, true)!.toLowerCase(),
    phone: trimmedText(input.guest.phone, 'guest_phone', 40, false),
  }
  if (!isEmailAddress(guest.email)) fail(400, 'VALIDATION_ERROR', 'Enter a valid email', 'guest_email')
  const note = trimmedText(input.note, 'note', 2000, false)
  if (!isRecord(input.delivery) || (input.delivery.method !== 'shipping' && input.delivery.method !== 'pickup' && input.delivery.method !== 'email')) fail(400, 'VALIDATION_ERROR', 'Choose how to receive this order', 'delivery')
  const digital = input.delivery.method === 'email'
  const recipient = digital ? {
    recipient_email: trimmedText(input.recipient_email, 'recipient_email', 254, true)!.toLowerCase(),
    gift_message: trimmedText(input.gift_message, 'gift_message', 1000, false),
  } : null
  if (recipient && !isEmailAddress(recipient.recipient_email)) fail(400, 'VALIDATION_ERROR', 'Enter a valid recipient email', 'recipient_email')
  const voucherHash = await voucherCodeHash(input.voucher_code)
  if (digital && voucherHash) fail(409, 'GIFT_VOUCHER_UNAVAILABLE', 'A gift voucher cannot buy another gift voucher.', 'voucher_code')
  const shipped = input.delivery.method === 'shipping'
  const parsedDetails = shipped ? shippingDetailsSchema.safeParse(input.shipping_details) : null
  if (parsedDetails && !parsedDetails.success) fail(400, 'VALIDATION_ERROR', 'A shipping name and address are required', 'shipping_details')
  const shippingDetails: ShippingDetails | null = parsedDetails?.success ? parsedDetails.data : null
  const checkoutBuyer = input.buyer ?? input.buyerUserId
  // The request as the buyer made it: a retry with the same key reopens its checkout without repricing it.
  const fingerprint = await tokenHash(JSON.stringify({ lines: input.lines, delivery: input.delivery, shippingDetails, guest, note, ...(recipient ? { recipient } : {}), ...(voucherHash ? { voucherHash } : {}), quote_revision: input.quote_revision }))
  const previous = await readCheckoutAttempt(db, input.organizationId, key)
  if (previous) {
    // A checkout whose original buyer was deleted cannot be reopened by another session.
    if (previous.buyer_user_id !== input.buyerUserId) fail(403, 'CHECKOUT_BUYER_MISMATCH', 'Your session can’t reopen this checkout. Start a new checkout.')
    const frozen = JSON.parse(previous.price_snapshot_json) as { request_fingerprint?: unknown; method_configuration_id: string; title: string }
    if (previous.subject_type !== 'order' || frozen.request_fingerprint !== fingerprint) fail(409, 'IDEMPOTENCY_CONFLICT', 'This checkout key was used for a different order', 'idempotency_key')
    const handoff: PaymentHandoff = { payment_id: previous.id, pay_path: `/pay/${encodeURIComponent(previous.id)}`, purchase_claim: previous.return_token!, expires_at: previous.checkout_expires_at! }
    if (previous.stripe_payment_intent_id || previous.amount === 0) return handoff
    // The saved purchase is reopened at the amount and currency it was saved with.
    const connected = { stripe_account_id: previous.stripe_account_id, livemode: previous.livemode === 1, fee_mode: paymentFeeMode(frozen) }
    const stripe = paymentsStripe(env, connected.livemode)
    const customer = checkoutBuyer ? await connectedBuyerCustomer(db, stripe, checkoutBuyer, connected.stripe_account_id, connected.livemode) : null
    const savedCards = await openPaymentIntent(db, stripe, {
      paymentId: previous.id, organizationId: input.organizationId, idempotencyKey: `checkout:${input.organizationId}:${key}`, retry: true, amount: previous.amount, currency: previous.currency,
      connected, methodConfigurationId: frozen.method_configuration_id, surcharge: validatedSurchargeBasisPoints(previous.surcharge_basis_points), description: frozen.title,
      customer, saveCard: false,
    })
    await publishEvent(env, { type: 'payment.checkout_started', organization_id: input.organizationId, payment_id: previous.id, saved_cards_offered: savedCards })
    return handoff
  }
  if (attempt === 1) await input.admitNewPurchase?.()
  const quote = await quoteOrder(db, input.organizationId, { lines: input.lines, delivery: input.delivery })
  if (quote.delivery_method === null) throw new Error('A checkout quote has no delivery')
  if ((input.quote_revision !== undefined || quote.requires_pickup_location) && input.quote_revision !== quote.quote_revision) {
    fail(409, 'ORDER_QUOTE_CHANGED', 'Your order has changed. Review the current price and availability before continuing', 'quote_revision')
  }
  let shipping: OrderSnapshot['shipping'] = null
  if (quote.delivery_method === 'shipping') {
    const delivery = input.delivery as { country: string; shipping_rate_id?: unknown }
    if (shippingDetails!.address.country !== delivery.country.trim().toUpperCase()) fail(400, 'VALIDATION_ERROR', 'The address country must match the country quoted', 'shipping_details.address.country')
    const rate = quote.shipping_rates.find(candidate => candidate.id === delivery.shipping_rate_id)
    if (!rate) fail(409, 'SHIPPING_RATE_UNAVAILABLE', 'Choose one of the shipping rates offered', 'delivery.shipping_rate_id')
    shipping = { rate_id: rate.id, name: rate.name, amount: rate.amount }
  }
  const now = new Date().toISOString()
  const acceptance = await requireStripeCheckoutAcceptance(db, env, input.organizationId, input.seller, checkoutBuyer)
  const { connected, stripe, methodConfigurationId, customer } = acceptance
  if (!connected.stripe_account_id) throw new Error('Checkout has no connected account')
  const total = quote.subtotal + (shipping?.amount ?? 0)
  const id = crypto.randomUUID()
  const spend = voucherHash ? await quoteVoucherSpend(db, { organization_id: input.organizationId, code_hash: voucherHash, product_id: null, location_id: quote.location.id, currency: quote.currency, due_now: total, amount_per_unit: total }) : null
  const returnToken = crypto.randomUUID() + crypto.randomUUID()
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  const handoff: PaymentHandoff = { payment_id: id, pay_path: `/pay/${encodeURIComponent(id)}`, purchase_claim: returnToken, expires_at: expiresAt }
  const title = quote.lines.length === 1 ? quote.lines[0]!.title : `${quote.lines[0]!.title} and ${quote.lines.length - 1} more`
  const orderId = crypto.randomUUID()
  const behaviors = [...new Set(quote.lines.map(line => line.tax_behavior))]
  const order: Omit<OrderSnapshot, 'number'> = {
    id: orderId, location_id: quote.location.id, delivery_method: quote.delivery_method,
    ...(quote.requires_pickup_location || digital ? { quote_revision: quote.quote_revision } : {}),
    ...(recipient ? { voucher_recipient: { ...recipient, eligible_product_id: quote.eligible_product_id ?? null } } : {}),
    lines: quote.lines.map(({ product_id, product_variant_id, title: lineTitle, variant_title, quantity, price_id, unit_amount, amount, tax_code, tax_behavior }) => ({ product_id, product_variant_id, title: lineTitle, variant_title, quantity, price_id, unit_amount, amount, tax_code, tax_behavior })),
    shipping, shipping_details: shippingDetails, guest, note, ship_by: quote.ship_by,
    ...(quote.delivery_method === 'pickup' ? { pickup_address: quote.location.address, pickup_location_title: quote.location.title } : {}),
    ship_dates: quote.ship_dates,
    ship_dues: Object.fromEntries([...new Set(quote.ship_dates.flatMap(line => [line.stock, line.mixed, line.made]).filter((date): date is string => date !== null))]
      .map(date => [date, localDateTimeToInstant(date, '23:59', quote.location.timezone, 'compatible').toISOString()])),
  }
  let voucher = spend
  let voucherTax: VoucherTax | null = null
  // Goods are taxed at an address the order already has, so a voucher that covers them pays their tax from the start.
  const located = spend?.covered_amount === total && acceptance.automaticTax ? orderTaxLocation(order) : null
  if (spend && located) {
    voucherTax = voucherTaxFrom(await calculatePurchaseTax(stripe, connected.stripe_account_id, { currency: quote.currency, located, ...orderTaxLines(order, id) }),
      { stripe_account_id: connected.stripe_account_id, livemode: connected.livemode })
    voucher = spendOnTax(spend, voucherTax)
  }
  const amount = voucherCardAmount(total, voucher, voucherTax)
  if (voucher) requireCardRemainder(amount, quote.currency)
  const purchase = {
    title, tax_code: null, quantity: 1, price: { unit_amount: total, currency: quote.currency, tax_behavior: behaviors.length === 1 ? behaviors[0] : 'unspecified' },
    automatic_tax: acceptance.automaticTax, method_configuration_id: methodConfigurationId, request_fingerprint: fingerprint,
    fee_mode: connected.fee_mode, fee_terms_version: connected.fee_terms_version, billing_fx: connected.fee_mode === 'separate' ? await quotePaymentsBillingFx(stripe, quote.currency) : undefined, product_id: quote.lines[0]!.product_id, order,
    ...(voucher ? { voucher } : {}), ...(voucherTax ? { voucher_tax: voucherTax } : {}),
  }
  const origin = conversionOriginSnapshotQuery(input.organizationId, input.origin)
  const number = `(SELECT COALESCE(MAX(number), 1000) + 1 FROM orders WHERE organization_id = ?)`
  const queries: BatchQuery[] = [
    { query: `INSERT INTO orders (id, organization_id, number, buyer_user_id, location_id, status, delivery_method, shipping_details, shipping_rate_name, shipping_amount, currency, subtotal_amount, ship_by, created_at, updated_at)
        VALUES (?, ?, ${number}, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [orderId, input.organizationId, input.organizationId, input.buyerUserId, quote.location.id, quote.delivery_method, shippingDetails ? JSON.stringify(shippingDetails) : null,
        shipping?.name ?? null, shipping?.amount ?? 0, quote.currency, quote.subtotal, quote.ship_by, now, now] },
    ...quote.lines.map((line, index) => ({
      query: `INSERT INTO order_lines (id, organization_id, order_id, product_id, product_variant_id, title, variant_title, sku, quantity, unit_amount, made_to_order_quantity, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      // The quoted allocation, which settlement compares the stock it finds against.
      params: [crypto.randomUUID(), input.organizationId, orderId, line.product_id, line.product_variant_id, line.title, line.variant_title, line.sku, line.quantity, line.unit_amount, line.made_to_order_quantity, index],
    })),
    { query: `INSERT INTO payments (id, organization_id, buyer_user_id, stripe_account_id, livemode, subject_type, subject_id, location_id, currency, amount, price_snapshot_json,
        idempotency_key, checkout_expires_at, return_token, return_token_hash, return_expires_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'order', ?, ?, ?, ?, json_set(?, '$.checkout_origin', json((${origin.query})), '$.order.number', (SELECT number FROM orders WHERE id = ?)), ?, ?, ?, ?, ?, ?, ?)`,
      params: [id, input.organizationId, input.buyerUserId, connected.stripe_account_id, Number(connected.livemode), orderId, quote.location.id, quote.currency, amount,
        JSON.stringify(purchase), ...(origin.params ?? []), orderId, `checkout:${input.organizationId}:${key}`, expiresAt, returnToken, await tokenHash(returnToken),
        new Date(Date.now() + 86_400_000).toISOString(), now, now] },
    ...(voucher ? redeemVoucherQueries(input.organizationId, voucher, quote.currency, now, { payment_id: id, tax: voucherTax, card: amount }) : []),
  ]
  try { await executeBatch(db, queries, { operation: 'Save order checkout' }) }
  catch (error) {
    if (await readCheckoutAttempt(db, input.organizationId, key)) return createOrderCheckout(db, env, input, attempt)
    if (voucherWriteRefused(error)) voucherUnavailable()
    // Two buyers took the same next order number; the later one takes the one after it.
    if (attempt < 3 && error instanceof Error && /orders\.organization_id, orders\.number|orders_org_number_unique/u.test(error.message + String((error as { cause?: unknown }).cause ?? ''))) return createOrderCheckout(db, env, input, attempt + 1)
    throw error
  }
  const savedCards = amount === 0 ? 0 : await openPaymentIntent(db, stripe, {
    paymentId: id, organizationId: input.organizationId, idempotencyKey: `checkout:${input.organizationId}:${key}`, retry: false, amount, currency: quote.currency,
    connected, methodConfigurationId, surcharge: acceptance.surchargeBasisPoints, description: title, customer, saveCard: false,
  })
  await publishEvent(env, { type: 'payment.checkout_started', organization_id: input.organizationId, payment_id: id, saved_cards_offered: savedCards })
  return handoff
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

export class OrderStockUnavailableError extends Error {
  constructor() { super('An item in the order sold out while it was being paid for'); this.name = 'OrderStockUnavailableError' }
}

/** The order's opening line in its conversation, as a booking's opens with what was booked. */
export function orderOpening(order: OrderSnapshot): string {
  const items = order.lines.map(line => `${line.title}${line.variant_title ? ` (${line.variant_title})` : ''} × ${line.quantity}`).join(', ')
  if (order.delivery_method === 'email') return `Order #${order.number}: ${items}. Gift voucher by email.`
  return `Order #${order.number}: ${items}. ${order.delivery_method === 'pickup' ? 'Pickup' : `Ship to ${order.shipping_details ? shippingAddressLines(order.shipping_details).slice(1).join(', ') : ''}`}`.trim()
}

/**
 * Pays the order: its status, its conversation with the buyer, its stock and
 * its fulfilment task, with the capture queries when Stripe has already
 * captured. A deny-policy variant whose stock ran out refuses the batch.
 */
export async function saveCheckoutOrder(db: DbClient, payment: Payment, snapshot: Record<string, unknown>, paidAt: string, following: BatchQuery[] = []) {
  const order = orderSnapshotOf(snapshot)
  if (!order || payment.subject_type !== 'order' || payment.subject_id !== order.id) throw new Error('Order payment has no frozen order')
  const conversationId = crypto.randomUUID()
  // The conversation is written only while the order is still unpaid, and the order then names it.
  const pending = { query: "SELECT 1 FROM orders WHERE organization_id = ? AND id = ? AND status = 'pending'", params: [payment.organization_id, order.id] }
  const stockQueries: BatchQuery[] = []
  for (const line of order.lines) {
    if (order.delivery_method === 'email') stockQueries.push(assertBookingBatchWrite({
      query: `EXISTS (SELECT 1 FROM product_variants v
        JOIN products p ON p.organization_id=v.organization_id AND p.id=v.product_id
        JOIN product_publications pub ON pub.organization_id=p.organization_id AND pub.product_id=p.id
        JOIN product_locations pl ON pl.organization_id=p.organization_id AND pl.product_id=p.id
        JOIN business_locations loc ON loc.organization_id=pl.organization_id AND loc.id=pl.location_id
        WHERE v.organization_id=? AND v.id=? AND v.active=1 AND p.active=1 AND pub.published=1
          AND pl.location_id=? AND pl.active=1 AND pl.published=1 AND loc.status='active')`,
      params: [payment.organization_id, line.product_variant_id, order.location_id],
    }))
    const variant = `(SELECT inventory_tracked FROM product_variants WHERE organization_id = ? AND id = ?)`
    const available = `COALESCE((SELECT available FROM inventory_levels WHERE product_variant_id = ? AND location_id = ?), 0)`
    stockQueries.push(
      // Stock counts units on hand: the line takes what there is and the rest is made to order, never a negative count.
      // What is taken is recorded on the line, so a cancellation gives back exactly that even if tracking changes later.
      { query: `UPDATE order_lines SET made_to_order_quantity = CASE WHEN ${variant} = 1 THEN MAX(quantity - ${available}, 0) ELSE 0 END,
            stock_taken = CASE WHEN ${variant} = 1 THEN MIN(quantity, ${available}) ELSE 0 END
          WHERE organization_id = ? AND order_id = ? AND product_variant_id = ?`,
        params: [payment.organization_id, line.product_variant_id, line.product_variant_id, order.location_id, payment.organization_id, line.product_variant_id, line.product_variant_id, order.location_id, payment.organization_id, order.id, line.product_variant_id] },
      assertBookingBatchWrite({ query: `NOT EXISTS (SELECT 1 FROM order_lines l JOIN product_variants v ON v.organization_id = l.organization_id AND v.id = l.product_variant_id
          WHERE l.organization_id = ? AND l.order_id = ? AND l.product_variant_id = ? AND l.made_to_order_quantity > 0 AND (v.inventory_policy = 'deny' OR ? = 'email'))`,
        params: [payment.organization_id, order.id, line.product_variant_id, order.delivery_method] }),
      { query: `UPDATE inventory_levels SET available = available - (SELECT SUM(l.stock_taken) FROM order_lines l WHERE l.organization_id = inventory_levels.organization_id AND l.order_id = ? AND l.product_variant_id = inventory_levels.product_variant_id),
            updated_at = ?, updated_by = ?
          WHERE organization_id = ? AND product_variant_id = ? AND location_id = ?
            AND (SELECT SUM(l.stock_taken) FROM order_lines l WHERE l.organization_id = inventory_levels.organization_id AND l.order_id = ? AND l.product_variant_id = inventory_levels.product_variant_id) > 0`,
        params: [order.id, paidAt, `order:${order.id}`, payment.organization_id, line.product_variant_id, order.location_id, order.id] },
    )
  }
  const queries: BatchQuery[] = [
    ...requestInsertQueries({
      id: conversationId, kind: 'contact', organization_id: payment.organization_id, location_id: order.location_id, booking_id: null, user_id: payment.buyer_user_id, created_at: paidAt,
      payload: { guest: order.guest, subject: `Order #${order.number}`, consent_at: null, ip_hash: null, source: 'order', answers: [] },
    }, pending, { opening: orderOpening(order), note: order.note }),
    { query: `UPDATE orders SET status = 'paid', paid_at = ?, conversation_id = ?, buyer_user_id = COALESCE(buyer_user_id, ?), updated_at = ?
        WHERE organization_id = ? AND id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM conversations WHERE id = ?)`,
      params: [paidAt, conversationId, payment.buyer_user_id, paidAt, payment.organization_id, order.id, conversationId] },
    assertBookingBatchWrite({ query: 'changes() = 1', params: [] }),
    ...stockQueries,
    // Dated by what settlement took: each line's date for all-stock, mixed or all-made, and the order ships on the latest (none if a time is unknown).
    { query: `UPDATE orders SET ship_by = (SELECT CASE WHEN SUM(c.chosen IS NULL) > 0 THEN NULL ELSE MAX(c.chosen) END FROM (
          SELECT CASE WHEN l.made_to_order_quantity = 0 THEN json_extract(j.value, '$.stock') WHEN l.made_to_order_quantity = l.quantity THEN json_extract(j.value, '$.made') ELSE json_extract(j.value, '$.mixed') END AS chosen
          FROM order_lines l JOIN json_each(?) j ON json_extract(j.value, '$.product_variant_id') = l.product_variant_id
          WHERE l.organization_id = orders.organization_id AND l.order_id = orders.id) c)
        WHERE organization_id = ? AND id = ?`,
      params: [JSON.stringify(order.ship_dates), payment.organization_id, order.id] },
    { query: `INSERT INTO tasks (id, organization_id, kind, subject_type, subject_id, location_id, assigned_member_id, due_at, timezone, status, dedupe_key, version, created_at, updated_at)
        SELECT ?, o.organization_id, 'order_fulfillment', 'order', o.id, o.location_id, ${jobAssigneeSql('o.organization_id', 'NULL')}, json_extract(?, '$."' || o.ship_by || '"'), l.timezone, 'open', ?, 1, ?, ?
        FROM orders o JOIN business_locations l ON l.organization_id = o.organization_id AND l.id = o.location_id
        WHERE o.organization_id = ? AND o.id = ? AND o.status = 'paid' AND o.delivery_method <> 'email' ON CONFLICT (dedupe_key) DO NOTHING`,
      params: [crypto.randomUUID(), JSON.stringify(order.ship_dues), `order_fulfillment:${order.id}`, paidAt, paidAt, payment.organization_id, order.id] },
    ...(snapshot.voucher ? settleVoucherQueries(payment, { order_id: order.id }, snapshot.voucher as VoucherSpend) : []),
    ...following,
  ]
  try { return await executeBatch(db, queries, { operation: 'Pay order' }) }
  catch (error) {
    if (error instanceof Error && /BOOKING_WRITE_REFUSED/.test(error.message)) {
      const current = await queryFirst<{ status: string }>(db, 'SELECT status FROM orders WHERE organization_id = ? AND id = ?', [payment.organization_id, order.id])
      if (current?.status === 'paid') return null
      throw new OrderStockUnavailableError()
    }
    throw error
  }
}

/**
 * Undoes an order marked paid on authorization whose payment then failed or
 * was cancelled before capture: its stock returns to the location, the order
 * is cancelled and its fulfilment task closes, in one batch.
 */
export function cancelUncapturedOrderQueries(payment: Pick<Payment, 'id' | 'organization_id' | 'subject_id'>, now: string): BatchQuery[] {
  const uncaptured = `EXISTS (SELECT 1 FROM orders o JOIN payments p ON p.id = ? AND p.subject_type = 'order' AND p.subject_id = o.id AND p.captured_amount = 0
    WHERE o.organization_id = ? AND o.id = ? AND o.status = 'paid')`
  return [
    returnOrderStockQuery(payment, now, { query: uncaptured, params: [payment.id, payment.organization_id, payment.subject_id] }),
    { query: `UPDATE orders SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE organization_id = ? AND id = ? AND status = 'paid'
        AND EXISTS (SELECT 1 FROM payments p WHERE p.id = ? AND p.captured_amount = 0)`,
      params: [now, now, payment.organization_id, payment.subject_id, payment.id] },
    publicResourceCacheInvalidationQuery(payment.organization_id, 'order-stock-returned', { query: 'changes() = 1', params: [] }),
    { query: `UPDATE tasks SET status = 'cancelled', closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ? WHERE dedupe_key = ? AND status = 'open'
        AND EXISTS (SELECT 1 FROM orders WHERE organization_id = ? AND id = ? AND status = 'cancelled')`,
      params: [now, now, `order_fulfillment:${payment.subject_id}`, payment.organization_id, payment.subject_id] },
    returnOrderVoucherQuery(payment, now),
    // Last: whether the order now stands cancelled with nothing captured, so a retry after the commit still announces it.
    { query: `SELECT 1 AS cancelled FROM orders o JOIN payments p ON p.id = ? AND p.captured_amount = 0 WHERE o.organization_id = ? AND o.id = ? AND o.status = 'cancelled'`,
      params: [payment.id, payment.organization_id, payment.subject_id] },
  ]
}

/** A cancelled order gives its voucher back what it paid. */
const returnOrderVoucherQuery = (payment: Pick<Payment, 'organization_id' | 'subject_id'>, now: string) =>
  returnVoucherQuery(payment.organization_id, { order_id: payment.subject_id! }, now, { query: "EXISTS (SELECT 1 FROM orders WHERE organization_id=? AND id=? AND status='cancelled' AND cancelled_at=?)", params: [payment.organization_id, payment.subject_id, now] })

/**
 * Cancels an unshipped order whose capture is refunded in full, as Shopify's
 * is: its stock comes back, it is cancelled, its ship task closes. Run where
 * the refund is recorded and where the capture is, whichever lands second.
 * The last query reads whether the order stands cancelled by a full refund,
 * so a retry after the commit still announces it.
 */
export function cancelRefundedOrderQueries(payment: Pick<Payment, 'id' | 'organization_id' | 'subject_id'>, now: string): BatchQuery[] {
  const refunded = `EXISTS (SELECT 1 FROM orders o JOIN payments p ON p.id = ? AND p.captured_amount > 0 AND p.refunded_amount = p.captured_amount
    WHERE o.organization_id = ? AND o.id = ? AND o.status = 'paid' AND o.fulfilled_at IS NULL AND o.delivery_method <> 'email')`
  const scope = [payment.id, payment.organization_id, payment.subject_id]
  return [
    returnOrderStockQuery(payment, now, { query: refunded, params: scope }),
    { query: `UPDATE orders SET status = 'cancelled', cancelled_at = ?, updated_at = ? WHERE organization_id = ? AND id = ? AND ${refunded}`, params: [now, now, payment.organization_id, payment.subject_id, ...scope] },
    publicResourceCacheInvalidationQuery(payment.organization_id, 'order-stock-returned', { query: 'changes() = 1', params: [] }),
    { query: `UPDATE tasks SET status = 'cancelled', closed_at = ?, closed_by_user_id = NULL, version = version + 1, updated_at = ? WHERE dedupe_key = ? AND status = 'open'
        AND EXISTS (SELECT 1 FROM orders WHERE organization_id = ? AND id = ? AND status = 'cancelled')`,
      params: [now, now, `order_fulfillment:${payment.subject_id}`, payment.organization_id, payment.subject_id] },
    // A fulfilled order stands, but a full refund gives back everything that paid for it.
    returnVoucherQuery(payment.organization_id, { order_id: payment.subject_id! }, now, { query: `EXISTS (SELECT 1 FROM orders o JOIN payments p ON p.id=? AND p.captured_amount>0 AND p.refunded_amount=p.captured_amount
      WHERE o.organization_id=? AND o.id=? AND (o.status='cancelled' OR o.fulfilled_at IS NOT NULL))`, params: scope }),
    { query: `SELECT 1 AS cancelled FROM orders o JOIN payments p ON p.id = ? AND p.captured_amount > 0 AND p.refunded_amount = p.captured_amount
        WHERE o.organization_id = ? AND o.id = ? AND o.status = 'cancelled'`, params: scope },
  ]
}

/**
 * Gives a cancelled order's stock back to its location: exactly what its
 * payment took (order_lines.stock_taken), while `when` still holds — the same
 * condition that cancels the order, written before it in the batch.
 */
export function returnOrderStockQuery(payment: Pick<Payment, 'organization_id' | 'subject_id'>, now: string, when: { query: string; params: unknown[] }): BatchQuery {
  return { query: `UPDATE inventory_levels SET available = available + (SELECT SUM(l.stock_taken) FROM order_lines l WHERE l.organization_id = inventory_levels.organization_id AND l.order_id = ? AND l.product_variant_id = inventory_levels.product_variant_id),
      updated_at = ?, updated_by = ?
    WHERE organization_id = ? AND location_id = (SELECT location_id FROM orders WHERE organization_id = ? AND id = ?)
      AND product_variant_id IN (SELECT product_variant_id FROM order_lines WHERE organization_id = ? AND order_id = ? AND stock_taken > 0) AND ${when.query}`,
    params: [payment.subject_id, now, `order:${payment.subject_id}`, payment.organization_id, payment.organization_id, payment.subject_id, payment.organization_id, payment.subject_id, ...when.params] }
}

/** Releases an order whose payment never completed. */
export function releaseOrderQuery(payment: Pick<Payment, 'organization_id' | 'subject_id'>): BatchQuery {
  return { query: "UPDATE orders SET status = 'released', updated_at = ? WHERE organization_id = ? AND id = ? AND status = 'pending'", params: [new Date().toISOString(), payment.organization_id, payment.subject_id] }
}

// ---------------------------------------------------------------------------
// Reading and fulfilling
// ---------------------------------------------------------------------------

export interface OrderLineRow { id: string; product_id: string; product_variant_id: string; title: string; variant_title: string | null; sku: string | null; quantity: number; unit_amount: number; made_to_order_quantity: number; stock_taken: number }
export interface OrderRecord {
  id: string; organization_id: string; organization_name: string | null; number: number; status: string; conversation_id: string | null; location_id: string; location_title: string
  /** The location's own clock. */
  timezone: string
  /** Where a pickup is collected, as the buyer reads it: the location's stored postal address. */
  location_address: string | null
  delivery_method: DeliveryMethod; shipping_details: ShippingDetails | null; shipping_rate_name: string | null; shipping_amount: number
  currency: string; subtotal_amount: number; ship_by: string | null; carrier: string | null; tracking_number: string | null; tracking_url: string | null
  ready_at: string | null; fulfilled_at: string | null; paid_at: string | null; cancelled_at: string | null; created_at: string
  payment: { id: string; amount: number; captured_amount: number; refunded_amount: number; tax_amount: number; surcharge_amount: number; receipt_url: string | null } | null
  gift_voucher: OrderVoucher | null
  guest: { name: string | null; email: string | null; phone: string | null } | null
  lines: OrderLineRow[]
}

/** A merchant can see the payment totals needed for fulfillment. The receipt opens payment details. */
export async function orderReceiptAccess(member: Pick<ResolvedMembership, 'organizationId' | 'role'>) {
  const canReadPayment = await roleAllows({ ...member, permissions: { payments: ['read'] } })
  return {
    canReadPayment,
    project(order: OrderRecord): OrderRecord {
      if (canReadPayment || order.payment === null) return order
      return { ...order, payment: { ...order.payment, receipt_url: null } }
    },
  }
}

export function orderRecordQuery(organizationId: string | { sql: string }, where: { orderId: string } | { conversationId: string | { sql: string } } | { open: boolean }, physicalOnly = false): BatchQuery {
  const organization = typeof organizationId === 'string' ? { sql: '?', params: [organizationId] } : { sql: organizationId.sql, params: [] }
  const named = 'open' in where ? null : 'orderId' in where ? where.orderId : where.conversationId
  const selected = named === null ? null : typeof named === 'string' ? { sql: '?', params: [named] } : { sql: named.sql, params: [] }
  return { query: `SELECT o.*, l.title AS location_title, l.timezone, l.address AS location_address, (SELECT name FROM organization WHERE id = o.organization_id) AS organization_name,
      (SELECT json_object('id', p.id, 'amount', p.amount, 'captured_amount', p.captured_amount, 'refunded_amount', p.refunded_amount, 'tax_amount', p.tax_amount,
        'surcharge_amount', p.surcharge_amount, 'receipt_url', p.receipt_url) FROM payments p WHERE p.organization_id = o.organization_id AND p.subject_type = 'order' AND p.subject_id = o.id) AS payment,
      ${orderVoucherSql('o')} AS gift_voucher,
      (SELECT json_extract(c.payload_json, '$.guest') FROM conversations c WHERE c.organization_id = o.organization_id AND c.id = o.conversation_id) AS guest,
      (SELECT json_group_array(json_object('id', x.id, 'product_id', x.product_id, 'product_variant_id', x.product_variant_id, 'title', x.title, 'variant_title', x.variant_title,
        'sku', x.sku, 'quantity', x.quantity, 'unit_amount', x.unit_amount, 'made_to_order_quantity', x.made_to_order_quantity, 'stock_taken', x.stock_taken))
        FROM (SELECT * FROM order_lines WHERE organization_id = o.organization_id AND order_id = o.id ORDER BY sort_order) x) AS lines
    FROM orders o JOIN business_locations l ON l.organization_id = o.organization_id AND l.id = o.location_id
    WHERE o.organization_id = ${organization.sql} ${physicalOnly ? "AND o.delivery_method <> 'email'" : ''} AND ${'open' in where
      ? `o.status IN ('paid', 'cancelled')${where.open ? " AND o.status = 'paid' AND o.fulfilled_at IS NULL" : ''} ORDER BY o.created_at DESC LIMIT 200`
      : `${'orderId' in where ? 'o.id' : 'o.conversation_id'} = ${selected!.sql}`}`,
  params: [...organization.params, ...selected?.params ?? []] }
}

export function orderRecordFromRow(row: unknown): OrderRecord | null {
  if (!isRecord(row)) return null
  const json = (value: unknown) => typeof value === 'string' ? JSON.parse(value) as unknown : null
  return { ...(row as unknown as OrderRecord), location_address: postalAddressText(stripeAddress(typeof row.location_address === 'string' ? row.location_address : null)), shipping_details: json(row.shipping_details) as ShippingDetails | null,
    payment: json(row.payment) as OrderRecord['payment'], gift_voucher: json(row.gift_voucher) as OrderRecord['gift_voucher'], guest: json(row.guest) as OrderRecord['guest'], lines: (json(row.lines) ?? []) as OrderLineRow[] }
}

export async function readOrder(db: DbClient, organizationId: string, where: { orderId: string } | { conversationId: string }): Promise<OrderRecord | null> {
  const plan = orderRecordQuery(organizationId, where)
  return orderRecordFromRow(await queryFirst(db, plan.query, plan.params))
}

/** Money still pays for the order: a card's capture, or the voucher that paid it whole. */
const paidFor = () => `EXISTS (SELECT 1 FROM payments p WHERE p.organization_id = orders.organization_id
  AND p.subject_type = 'order' AND p.subject_id = orders.id AND (p.captured_amount > p.refunded_amount OR ${voucherPaidSql('p')}))`

function fulfillmentRefusal(order: OrderRecord): { code: string; message: string } | null {
  if (order.status !== 'paid') return { code: 'ORDER_NOT_PAID', message: 'Only a paid order can be fulfilled' }
  const voucherPaid = order.payment?.amount === 0
  if (!order.payment || (!voucherPaid && order.payment.captured_amount <= 0)) return { code: 'ORDER_NOT_CAPTURED', message: 'This order’s payment has not been collected yet' }
  if (!voucherPaid && order.payment.refunded_amount >= order.payment.captured_amount) return { code: 'ORDER_REFUNDED', message: 'This order was refunded in full' }
  if (order.delivery_method === 'email') return { code: 'ORDER_EMAIL_DELIVERY', message: 'Gift vouchers are sent by email' }
  if (order.fulfilled_at) return { code: 'ORDER_FULFILLED', message: 'This order is already fulfilled' }
  return null
}

function requireFulfillableOrder(order: OrderRecord | null): asserts order is OrderRecord & { conversation_id: string } {
  if (!order) fail(404, 'ORDER_NOT_FOUND', 'Order not found')
  const refusal = fulfillmentRefusal(order)
  if (refusal) fail(409, refusal.code, refusal.message)
  if (!order.conversation_id) throw new Error('Paid order has no conversation')
}

export function orderActionCapabilities(order: OrderRecord | null, canUpdate: boolean) {
  const actionable = canUpdate && order !== null && fulfillmentRefusal(order) === null
  const canMarkReady = actionable && order.delivery_method === 'pickup' && order.ready_at === null
  // A card payment's full refund cancels its order; an order a voucher paid whole has no refund to send, so it is cancelled itself.
  return { can_mark_order_ready: canMarkReady, can_fulfill_order: actionable && !canMarkReady, can_cancel_order: actionable && order.payment?.amount === 0,
    // Once it has shipped or been collected the order stands, and only what the voucher paid goes back, as a card's refund would.
    can_return_voucher: canUpdate && order !== null && voucherReturnable(order) }
}

const voucherReturnable = (order: OrderRecord) => order.status === 'paid' && order.fulfilled_at !== null && order.payment?.amount === 0 && order.gift_voucher !== null && order.gift_voucher.refunded === 0

/** Gives an order's voucher back what it paid: an unfulfilled order is cancelled and its stock comes back, a fulfilled one stands. */
export async function cancelVoucherOrder(db: DbClient, env: CloudflareEnv, input: { organizationId: string; orderId: string; actorId: string }): Promise<OrderRecord> {
  const order = await readOrder(db, input.organizationId, { orderId: input.orderId })
  if (order?.status === 'cancelled') fail(409, 'ORDER_CANCELLED', 'This order is already cancelled')
  if (order?.fulfilled_at && order.gift_voucher?.refunded) fail(409, 'GIFT_VOUCHER_RETURNED', 'The gift voucher already has its value back')
  if (order && voucherReturnable(order)) {
    if (!order.conversation_id) throw new Error('Paid order has no conversation')
    const now = new Date().toISOString()
    const message = messageQueries({
      conversationId: order.conversation_id, authorKind: 'member', authorUserId: input.actorId, channel: 'web',
      body: `${formatMinorAmount(order.gift_voucher!.paid, order.currency as never, 'en')} for order #${order.number} was returned to your gift voucher.`,
      eventName: MEMBER_REPLY_EVENT, dedupeKey: `order:${order.id}:voucher-returned`, occurredAt: now, guard: { sql: 'changes() = 1', params: [] },
    })
    await executeBatch(db, [returnVoucherQuery(input.organizationId, { order_id: order.id }, now, {
      query: "EXISTS (SELECT 1 FROM orders WHERE organization_id=? AND id=? AND status='paid' AND fulfilled_at IS NOT NULL)", params: [input.organizationId, order.id],
    }), ...message.queries], { operation: 'Return fulfilled order to its voucher' })
    const returned = await readOrder(db, input.organizationId, { orderId: order.id })
    if (!returned?.gift_voucher?.refunded) throw new Error('The voucher return was not read back')
    return returned
  }
  requireFulfillableOrder(order)
  if (order.payment!.amount !== 0) fail(409, 'ORDER_PAID_BY_CARD', 'Refund this order’s payment to cancel it')
  const payment = { id: order.payment!.id, organization_id: input.organizationId, subject_id: order.id }
  try {
    await executeBatch(db, [
      assertBookingBatchWrite({ query: `EXISTS (SELECT 1 FROM orders WHERE organization_id = ? AND id = ? AND status = 'paid' AND fulfilled_at IS NULL AND ${paidFor()})`, params: [input.organizationId, order.id] }),
      ...cancelUncapturedOrderQueries(payment, new Date().toISOString()),
    ], { operation: 'Cancel voucher order' })
  } catch (error) {
    if (!bookingBatchWriteRefused(error)) throw error
    requireFulfillableOrder(await readOrder(db, input.organizationId, { orderId: order.id }))
    throw error
  }
  await publishEvent(env, { type: 'order.cancelled', organization_id: input.organizationId, order_id: order.id })
  const saved = await readOrder(db, input.organizationId, { orderId: order.id })
  if (saved?.status !== 'cancelled') throw new Error('Cancelled order was not read back')
  return saved
}

/** Records that pickup can start and tells the buyer in the order's conversation. */
export async function markOrderReady(db: DbClient, input: { organizationId: string; orderId: string; actorId: string }): Promise<OrderRecord> {
  const order = await readOrder(db, input.organizationId, { orderId: input.orderId })
  requireFulfillableOrder(order)
  if (order.delivery_method !== 'pickup') fail(409, 'ORDER_NOT_PICKUP', 'Only a pickup order can be marked ready for pickup')
  if (order.ready_at) return order

  const now = new Date().toISOString()
  const message = messageQueries({
    conversationId: order.conversation_id, authorKind: 'member', authorUserId: input.actorId, channel: 'web',
    body: `Order #${order.number} is ready for pickup at ${order.location_title}.`, eventName: MEMBER_REPLY_EVENT, dedupeKey: `order:${order.id}:ready`, occurredAt: now,
    guard: { sql: 'changes() = 1', params: [] },
  })
  const results = await executeBatch(db, [
    { query: `UPDATE orders SET ready_at = ?, updated_at = ? WHERE organization_id = ? AND id = ?
        AND delivery_method = 'pickup' AND status = 'paid' AND fulfilled_at IS NULL AND ready_at IS NULL AND ${paidFor()}`,
      params: [now, now, input.organizationId, order.id] },
    ...message.queries,
    orderRecordQuery(input.organizationId, { orderId: order.id }),
  ], { operation: 'Mark order ready for pickup' })
  const saved = orderRecordFromRow(results.at(-1)?.results[0])
  requireFulfillableOrder(saved)
  if (!saved.ready_at) throw new Error('Pickup readiness was not recorded')
  return saved
}

/**
 * Marks a paid order shipped (with its carrier and tracking) or collected,
 * closes its fulfilment task, and tells the buyer in the order's conversation.
 */
export async function fulfillOrder(db: DbClient, env: CloudflareEnv, input: { organizationId: string; orderId: string; actorId: string; carrier: unknown; tracking_number: unknown; tracking_url: unknown }): Promise<OrderRecord> {
  const order = await readOrder(db, input.organizationId, { orderId: input.orderId })
  requireFulfillableOrder(order)
  const carrier = trimmedText(input.carrier, 'carrier', 100, false)
  const tracking = trimmedText(input.tracking_number, 'tracking_number', 100, false)
  const url = trimmedText(input.tracking_url, 'tracking_url', 500, false)
  // Stored as typed, so it is checked as typed: an https:// link to a host (the URL parser alone also admits "https:host").
  if (url && (!url.startsWith('https://') || !URL.canParse(url) || !new URL(url).hostname)) fail(400, 'VALIDATION_ERROR', 'tracking_url must be an https link', 'tracking_url')
  if (order.delivery_method === 'shipping' && !carrier) fail(400, 'VALIDATION_ERROR', 'carrier is required for a shipped order', 'carrier')
  if ((tracking || url) && order.delivery_method === 'pickup') fail(400, 'VALIDATION_ERROR', 'A collected order has no tracking', 'tracking_number')
  const requestedAt = new Date().toISOString()
  const now = order.ready_at !== null && order.ready_at > requestedAt ? order.ready_at : requestedAt
  const body = order.delivery_method === 'pickup'
    ? `Order #${order.number} was collected.`
    // The link stands alone on the last line: punctuation after a URL becomes part of it in most mail and chat clients.
    : `Order #${order.number} has shipped with ${carrier}.${tracking ? ` Tracking number: ${tracking}.` : ''}${url ? `\nTrack it:\n${url}` : ''}`
  const message = messageQueries({
    conversationId: order.conversation_id, authorKind: 'member', authorUserId: input.actorId, channel: 'web',
    body, eventName: MEMBER_REPLY_EVENT, dedupeKey: `order:${order.id}:fulfilled`, occurredAt: now,
  })
  try {
    await executeBatch(db, [
      { query: `UPDATE orders SET carrier = ?, tracking_number = ?, tracking_url = ?, fulfilled_at = ?, updated_at = ?
        WHERE organization_id = ? AND id = ? AND status = 'paid' AND fulfilled_at IS NULL AND ready_at IS ? AND ${paidFor()}`,
        params: [carrier, tracking, url, now, now, input.organizationId, order.id, order.ready_at] },
      assertBookingBatchWrite({ query: 'changes() = 1', params: [] }),
      { query: `UPDATE tasks SET status = 'done', closed_at = ?, closed_by_user_id = ?, version = version + 1, updated_at = ? WHERE organization_id = ? AND dedupe_key = ? AND status = 'open'`,
        params: [now, input.actorId, now, input.organizationId, `order_fulfillment:${order.id}`] },
      ...message.queries,
    ], { operation: 'Fulfill order' })
  } catch (error) {
    if (!bookingBatchWriteRefused(error)) throw error
    const current = await readOrder(db, input.organizationId, { orderId: order.id })
    requireFulfillableOrder(current)
    if (order.ready_at === null && current.ready_at !== null) return fulfillOrder(db, env, input)
    throw error
  }
  try { await publishEvent(env, { type: 'order.fulfilled', organization_id: input.organizationId, order_id: order.id }) }
  catch (error) {
    // The shipment is recorded; only the buyer's email was not queued. Said so, not reported as an unshipped order.
    throw new HTTPError({ statusCode: 502, statusMessage: `Order #${order.number} is marked as ${order.delivery_method === 'pickup' ? 'collected' : 'shipped'}, but the buyer's email could not be queued: ${error instanceof Error ? error.message : String(error)}`, data: { code: 'ORDER_FULFILLED_NOTICE_NOT_QUEUED' }, cause: error })
  }
  const saved = await readOrder(db, input.organizationId, { orderId: order.id })
  if (!saved?.fulfilled_at) throw new Error('Fulfilled order was not read back')
  return saved
}

export async function listOrders(db: DbClient, organizationId: string, open = false): Promise<OrderRecord[]> {
  const plan = orderRecordQuery(organizationId, { open })
  return (await queryAll(db, plan.query, plan.params)).map(orderRecordFromRow).filter((order): order is OrderRecord => order !== null)
}

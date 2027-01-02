import { homeListingChannelsSql, listingStatus, PUBLIC_STAY_SQL, type ListingStatus } from '~/server/integrations/channex/listing-status'
import { isLodgingConfirmationMode, stayConfirmationMode, stayRequestRules } from '~/shared/lodging-booking'
import { searchIndexMatch, searchMatchSql } from '~/server/domain/search'
import { changedTaskIds, publishChangedJobs } from '~/server/events'
import { isStayAmenityCodes, NEW_HOME_CANCELLATION_POLICIES, parseStayAmenityAnswers, planStayAmenityAnswers, STAY_ALARM_AMENITIES, STAY_ALARM_DETAIL_KEYS, stayAmenityAvailability, stayCodes, stayCancellationPolicies, stayLongTermCancellationPolicies, stayListingTypes, stayPropertySizeUnits, isStayPropertyType, stayPropertyTypeGroupsOf, type StayCancellationPolicy, type StayLongTermCancellationPolicy, type StayPropertyType, type StayPropertyTypeGroup, type StayListingType, type StayPropertySizeUnit } from '~/shared/stay-listing'
import { getSourceLocale } from '~/server/utils/organization-locales'
import { assertResponsibleMember, ASSIGNED_SERVICE_SQL, assignedOfferingCondition, memberAccessPrincipal, resolveMembership, type OfferingReadScope } from '~/server/utils/member-access'
import { assertPublishedHost } from '~/server/utils/public-provider'
import type { ProductBookingSetupInput } from '~/server/utils/availability'
import type { PaymentBasis } from '~/shared/booking-payment'
import { HTTPError } from 'nitro'
import { BOOKING_HORIZON_DAYS, MAX_STAY_NIGHTS, STAY_REQUEST_EXCEPTION_FIELDS, STAY_WEEKEND_ADJUSTMENT_MIN, STAY_WEEKEND_ADJUSTMENT_MAX, parseStayCalendarRules, StayCalendarRuleError, readStayRestrictedWeekdays, type StayCalendarRules } from '~/shared/bookings'
import { stayWeekendPrice } from '~/shared/prices'
import { ANNOUNCED_PRODUCT_FIELDS } from '~/server/domain/opportunities'
import { bound, combineReadRows, combineReadsOverSet, d1JsonArray, d1JsonValue, executeBatch, MERGED_SET, mergeStatements, presentProductSql, queryAll, queryFirst, tableColumnsSql, withCte, type BatchQuery, type DbClient } from '~/server/db'
import * as schema from '~/server/db/schema'
import { d1JsonStringSet, MAX_D1_BATCH_STATEMENTS } from '~/server/db/d1-limits'
import { resourceLocalizationDeletionQueries } from '~/server/utils/localization'
import { loadPublicSocialMedia, preparePublicSocialMedia } from '~/server/utils/public-social-image'
import { addStayPhotoRoomPlacementsQuery, buildDeleteOwnerPlacementsQuery, buildMediaPlacementReplacementQueries, deleteProductMediaPlacementsQuery, hydrateMediaAssetRefs, groupMediaPlacements, mediaPlacementsQuery, readMediaPlacements, stayAccessibilityEvidenceGuardQueries, stayAccessibilityEvidenceWriteError } from '~/server/utils/media-asset-manager'
import { isStayBedAllocationConflict, prepareArrangeProductPhotos, prepareStayHomeAccessibility, prepareStayPhotoRooms, readProductPhotos, stayBedAllocationGuardQuery } from '~/server/utils/media-placement'
import { parseStaySleepingArrangements, type StayPhotoRoom, type StayPhotoRoomType } from '~/shared/stay-photos'
import { isStayHomeAccessibility, type StayHomeAccessibility, type StayRoomAccessibility } from '~/shared/stay-accessibility'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import { creationDedupeKey, creationRequestHash, isUniqueDedupeConflict, organizationEventQuery, readCreationRecord } from '~/server/utils/organization-events'
import { assertTenantPagePathAvailable, isProductPageConflict, prepareTenantPageCreate, prepareTenantPageDelete, refreshTenantPageCard, preparePublishedProductPage, type TenantPageEditorInput } from '~/server/utils/content/pages'
import { loadOrganizationSite } from '~/server/utils/content/publishing'
import { publishAccessInvalidation, publishBusinessInvalidation, publishStayInvalidation } from '~/server/cloudflare/guest-inbox-events'
import { completeChannelPush, pendingConnectedChannelCalendarQuery, requireChannelPush, type ChannelPushCompletion } from '~/server/integrations/channex/ari'
import type { AirbnbSettingSections, AirbnbUnsynced, pushStayHomeChannel } from '~/server/domain/stays'
import { executeWithinCapacity, liveHomeSql, reportBillingUsage } from '~/server/utils/billing'
import type { SuccessfulChannelPush } from '~/shared/channel-push'
import type { CloudflareEnv } from '~/server/utils/auth'
import { readStripeCheckoutSetup } from '~/server/utils/stripe-connect'
import { checkoutSellerFromRows, checkoutSellerQuery } from '~/server/utils/billing-access'
import { isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import {
  AmbiguousPriceError,
  assertNoConflictingPrices,
  assertPriceShape,
  PRICE_RECURRING_INTERVALS,
  PRICE_TAX_BEHAVIORS,
  PRICE_TYPES,
  selectPrice,
  type Price,
  type PriceInput,
  type PriceSelection,
} from '~/shared/prices'
import { STAY_SETUP_MIN_PHOTOS } from '~/shared/stay-home-setup'
import { platformText } from '~/shared/platform-locales'
import { isMembershipProduct, membershipPrice } from '~/shared/memberships'
import { PRODUCT_KINDS } from '~/shared/product-kinds'
import { VERTICAL_PRODUCT_KINDS } from '~/config/cms-registry'
import { isLegalPractice } from '~/utils/site-routing'
import { normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import { homeMessagesQuery, requireUnusedHomeVariables, type HomeMessageRow } from '~/server/domain/guest-message-variables'
import { allProductDetailFields, assertProductKind, productKindLabels, patchProductDetails, validateProductDetails, validateStayAlarmDetails, ProductDetailError, PRICING_NOTE_HANDLE, type ProductDetailValue, type ProductKind } from '~/shared/product-details'
import { hasSiteProductPage, presentationForProduct, type CatalogCounts } from '~/utils/product-presentation'
import { prepareSlugRenameRedirects, type SlugRenamePair } from '~/server/utils/content/redirects'
import { slugifyTitle } from '~/server/utils/post-slugs'
import { preparePublicTenantOrigin } from '~/server/utils/public-base'
import { FormQuestionDefinitionError, formQuestionsRevision, normalizeFormQuestionsInput, parseStoredFormQuestions } from '~/shared/form-questions'


export function readStayCalendarRules(value: unknown, weekendAdjustment: unknown, confirmationMode: unknown) {
  const rules = stayRequestRules(stayConfirmationMode(confirmationMode), parseStayCalendarRules(value === null ? null : JSON.parse(String(value))))
  if (weekendAdjustment === null) return rules
  if (typeof weekendAdjustment !== 'number') throw new Error('Expected a stored weekend adjustment')
  return parseStayCalendarRules({ ...rules, weekend_adjustment_percent: weekendAdjustment }, weekendAdjustment)
}

/** A stored question collection and the revision a form built from it carries. */
function storedQuestions(value: unknown) {
  const questions = parseStoredFormQuestions(String(value))
  return { questions, questions_revision: formQuestionsRevision(questions) }
}
import type {
  CatalogProduct,
  Collection,
  CreateCollectionInput,
  CreateProductInput,
  Product,
  ProductSource,
  ProductStayConfig,
  StayListingField,
  PublicProduct,
  StaffAssignment,
  ProductVariant,
  ProductVariantInput,
  ProductVariantPatchInput,
  SetCollectionProductsInput,
  UpdateCollectionInput,
  UpdateProductInput,
  ProductVariantGoods,
} from '~/server/types/products'
import { PRODUCT_VARIANT_GOODS_FIELDS, optionValuesMatch, parseOptionValues, parseProductOptions, productOptionsSchema, type InventoryPolicy, type ProductOption } from '~/shared/goods'
import {
  PRODUCT_LIMITS,
  normalizeOptionalProductString,
  requireTrimmedProductString,
  validateProductMarketingFeatures,
  validateProductMetadata,
  validateProductOrderUrl,
  validateProductUnitLabel,
  validateProductVariants,
  validateVariantGoods,
  type NormalizedProductVariant,
} from '~/server/utils/product-validation'
import { notFound } from '~/server/utils/api-response'

/**
 * The canonical catalog write and read path.
 *
 * Products belong to the organization. Where they are published, where they
 * are offered, what they cost, how they are grouped and what they are made of
 * are all relationships, loaded alongside the product and never flattened into
 * it. There is no second catalog for a vertical.
 */

const MAX_SLUG_SUFFIX_ATTEMPTS = 100

/** A stored payment basis; anything else is a corrupt row, never a default. */
function paymentBasis(value: unknown, productId: string): PaymentBasis {
  if (value !== 'per_guest' && value !== 'per_booking') throw new Error(`Product ${productId} has an unknown payment basis`)
  return value
}

/** Coarse publication gate; public catalogue readers also require booking readiness. */
export const PUBLIC_PRODUCT_SQL = `pub.published = 1 AND (p.kind <> 'experience' OR NULLIF(trim(p.order_url), '') IS NOT NULL
  OR EXISTS (SELECT 1 FROM product_booking_configs cfg WHERE cfg.product_id = p.id AND cfg.organization_id = p.organization_id AND cfg.duration_minutes > 0)
  OR (NOT EXISTS (SELECT 1 FROM product_booking_configs cfg WHERE cfg.product_id = p.id AND cfg.organization_id = p.organization_id)
    AND EXISTS (SELECT 1 FROM product_variants v JOIN prices pr ON pr.organization_id = v.organization_id AND pr.product_variant_id = v.id
      WHERE v.organization_id = p.organization_id AND v.product_id = p.id AND v.active = 1 AND pr.active = 1 AND pr.type = 'recurring')))`

/** Guests book a place to stay on this site and pay in full; it has no external booking link. */
function stayOrderUrl(kind: ProductKind, orderUrl: string | null): string | null {
  if (kind === 'stay' && orderUrl !== null) invalid('A place to stay is booked on this site; it takes no external booking link')
  return orderUrl
}

/** A guest-facing booking names its host: an experience or consultation that books on the site, or a place to stay. */
async function assertHostForPublication(db: DbClient, organizationId: string, product: Pick<Product, 'kind' | 'order_url' | 'booking'> & Pick<PlannedProduct, 'stay'>): Promise<void> {
  if (product.kind === 'stay') return assertPublishedHost(db, organizationId, product.stay)
  if ((product.kind === 'experience' || product.kind === 'service') && product.booking && !product.order_url) return assertPublishedHost(db, organizationId, product.booking)
}

/**
 * A published place to stay is one a guest can find and price: its home and a
 * base nightly price. Paying for it on the site is a separate fact, the
 * business's Payments setup; without it the listing takes enquiries instead,
 * and checkout refuses the stay itself.
 */
async function assertStayBookable(db: DbClient, organizationId: string, product: Pick<Product, 'kind' | 'active'> & { stay: Pick<ProductStayConfig, 'location_id'> | null } & Pick<PlannedProduct, 'variants'>): Promise<void> {
  if (product.kind !== 'stay') return
  const readiness = await stayBookingReadiness(db, organizationId, product, {})
  if (!readiness.ready) throw new HTTPError({ statusCode: 409, statusMessage: 'This place to stay needs a nightly price before guests can see it', data: { code: 'STAY_BOOKING_INCOMPLETE', field: readiness.missing[0], missing: readiness.missing } })
}

/** Airbnb lists no home with fewer photos, so neither does Blawby: the same count and sentence the guided setup's photos step uses. */
function assertStayPhotos(kind: ProductKind, photos: number, locale = 'en'): void {
  if (kind !== 'stay' || photos >= STAY_SETUP_MIN_PHOTOS) return
  throw new HTTPError({ statusCode: 409, statusMessage: platformText(locale, 'cms.stay_setup_photos_detail', { count: STAY_SETUP_MIN_PHOTOS }), data: { code: 'STAY_PHOTOS_REQUIRED', field: 'photos', minimum: STAY_SETUP_MIN_PHOTOS, photos } })
}

/** What a place to stay still needs before guests can see it on the site: its home and a base nightly price. */
async function stayBookingReadiness(db: DbClient, organizationId: string, product: Pick<BookingReadinessProduct, 'active' | 'stay' | 'variants'>, options: { requireActive?: boolean; currency?: CurrencyCode }): Promise<{ ready: boolean; missing: string[] }> {
  const missing: string[] = []
  if (options.requireActive && !product.active) missing.push('active')
  if (!product.stay) missing.push('stay')
  const currency = options.currency ?? await organizationDefaultCurrency(db, organizationId)
  const base = currency && product.stay ? product.variants.filter(variant => variant.active).map(variant => selectPrice(variant.prices, { currency, location_id: product.stay!.location_id })).find(Boolean) : undefined
  if (!base) missing.push('variants.prices')
  return { ready: missing.length === 0, missing }
}

type Row = Record<string, unknown>

/** The product as the public site serves it; its booking and stay settings lose who on the team looks after them, and a home whether it is billed. */
export function publicProduct<T extends Product>(product: T): PublicProduct<T> {
  const { booking, stay, ...rest } = product
  const strip = <C extends Record<StaffAssignment, string | null>>(config: C): Omit<C, StaffAssignment> => {
    const { assigned_member_id: _member, ...shown } = config
    return shown
  }
  const publicStay = (config: ProductStayConfig): Omit<ProductStayConfig, StaffAssignment | 'live' | 'internal_name' | 'listing_status'> => {
    const { live: _live, internal_name: _internalName, listing_status: _listingStatus, unit_id: _unitId, ...shown } = strip(config)
    return shown
  }
  return { ...rest, booking: booking ? strip(booking) : null, stay: stay ? publicStay(stay) : null }
}

function invalid(message: string): never {
  throw new HTTPError({ statusCode: 400, statusMessage: message })
}

function slugInUse(slug: string): never {
  const message = `The slug "${slug}" is already in use.`
  throw new HTTPError({ statusCode: 409, statusMessage: message, message, data: { code: 'PRODUCT_SLUG_IN_USE', field: 'slug' } })
}

function conflict(message: string): never {
  throw new HTTPError({ statusCode: 409, statusMessage: message })
}

function parseJsonArray<T>(value: unknown, field: string): T[] {
  if (typeof value !== 'string') throw new Error(`Product ${field} is not stored as JSON`)
  const parsed: unknown = JSON.parse(value)
  if (!Array.isArray(parsed)) throw new Error(`Product ${field} must be a JSON array`)
  return parsed as T[]
}

function parseJsonObject(value: unknown, field: string): Record<string, string> {
  if (typeof value !== 'string') throw new Error(`Product ${field} is not stored as JSON`)
  const parsed: unknown = JSON.parse(value)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`Product ${field} must be a JSON object`)
  return parsed as Record<string, string>
}

export const PRODUCT_COLUMNS = `
  p.id, p.organization_id, p.name, p.slug, p.description, p.active, p.order_url, p.unit_label,
  p.marketing_features, p.metadata, p.tax_code, p.options, p.processing_days, p.made_to_order_days, p.source,
  p.kind, p.details_json, p.created_at, p.updated_at, p.created_by, p.updated_by,
  EXISTS (SELECT 1 FROM media_placements tp WHERE tp.organization_id = p.organization_id AND tp.owner_type = 'product' AND tp.owner_id = p.id AND tp.slot = 'agreement_template' AND tp.status = 'active') AS has_agreement_template
`

function mapProductRow(row: Row): Product {
  return {
    id: String(row.id),
    organization_id: String(row.organization_id),
    name: String(row.name),
    slug: String(row.slug),
    description: String(row.description),
    active: Number(row.active) === 1,
    order_url: row.order_url === null ? null : String(row.order_url),
    unit_label: row.unit_label === null ? null : String(row.unit_label),
    marketing_features: parseJsonArray<string>(row.marketing_features, 'marketing_features'),
    metadata: parseJsonObject(row.metadata, 'metadata'),
    tax_code: row.tax_code === null ? null : String(row.tax_code),
    options: parseProductOptions(String(row.options)),
    processing_days: row.processing_days === null ? null : Number(row.processing_days),
    made_to_order_days: row.made_to_order_days === null ? null : Number(row.made_to_order_days),
    variants: [],
    kind: assertProductKind(row.kind),
    details: validateProductDetails(assertProductKind(row.kind), JSON.parse(String(row.details_json))),
    publications: [],
    locations: [],
    collections: [],
    booking: null,
    stay: null,
    page: null,
    image: null,
    gallery: [],
    agreement: null,
    agreement_template: row.has_agreement_template === 1,
    media: [],
    social_image: null,
    source: String(row.source) as ProductSource,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    created_by: String(row.created_by),
    updated_by: String(row.updated_by),
  }
}

function mapPriceRow(row: Row): Price {
  return {
    id: String(row.id),
    organization_id: String(row.organization_id),
    product_variant_id: String(row.product_variant_id),
    location_id: row.location_id === null ? null : String(row.location_id),
    active: Number(row.active) === 1,
    currency: String(row.currency) as CurrencyCode,
    unit_amount: Number(row.unit_amount),
    type: String(row.type) as Price['type'],
    recurring_interval: row.recurring_interval === null ? null : String(row.recurring_interval) as Price['recurring_interval'],
    recurring_interval_count: row.recurring_interval_count === null ? null : Number(row.recurring_interval_count),
    tax_behavior: String(row.tax_behavior) as Price['tax_behavior'],
    compare_at_unit_amount: row.compare_at_unit_amount === null ? null : Number(row.compare_at_unit_amount),
    valid_from_at: row.valid_from_at === null ? null : String(row.valid_from_at),
    valid_until_at: row.valid_until_at === null ? null : String(row.valid_until_at),
    source: String(row.source),
    created_by: String(row.created_by),
    updated_by: String(row.updated_by),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  }
}

function productPricesQuery(organization: string | { sql: string }, selection: BatchQuery): BatchQuery {
  const org = typeof organization === 'string' ? '?' : organization.sql
  // Variants first, then each one's prices by index. Joined the other way
  // the planner walked every price of the site and re-read the product list
  // for each: 184,000 rows for one 365-dish menu. `+pr.organization_id`
  // keeps it off the (organization, variant) index, which walks a home's
  // dated night prices: 12,852 rows for 59 homes' 61 base prices.
  return { query: `SELECT ${tableColumnsSql(schema.prices, 'pr')} FROM product_variants v
      CROSS JOIN prices pr ON +pr.organization_id = v.organization_id AND pr.product_variant_id = v.id
      WHERE v.organization_id = ${org} AND v.product_id IN (${selection.query}) AND pr.stay_date IS NULL AND pr.weekend = 0
      ORDER BY pr.product_variant_id, pr.valid_from_at, pr.id`,
    params: [...(typeof organization === 'string' ? [organization] : []), ...selection.params ?? []] }
}

const SLOT_BOOKING_COLUMNS = [
  'duration_minutes', 'seating_interval_minutes', 'default_capacity', 'confirmation_mode', 'online_payment_required',
  'held_online', 'scheduling_mode', 'assigned_member_id', 'advance_notice_minutes', 'questions', 'party_size_min',
  'party_size_max', 'minimum_guest_age', 'accessibility_contact_required', 'payment_basis', 'payment_min_party_size',
  'deposit_minor', 'prepayment_minor', 'prepayment_basis', 'prepayment_refundable',
]

/**
 * Load every relationship a Product owns, in one pass per relation.
 *
 * Deliberately not a single join: variants x prices x publications x locations
 * x collections x details multiplies rows, and reconstructing distinct sets
 * from that product is where duplicate and dropped children come from.
 */
function productHydrationQueries(organizationId: string | { sql: string }, selection: BatchQuery): BatchQuery[] {
  const org = typeof organizationId === 'string' ? '?' : organizationId.sql
  const params = [...(typeof organizationId === 'string' ? [organizationId] : []), ...selection.params ?? []]
  return [
    { query: `SELECT id, product_id, name, sku, active, sort_order, ${VARIANT_GOODS_COLUMNS} FROM product_variants
      WHERE organization_id = ${org} AND product_id IN (${selection.query}) ORDER BY sort_order, id`, params },
    productPricesQuery(organizationId, selection),
    { query: `SELECT product_id, organization_id, published FROM product_publications
      WHERE organization_id = ${org} AND product_id IN (${selection.query}) ORDER BY organization_id`, params },
    { query: `SELECT product_id, location_id, active, published FROM product_locations
      WHERE organization_id = ${org} AND product_id IN (${selection.query}) ORDER BY location_id`, params },
    // A session offering's booking; a home's is presented with its stay settings below.
    { query: `SELECT product_id, ${SLOT_BOOKING_COLUMNS.join(', ')} FROM product_booking_configs
      WHERE organization_id = ${org} AND unit = 'slot' AND product_id IN (${selection.query})`, params },
    { query: `SELECT product_id, collection_id, sort_order FROM collection_products
      WHERE organization_id = ${org} AND product_id IN (${selection.query}) ORDER BY collection_id`, params },
    // The page each product owns: the source row that carries its product_id.
    { query: `SELECT product_id, id, path, title FROM content_documents
      WHERE organization_id = ${org} AND row_role = 'root' AND kind = 'page' AND product_id IN (${selection.query})`, params },
    // How a home is booked is its booking configuration, presented here with what the home is.
    { query: `SELECT c.product_id, c.unit_id, c.internal_name, c.location_id, b.check_in_time, b.check_in_end_time, b.check_out_time, b.default_capacity AS max_guests, b.min_nights, b.confirmation_mode, b.calendar_rules, b.weekend_adjustment_percent, b.restricted_checkin_weekdays, b.restricted_checkout_weekdays, c.property_type_group, c.property_type,
        c.listing_type, c.total_floors, c.listing_floor, c.year_built, c.property_size, c.property_size_unit, c.bedrooms, c.beds, c.bathrooms, c.amenities,
        b.cancellation_policy, b.long_term_cancellation_policy, b.non_refundable_option, b.assigned_member_id, b.questions, b.deposit_minor, ${liveHomeSql('p')} AS live,
        ${PUBLIC_STAY_SQL} AS website,
        ${homeListingChannelsSql('c.organization_id', 'c.product_id')} AS listing_channels
      FROM product_stay_configs c CROSS JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
      CROSS JOIN product_booking_configs b ON b.organization_id = c.organization_id AND b.product_id = c.product_id AND b.unit = 'nights'
      WHERE c.organization_id = ${org} AND c.product_id IN (${selection.query})`, params },
    // A tracked variant's stock at each location (Shopify's inventory levels).
    { query: `SELECT l.product_variant_id, l.location_id, l.available FROM inventory_levels l
      JOIN product_variants v ON v.organization_id = l.organization_id AND v.id = l.product_variant_id
      WHERE l.organization_id = ${org} AND v.inventory_tracked = 1 AND v.product_id IN (${selection.query}) ORDER BY l.product_variant_id, l.location_id`, params },
  ]
}

function prepareProductRelations(organization: string | { sql: string }, selection: BatchQuery, kind?: ProductKind) {
  const hydration = productHydrationQueries(organization, selection)
  if (kind && kind !== 'stay') {
    const queries = hydration.filter((_, index) => index !== 7)
    return {
      queries,
      read(products: Product[], rows: D1Result[]) {
        return hydrateProductRows(products, [...rows.slice(0, 7), undefined, rows[7]], new Map(), new Map())
      },
    }
  }
  const stayIds = { query: `SELECT p.id FROM products p WHERE p.kind = 'stay' AND p.id IN (${selection.query})`, params: selection.params }
  const rooms = prepareStayPhotoRooms(organization, stayIds)
  const accessibility = prepareStayHomeAccessibility(organization, stayIds)
  const roomEnd = hydration.length + rooms.queries.length
  return {
    queries: [...hydration, ...rooms.queries, ...accessibility.queries],
    read(products: Product[], rows: D1Result[]) {
      const stays = products.filter(product => product.kind === 'stay').map(product => product.id)
      return hydrateProductRows(products, rows, rooms.read(rows.slice(hydration.length, roomEnd), stays),
        accessibility.read(rows.slice(roomEnd), stays))
    },
  }
}

export function prepareProductRead(organizationId: string | { sql: string }, records: BatchQuery) {
  const relations = prepareProductRelations(organizationId, { query: `SELECT id FROM (${records.query})`, params: records.params })
  return {
    queries: [records, ...relations.queries],
    read: ([products, ...rows]: D1Result[]) => relations.read((products!.results as Row[]).map(mapProductRow), rows),
  }
}

function slotBookingFields(product: Pick<Product, 'id' | 'kind'>, row: Row) {
  const duration = row.duration_minutes === null ? null : Number(row.duration_minutes)
  const seating = row.seating_interval_minutes === null ? null : Number(row.seating_interval_minutes)
  const invalid = (field: string, message: string): never => { throw new HTTPError({ statusCode: 409, message, data: { code: 'INVALID_BOOKING_CONFIG', field: `booking.${field}`, product_id: product.id } }) }
  if (duration !== null && (!Number.isSafeInteger(duration) || duration <= 0) || product.kind === 'table' && duration === null) invalid('duration_minutes', 'The offering needs a valid positive session duration')
  if (seating !== null && (!Number.isSafeInteger(seating) || seating < 5 || seating > 1440 || product.kind !== 'table') || product.kind === 'table' && seating === null) invalid('seating_interval_minutes', 'The table needs a seating interval from 5 to 1440 minutes')
  return {
    duration_minutes: duration,
    seating_interval_minutes: seating,
    online_payment_required: Number(row.online_payment_required) === 1,
    held_online: Number(row.held_online) === 1,
  }
}

function hydrateProductRows(
  products: Product[],
  batched: Array<D1Result | undefined>,
  photoRooms: ReturnType<ReturnType<typeof prepareStayPhotoRooms>['read']>,
  accessibility: ReturnType<ReturnType<typeof prepareStayHomeAccessibility>['read']>,
) {
  const byId = new Map(products.map(product => [product.id, product]))
  const rowsAt = (index: number): Row[] => (batched[index] as { results?: Row[] })?.results ?? []
  const variantRows = rowsAt(0)
  const priceRows = rowsAt(1)
  const publicationRows = rowsAt(2)
  const locationRows = rowsAt(3)
  const bookingRows = rowsAt(4)
  const collectionRows = rowsAt(5)
  const pageRows = rowsAt(6)
  const stockRows = rowsAt(8)
  for (const row of rowsAt(7)) {
    const product = byId.get(String(row.product_id))
    if (product) product.stay = {
      photo_rooms: photoRooms.get(product.id) ?? [],
      accessibility: accessibility.get(product.id)!,
      unit_id: row.unit_id as string | null, internal_name: requireTrimmedProductString(row.internal_name, 'stay.internal_name', PRODUCT_LIMITS.name),
      location_id: String(row.location_id), check_in_time: row.check_in_time === null ? null : String(row.check_in_time),
      check_in_end_time: row.check_in_end_time === null ? null : String(row.check_in_end_time), check_out_time: row.check_out_time === null ? null : String(row.check_out_time),
      max_guests: Number(row.max_guests), confirmation_mode: stayConfirmationMode(row.confirmation_mode), min_nights: Number(row.min_nights), calendar_rules: readStayCalendarRules(row.calendar_rules, row.weekend_adjustment_percent, row.confirmation_mode),
      ...readStayRestrictedWeekdays(row),
      deposit_minor: row.deposit_minor === null ? null : Number(row.deposit_minor),
      ...storedStayListing(row),
      assigned_member_id: row.assigned_member_id === null ? null : String(row.assigned_member_id),
      live: Number(row.live) === 1,
      listing_status: listingStatus(Number(row.website) === 1, row.listing_channels as string | null),
      ...storedQuestions(row.questions),
    }
    if (product?.stay) validateStayAlarmDetails(product.details, product.stay.amenity_answers)
  }
  for (const row of pageRows) {
    const product = byId.get(String(row.product_id))
    if (product) product.page = { id: String(row.id), path: String(row.path), title: String(row.title) }
  }

  // The row's existence is the capability, so a product with no row keeps the
  // null it was mapped with.
  for (const row of bookingRows) {
    const product = byId.get(String(row.product_id))
    if (!product) continue
    product.booking = {
      ...slotBookingFields(product, row),
      default_capacity: row.default_capacity === null ? null : Number(row.default_capacity),
      confirmation_mode: row.confirmation_mode as 'instant' | 'review',
      scheduling_mode: row.scheduling_mode as 'business' | 'provider', assigned_member_id: row.assigned_member_id === null ? null : String(row.assigned_member_id),
      advance_notice_minutes: row.advance_notice_minutes === null ? null : Number(row.advance_notice_minutes),
      party_size_min: row.party_size_min === null ? null : Number(row.party_size_min),
      party_size_max: row.party_size_max === null ? null : Number(row.party_size_max),
      minimum_guest_age: row.minimum_guest_age === null ? null : Number(row.minimum_guest_age),
      accessibility_contact_required: Number(row.accessibility_contact_required) === 1,
      payment_basis: paymentBasis(row.payment_basis, String(row.product_id)),
      payment_min_party_size: row.payment_min_party_size === null ? null : Number(row.payment_min_party_size),
      deposit_minor: row.deposit_minor === null ? null : Number(row.deposit_minor),
      prepayment_minor: row.prepayment_minor === null ? null : Number(row.prepayment_minor),
      prepayment_basis: row.prepayment_basis === null ? null : paymentBasis(row.prepayment_basis, String(row.product_id)),
      prepayment_refundable: row.prepayment_refundable === null ? null : Number(row.prepayment_refundable) === 1,
      ...storedQuestions(row.questions),
    }
  }

  const pricesByVariant = Map.groupBy(priceRows.map(mapPriceRow), price => price.product_variant_id)
  for (const row of variantRows) {
    const variant: ProductVariant = {
      id: String(row.id), product_id: String(row.product_id), name: String(row.name),
      sku: row.sku === null ? null : String(row.sku), active: Number(row.active) === 1,
      sort_order: Number(row.sort_order),
      ...mapVariantGoods(row),
      inventory_levels: stockRows.filter(level => level.product_variant_id === row.id).map(level => ({ location_id: String(level.location_id), available: Number(level.available) })),
      prices: pricesByVariant.get(String(row.id)) ?? [],
    }
    byId.get(String(row.product_id))?.variants.push(variant)
  }

  for (const row of publicationRows) {
    byId.get(String(row.product_id))?.publications.push({ organization_id: String(row.organization_id), published: Number(row.published) === 1 })
  }
  for (const row of locationRows) {
    byId.get(String(row.product_id))?.locations.push({
      location_id: String(row.location_id), active: Number(row.active) === 1, published: Number(row.published) === 1,
    })
  }
  for (const row of collectionRows) {
    byId.get(String(row.product_id))?.collections.push({ collection_id: String(row.collection_id), sort_order: Number(row.sort_order) })
  }

  return products
}

/**
 * Attach media for a specific site.
 *
 * Media placements are site-scoped while the catalog is organization-scoped,
 * so the caller must say which site's imagery it wants. There is no "the
 * product's image" independent of a site, and no default site is assumed.
 */
/** The listing's agreement: its one document placement, named by its file. */
function agreementOf(media: ReadonlyArray<ResolvedMediaAsset & { slot?: string; file_name?: string | null }>): Product['agreement'] {
  const document = media.find(item => item.slot === 'agreement')
  return document ? { ...document, file_name: document.file_name ?? null } : null
}

export async function hydrateProductMedia(db: DbClient, organizationId: string, products: Product[], loaded?: Awaited<ReturnType<typeof loadPublicSocialMedia>>): Promise<Product[]> {
  if (!products.length) return products
  const placements = loaded ?? await loadPublicSocialMedia(db, organizationId, 'product', products.map(product => product.id))
  return products.map((product) => {
    const socialMedia = placements.get(product.id) ?? { media: [], social_image: null }
    return {
      ...product,
      image: socialMedia.media.find(item => item.slot === 'image') ?? null,
      gallery: socialMedia.media.filter(item => item.slot === 'gallery'),
      agreement: agreementOf(socialMedia.media),
      media: socialMedia.media.filter(item => item.slot !== 'agreement'),
      social_image: socialMedia.social_image,
    }
  })
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export function prepareOrganizationProduct(organizationId: string | { sql: string }, productId: string) {
  return prepareProductRead(organizationId, {
    query: `SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql} AND p.id = ? AND ${presentProductSql('p')}`, params: [...(typeof organizationId === 'string' ? [organizationId] : []), productId],
  })
}

export async function getProduct(db: DbClient, organizationId: string, productId: string): Promise<Product> {
  const plan = prepareOrganizationProduct(organizationId, productId)
  const [product] = plan.read(await executeBatch(db, plan.queries, { operation: 'Read product' }))
  return product ?? notFound('Product not found')
}

/** Publication links participate in the caller's product batch. Readiness retains its domain check. */
export function prepareProductPublicPresentation(organization: string | { sql: string }, productId: string) {
  const originPlan = preparePublicTenantOrigin(organization)
  const pagePlan = preparePublishedProductPage(organization, productId)
  return {
    queries: [{
      query: `SELECT p.id FROM products p
        JOIN product_publications pub ON pub.product_id = p.id AND pub.organization_id = p.organization_id
        WHERE p.organization_id = ${typeof organization === 'string' ? '?' : organization.sql} AND p.id = ? AND ${PUBLIC_PRODUCT_SQL}`,
      params: [...(typeof organization === 'string' ? [organization] : []), productId],
    }, ...originPlan.queries, {
      query: `SELECT l.id, l.slug FROM business_locations l
        JOIN product_locations pl ON pl.organization_id = l.organization_id AND pl.location_id = l.id
        JOIN products p ON p.organization_id = pl.organization_id AND p.id = pl.product_id
        WHERE l.organization_id = ${typeof organization === 'string' ? '?' : organization.sql} AND pl.product_id = ? AND p.kind = 'dish' AND l.status = 'active' AND pl.published = 1`,
      params: [...(typeof organization === 'string' ? [organization] : []), productId],
    }, bookingScheduleScopesQuery(organization, { query: 'SELECT ?', params: [productId] }),
    checkoutSellerQuery(typeof organization === 'string' ? { query: '?', params: [organization] } : { query: organization.sql, params: [] }), ...pagePlan.queries],
    async read([published, originRow, locations, schedules, sellerRows, ...pageRows]: D1Result[], db: DbClient, env: CloudflareEnv, product: Product) {
      const organizationId = product.organization_id
      const siteProduct = hasSiteProductPage(product.kind)
      const path = siteProduct ? presentationForProduct(product).productPath('', product.slug) : product.page?.path ?? null
      const seller = checkoutSellerFromRows(sellerRows!.results) ?? notFound('Organization not found')
      let setup: ReturnType<typeof readStripeCheckoutSetup> | undefined
      const booking = {
        env, scheduledScopes: scheduleScopesFromRows(schedules!.results as BookingScheduleScopeRow[]).get(productId) ?? new Set<string | null>(),
        paymentSetup: () => setup ??= readStripeCheckoutSetup(db, organizationId, env, seller),
        currency: needsBookingReadiness(product) ? checkedOrganizationCurrency(organizationId, seller.default_currency) : undefined,
      }
      const readiness = needsBookingReadiness(product) ? await productBookingReadiness(db, organizationId, product, booking) : null
      const page = !siteProduct && product.page ? pagePlan.read(pageRows, organizationId, product.page.path) : null
      const siteOrigin = originPlan.read([originRow!], env)
      const origin = published!.results.length ? siteOrigin : null
      const publicPath = siteProduct ? path && (!readiness || readiness.ready) ? path : null
        : page && page.id === product.page?.id && page.product_id === product.id ? page.path : null
      const publicUrls: Record<string, string> = {}
      if (origin && product.kind === 'dish') for (const location of locations!.results as { id: string; slug: string }[]) {
        publicUrls[location.id] = new URL(presentationForProduct(product).productPath(location.slug, product.slug), origin).toString()
      }
      return { readiness, listing_status: await offeringListingStatus(db, product, seller.status, booking), publicUrl: origin && publicPath ? new URL(publicPath, origin).toString() : null, publicUrls,
        customLinkUrl: product.kind === 'stay' && siteOrigin && path ? new URL(path, siteOrigin).toString() : null }
    },
  }
}

/** Whether a guest books the offering, so what is stored for its booking decides whether they can. */
const needsBookingReadiness = (product: Pick<Product, 'kind' | 'booking'>) => product.kind === 'experience' || product.kind === 'stay' || Boolean(product.booking)

/** An offering is listed when the business's website is live, it is published and, if guests book it, can be booked; a home's status also reads its channels and is stored with it. */
async function offeringListingStatus(db: DbClient, product: Product, status: string, booking: Pick<NonNullable<Parameters<typeof productBookingReadiness>[3]>, 'env' | 'paymentSetup' | 'currency' | 'scheduledScopes'>): Promise<ListingStatus> {
  if (product.stay) return product.stay.listing_status
  const organizationId = product.organization_id
  const published = status === 'active' && product.publications.some(publication => publication.organization_id === organizationId && publication.published)
  return listingStatus(published && (!needsBookingReadiness(product) || (await productBookingReadiness(db, organizationId, product, { ...booking, requireActive: true })).ready), null)
}

/** The listing status of each offering `ids` selects, as statements for the caller's batch. */
export function prepareListingStatuses(organizationId: string | { sql: string }, ids: BatchQuery) {
  const org = typeof organizationId === 'string' ? '?' : organizationId.sql
  const params = typeof organizationId === 'string' ? [organizationId] : []
  return {
    queries: [
      bookingScheduleScopesQuery(organizationId, ids),
      checkoutSellerQuery({ query: org, params }),
    ],
    async read([schedules, sellerRows]: D1Result[], db: DbClient, env: CloudflareEnv, owner: string, products: Product[]): Promise<Map<string, ListingStatus>> {
      if (!products.length) return new Map()
      const seller = checkoutSellerFromRows(sellerRows!.results) ?? notFound('Organization not found')
      const scheduledScopes = scheduleScopesFromRows(schedules!.results as BookingScheduleScopeRow[])
      const currency = products.some(needsBookingReadiness) ? checkedOrganizationCurrency(owner, seller.default_currency) : undefined
      let setup: ReturnType<typeof readStripeCheckoutSetup> | undefined
      const paymentSetup = () => setup ??= readStripeCheckoutSetup(db, owner, env, seller)
      return new Map(await Promise.all(products.map(async product => [product.id, await offeringListingStatus(db, product, seller.status, {
        env, paymentSetup, currency, scheduledScopes: scheduledScopes.get(product.id) ?? new Set(),
      })] as const)))
    },
  }
}

/** Several products by id, in the order asked, as statements for the caller's batch; any one missing is not found. */
export function prepareProductsById(organizationId: string, productIds: readonly string[]) {
  const plan = prepareProductRead(organizationId, {
    query: `SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.organization_id = ? AND p.id IN (SELECT value FROM json_each(?))`, params: [organizationId, d1JsonStringSet(productIds)],
  })
  return {
    queries: plan.queries,
    read(rows: D1Result[]): Product[] {
      const byId = new Map(plan.read(rows).map(product => [product.id, product]))
      return productIds.map(id => byId.get(id) ?? notFound('Product not found'))
    },
  }
}

/** Products' media, booking readiness and public links, as statements for the caller's batch. */
export function prepareProductsPresentation(organizationId: string, productIds: readonly string[]) {
  const media = preparePublicSocialMedia(organizationId, 'product', productIds)
  const routes = productIds.map(id => prepareProductPublicPresentation(organizationId, id))
  return {
    queries: [...media.queries, ...routes.flatMap(route => route.queries)],
    async read(rows: D1Result[], db: DbClient, env: CloudflareEnv, products: Product[]) {
      const hydrated = await hydrateProductMedia(db, organizationId, products, media.read(rows.slice(0, media.queries.length)))
      let at = media.queries.length
      const slices = routes.map(route => rows.slice(at, at += route.queries.length))
      return await Promise.all(hydrated.map(async (product, index) => ({ product, ...await routes[index]!.read(slices[index]!, db, env, product) })))
    },
  }
}

/** The saved routes a guest may open, shared by MCP and both dashboard editor scopes. */
export async function productPublicPresentation(db: DbClient, env: CloudflareEnv, organizationId: string, product: Product) {
  const plan = prepareProductPublicPresentation(organizationId, product.id)
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read product publication and links' }), db, env, product)
}

/**
 * Products a site carries.
 *
 * `publishedOnly` narrows to published rows. There is no fallback to the
 * organization catalog when a site has published nothing: an empty site
 * catalog renders an empty state that says so.
 */
/** Public experiences use the same readiness check as publication, including sold-out sessions. */
async function publicProductWindow(db: DbClient, organizationId: string, products: Product[], window: { limit: number; offset: number } | undefined, env: CloudflareEnv | undefined,
  prepared: { currency: CurrencyCode | null; scheduledScopes: Map<string, Set<string | null>>; seller: () => ReturnType<typeof checkoutSellerFromRows> },
): Promise<Product[]> {
  let setup: ReturnType<typeof readStripeCheckoutSetup> | undefined
  const paymentSetup = () => {
    if (!env) throw new Error('The organization environment is required to assess booking readiness')
    return setup ??= readStripeCheckoutSetup(db, organizationId, env, prepared.seller())
  }
  const { scheduledScopes } = prepared
  const currency = products.some(product => needsBookingReadiness(product) && !product.order_url) ? checkedOrganizationCurrency(organizationId, prepared.currency) : undefined
  const visible = await Promise.all(products.map(async product => !needsBookingReadiness(product) || (await productBookingReadiness(db, organizationId, product, {
    env, paymentSetup, currency, scheduledScopes: scheduledScopes.get(product.id) ?? new Set(),
  })).ready))
  const published = products.filter((_, index) => visible[index])
  return window ? published.slice(window.offset, window.offset + window.limit + 1) : published
}

interface ProductListInput {
  organizationId: string; kind?: ProductKind; featured?: boolean; publishedOnly?: boolean; assignedUserId?: string; window?: { limit: number; offset: number }; env?: CloudflareEnv
}

interface OrganizationProductListInput extends ProductListInput {
  locationId?: string
  /** Names the offerings to list. */
  productIds?: BatchQuery
}

export interface ProductListResult {
  products: Product[]
  counts: { total: number; by_kind: Record<ProductKind, number> }
  listing: Map<string, ListingStatus>
}

function productListCounts(rows: readonly { kind: ProductKind; count?: number }[]): ProductListResult['counts'] {
  const by_kind = Object.fromEntries(PRODUCT_KINDS.map(kind => [kind, 0])) as Record<ProductKind, number>
  for (const row of rows) by_kind[row.kind] += Number(row.count ?? 1)
  return { total: Object.values(by_kind).reduce((total, count) => total + count, 0), by_kind }
}

/** Editable catalogue pages read one extra row. Public readiness and counts precede pagination. */
function organizationProductSelection(input: Omit<OrganizationProductListInput, 'organizationId' | 'assignedUserId' | 'locationId'> & { organizationId: string | { sql: string }; assignedUserId?: OfferingReadScope; locationId?: string | { sql: string; params: unknown[] }; publishedAtLocation?: boolean }) {
  const assignment = input.assignedUserId ? assignedOfferingCondition(input.assignedUserId) : null
  const org = typeof input.organizationId === 'string' ? '?' : input.organizationId.sql
  const location = input.locationId
  const selection = `FROM products p
    LEFT JOIN product_publications pub ON pub.product_id = p.id AND pub.organization_id = p.organization_id
    WHERE p.organization_id = ${org} AND ${presentProductSql('p')} AND (? = 0 OR (${PUBLIC_PRODUCT_SQL}))${location ? ` AND EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id AND pl.location_id = ${typeof location === 'string' ? '?' : location.sql}${input.publishedAtLocation ? ' AND pl.published = 1' : ''})` : ''}${input.productIds ? ` AND p.id IN (${input.productIds.query})` : ''}${input.kind ? ' AND p.kind = ?' : ''}${input.featured === undefined ? '' : " AND COALESCE(json_extract(p.details_json, '$.featured'), 0) = ?"}${assignment ? ` AND (${assignment.unrestricted} OR (${assignment.sql}))` : ''}`
  const params = [...(typeof input.organizationId === 'string' ? [input.organizationId] : []), input.publishedOnly ? 1 : 0,
    ...(typeof location === 'string' ? [location] : location?.params ?? []),
    ...input.productIds?.params ?? [],
    ...(input.kind ? [input.kind] : []),
    ...(input.featured === undefined ? [] : [Number(input.featured)]),
    ...assignment?.params ?? []]
  return { selection, params }
}

/** A consultation link needs a bookable service, including an outside booking link. */
export function prepareBookableConsultation(organizationId: string | { sql: string }) {
  const org = typeof organizationId === 'string' ? bound(organizationId) : { query: organizationId.sql, params: [] }
  const { selection, params } = organizationProductSelection({ organizationId, kind: 'service', publishedOnly: true })
  const services = {
    query: `SELECT p.id, p.organization_id, p.active, p.order_url, c.product_id AS booking_id,
        c.duration_minutes, c.seating_interval_minutes, c.held_online, c.online_payment_required
      FROM (SELECT p.id, p.organization_id, p.active, p.order_url ${selection}) p
      LEFT JOIN product_booking_configs c ON c.organization_id = p.organization_id AND c.product_id = p.id AND c.unit = 'slot'
      WHERE c.product_id IS NOT NULL OR NULLIF(p.order_url, '') IS NOT NULL`,
    params,
  }
  // An outside link is bookable without offices, times or payment setup. A recurring plan without a slot is not a consultation.
  const ids = { query: "SELECT id FROM consultations WHERE booking_id IS NOT NULL AND NULLIF(order_url, '') IS NULL" }
  const scope = `IN (${ids.query})`
  const facts = combineReadRows([
    { query: 'SELECT id, active, order_url, booking_id, duration_minutes, seating_interval_minutes, held_online, online_payment_required FROM consultations' },
    { query: `SELECT id, product_id FROM product_variants WHERE organization_id = ${org.query} AND active = 1 AND product_id ${scope}`, params: org.params },
    productPricesQuery(organizationId, ids),
    { query: `SELECT pl.product_id, pl.location_id, pl.active, pl.published FROM product_locations pl
        JOIN business_locations l ON l.organization_id = pl.organization_id AND l.id = pl.location_id AND l.status = 'active'
        WHERE pl.organization_id = ${org.query} AND pl.product_id ${scope}`, params: org.params },
    bookingScheduleScopesQuery(organizationId, ids),
  ])
  const seller = checkoutSellerQuery({
    query: "(SELECT organization_id FROM consultations WHERE online_payment_required = 1 AND NULLIF(order_url, '') IS NULL LIMIT 1)",
  })
  return {
    queries: [facts.query, seller].map(query => withCte('consultations', services, query, true)),
    read: ([rows, seller]: D1Result[]) => [...facts.read(rows!), seller!],
  }
}

export async function hasBookableConsultation(db: DbClient, env: CloudflareEnv, organizationId: string, currency: CurrencyCode | null) {
  const plan = prepareBookableConsultation(organizationId)
  const [services, variants, prices, offices, schedules, seller] = plan.read(await executeBatch(db, plan.queries, { operation: 'Read consultation booking readiness' }))
  const pricesByVariant = Map.groupBy((prices!.results as Row[]).map(mapPriceRow), price => price.product_variant_id)
  const variantsByProduct = Map.groupBy(variants!.results as { id: string; product_id: string }[], row => row.product_id)
  const officesByProduct = Map.groupBy(offices!.results as { product_id: string; location_id: string; active: number; published: number }[], row => row.product_id)
  const scheduled = scheduleScopesFromRows(schedules!.results as BookingScheduleScopeRow[])
  let setup: ReturnType<typeof readStripeCheckoutSetup> | undefined
  const paymentSetup = () => setup ??= readStripeCheckoutSetup(db, organizationId, env, checkoutSellerFromRows(seller!.results))
  const rows = services!.results as (Row & { id: string; active: number; order_url: string | null; booking_id: string | null })[]
  const ready = await Promise.all(rows.map(row => productBookingReadiness(db, organizationId, {
    id: row.id, kind: 'service', active: row.active === 1, order_url: row.order_url, stay: null,
    booking: row.booking_id === null ? null : slotBookingFields({ id: row.id, kind: 'service' }, row),
    variants: (variantsByProduct.get(row.id) ?? []).map(variant => ({ active: true, prices: pricesByVariant.get(variant.id) ?? [] })),
    locations: (officesByProduct.get(row.id) ?? []).map(office => ({
      location_id: office.location_id, active: office.active === 1, published: office.published === 1,
    })),
  }, {
    env, requireActive: true, paymentSetup, currency: row.order_url ? undefined : checkedOrganizationCurrency(organizationId, currency),
    scheduledScopes: scheduled.get(row.id) ?? new Set(),
  })))
  return ready.some(result => result.ready)
}

export function preparePublicProductSelection(organizationId: string | { sql: string }, kind: 'dish' | 'experience' | 'table', publishedOnly: boolean, locationId?: string) {
  const { selection, params } = organizationProductSelection({ organizationId, kind, publishedOnly, locationId })
  // A table only appears on the reservations page while it is taking bookings.
  const availability = kind === 'table' ? ' AND p.active = 1' : ''
  const relationships = productHydrationQueries(organizationId, { query: `SELECT id FROM ${MERGED_SET}` }).slice(0, 7)
  // These products cannot carry stay settings.
  const org = typeof organizationId === 'string' ? '?' : organizationId.sql
  const queries = [{ query: `SELECT ${PRODUCT_COLUMNS} FROM products p
    WHERE p.organization_id = ${org} AND p.id IN (SELECT id FROM ${MERGED_SET}) ORDER BY p.name, p.id`,
    params: typeof organizationId === 'string' ? [organizationId] : [] }, ...relationships]
  return {
    queries, ids: { query: `SELECT p.id ${selection}${availability}`, params },
    read: ([products, ...rows]: Awaited<ReturnType<typeof executeBatch>>) =>
      hydrateProductRows((products!.results as Row[]).map(mapProductRow), rows, new Map(), new Map()),
  }
}

/**
 * Public page grids name their offerings once, as MERGED_SET, and every
 * relationship and readiness statement reads that set.
 */
export function preparePublishedOfferingGrid(organization: { sql: string }, predicate: string, inventory: boolean) {
  // Only the selection asks whether the page shows offerings; every part reads its result.
  const selection = organizationProductSelection({ organizationId: organization, publishedOnly: true })
  const ids = { query: `SELECT p.id ${selection.selection} AND (${predicate})`, params: selection.params }
  // The selection has already checked publication. Only the viewer's cart
  // checks stock when choosing a variant to show in Recently Viewed.
  const hydration = productHydrationQueries(organization, { query: `SELECT id FROM ${MERGED_SET}` })
  const [variants, prices, , locations, , collections, , stays, stock] = hydration
  const relations = [variants!, prices!, locations!, collections!, stays!, ...inventory ? [stock!] : []]
  return {
    ids,
    queries: [
      { query: `SELECT ${PRODUCT_COLUMNS}, booking.product_id AS booking_product_id,
          ${SLOT_BOOKING_COLUMNS.map(column => `booking.${column}`).join(', ')},
          page.id AS page_id, page.path AS page_path, page.title AS page_title
        FROM products p
        LEFT JOIN product_booking_configs booking ON booking.organization_id = p.organization_id AND booking.product_id = p.id AND booking.unit = 'slot'
        LEFT JOIN content_documents page ON page.organization_id = p.organization_id AND page.product_id = p.id AND page.row_role = 'root' AND page.kind = 'page'
        WHERE p.organization_id = ${organization.sql} AND p.id IN (SELECT id FROM ${MERGED_SET}) ORDER BY p.name, p.id` },
      ...relations,
      bookingScheduleScopesQuery(organization, { query: `SELECT p.id FROM products p
        WHERE p.organization_id = ${organization.sql} AND p.id IN (SELECT id FROM ${MERGED_SET}) AND (p.order_url IS NULL OR p.order_url = '')` }),
      checkoutSellerQuery({ query: `(SELECT ${organization.sql} WHERE EXISTS (SELECT 1 FROM ${MERGED_SET}))` }),
    ],
    async read([products, ...rows]: D1Result[], db: DbClient, env: CloudflareEnv, organizationId: string, currency: CurrencyCode | null) {
      const productRows = products!.results as Row[]
      const bookingRows = productRows.filter(row => row.booking_product_id !== null).map(row => ({ ...row, product_id: row.booking_product_id }))
      const pageRows = productRows.filter(row => row.page_id !== null).map(row => ({
        id: row.page_id, product_id: row.id, path: row.page_path, title: row.page_title,
      }))
      const [variants, prices, locations, collections, stays, stock] = rows
      const offers = hydrateProductRows(productRows.map(mapProductRow), [
        variants, prices, undefined, locations, { ...products!, results: bookingRows },
        collections, { ...products!, results: pageRows }, stays, inventory ? stock : undefined,
      ], new Map(), new Map())
      return publicProductWindow(db, organizationId, offers, undefined, env, { currency,
        scheduledScopes: scheduleScopesFromRows(rows.at(-2)!.results as BookingScheduleScopeRow[]), seller: () => checkoutSellerFromRows(rows.at(-1)!.results) })
    },
  }
}

/** Published offerings with their pictures, beside the seller their booking readiness reads. */
export function preparePublicProducts(input: { organizationId: string; kind?: ProductKind; publishedOnly: boolean } & Pick<Parameters<typeof organizationProductSelection>[0], 'productIds' | 'locationId' | 'publishedAtLocation'>) {
  const { organizationId, kind } = input
  const { selection, params } = organizationProductSelection(input)
  const selected = { query: `SELECT id FROM ${MERGED_SET}` }
  const relations = prepareProductRelations(organizationId, selected, kind)
  const media = preparePublicSocialMedia(organizationId, 'product', { sql: selected.query })
  const requireReadiness = input.publishedOnly && (!kind || kind === 'experience' || kind === 'service' || kind === 'stay')
  const facts = combineReadsOverSet({ query: `SELECT p.id ${selection}`, params }, [
    { query: `SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.organization_id = ? AND p.id IN (${selected.query}) ORDER BY p.name, p.id`, params: [organizationId] },
    ...relations.queries, ...media.queries, ...requireReadiness ? [bookingScheduleScopesQuery(organizationId, selected)] : [],
  ])
  const seller = requireReadiness ? [checkoutSellerQuery({ query: '?', params: [organizationId] })] : []
  return {
    queries: [...facts.queries, ...seller],
    /** Every selected offering, and those of them a guest can book or buy now. */
    async read(results: D1Result[], db: DbClient, env: CloudflareEnv) {
      const [records, ...rows] = facts.read(results)
      const [placements, schedules] = rows.splice(relations.queries.length)
      const stored = relations.read((records!.results as Row[]).map(mapProductRow), rows)
      const products = await hydrateProductMedia(db, organizationId, stored, media.read([placements!], organizationId, stored.map(product => product.id)))
      if (!requireReadiness) return { products, ready: products }
      const seller = checkoutSellerFromRows(results[facts.queries.length]!.results)
      const ready = await publicProductWindow(db, organizationId, products, undefined, env, {
        currency: seller && seller.default_currency, scheduledScopes: scheduleScopesFromRows(schedules!.results as BookingScheduleScopeRow[]), seller: () => seller,
      })
      return { products, ready }
    },
  }
}

/** The published experiences the shell reads, for a statement that reads something else of them. */
export const publicExperienceIds = (organizationId: string): BatchQuery => preparePublicProductSelection(organizationId, 'experience', true).ids

export function preparePublicExperiences(scope: string | { sql: string }) {
  const org = typeof scope === 'string' ? bound(scope) : { query: scope.sql, params: [] }
  const selection = preparePublicProductSelection(scope, 'experience', true)
  const seller = checkoutSellerQuery({ query: `(SELECT ${org.query} WHERE EXISTS (SELECT 1 FROM ${MERGED_SET}))`, params: org.params })
  const facts = combineReadsOverSet(selection.ids, [...selection.queries, seller, bookingScheduleScopesQuery(scope, {
    query: `SELECT p.id FROM products p WHERE p.organization_id = ${org.query}
      AND p.id IN (SELECT id FROM ${MERGED_SET}) AND (p.order_url IS NULL OR p.order_url = '')`,
    params: org.params,
  })])
  return {
    queries: facts.queries,
    read(results: D1Result[], db: DbClient, env: CloudflareEnv, organizationId: string, currency: CurrencyCode | null) {
      const rows = facts.read(results)
      const products = selection.read(rows.slice(0, selection.queries.length))
      const [sellerRows, schedules] = rows.slice(selection.queries.length)
      return publicProductWindow(db, organizationId, products, undefined, env, { currency,
        scheduledScopes: scheduleScopesFromRows(schedules!.results as BookingScheduleScopeRow[]), seller: () => checkoutSellerFromRows(sellerRows!.results) })
    },
  }
}

/**
 * Catalog cards need offering facts, prices and one image. The editor reads the complete product. Its terms may read the `viewer` row's
 * columns; the selected offerings' parts read that row beside the set.
 */
export function prepareCatalogOfferings(input: { organizationId: { sql: string }; assignedUserId?: OfferingReadScope; kind?: ProductKind; locationId?: string; includeDishes?: boolean; page?: { size: number; after?: [string, string]; search?: string } }) {
  const { organizationId } = input
  const { selection: base, params: baseParams } = organizationProductSelection(input)
  const page = input.page
  const internal = `(SELECT NULLIF(stay.internal_name, '') FROM product_stay_configs stay WHERE stay.organization_id = p.organization_id AND stay.product_id = p.id)`
  const name = `COALESCE(${internal}, p.name)`
  const match = page?.search ? searchMatchSql(page.search, hits => `
    SELECT product.id, hit.word FROM ${hits} hit CROSS JOIN products product ON ${searchIndexMatch('products', 'product', 'hit')}
    UNION ALL SELECT stay.product_id AS id, hit.word FROM ${hits} hit CROSS JOIN product_stay_configs stay ON ${searchIndexMatch('product_stay_configs', 'stay', 'hit')}`,
  { sources: ['products', 'product_stay_configs'], organization: organizationId }) : null
  const selection = `${base}${input.includeDishes ? '' : " AND p.kind <> 'dish'"}${match ? ` AND p.id IN (${match.sql})` : ''}${page?.after ? ` AND (${name}, p.id) > (?, ?)` : ''}
    ${page ? `ORDER BY ${name}, p.id LIMIT ?` : ''}`
  const params = [...baseParams, ...match?.params ?? [], ...page?.after ?? [], ...page ? [page.size + 1] : []]
  // The page's offerings are selected once; the cards, their relationships and their pictures read that set in one statement.
  const ids = { query: `SELECT p.id ${selection}`, params, context: 'viewer' }
  const inSet = { query: `SELECT id FROM ${MERGED_SET}` }
  const organization = { sql: 'merged_set.organization_id' }
  const listing = prepareListingStatuses(organization, inSet)
  const merged = mergeStatements(ids, [
    { query: `SELECT ${PRODUCT_COLUMNS}, NULLIF(c.internal_name, '') AS stay_internal_name FROM products p
      LEFT JOIN product_stay_configs c ON c.organization_id = p.organization_id AND c.product_id = p.id
        AND EXISTS (SELECT 1 FROM product_booking_configs b WHERE b.organization_id = p.organization_id AND b.product_id = p.id AND b.unit = 'nights')
      WHERE p.organization_id = ${organization.sql} AND p.id IN (${inSet.query})
      ORDER BY ${page ? "COALESCE(NULLIF(c.internal_name, ''), p.name)" : 'p.name'}, p.id` },
    // Grid membership and menu counts come from prepareCatalogMenu. Menu and editor reads still use each offering's collections.
    ...productHydrationQueries(organization, inSet).slice(0, page ? 5 : 6),
    mediaPlacementsQuery({ organizationId: organization, ownerType: 'product', slot: 'image', owners: { sql: inSet.query, params: [] } }),
    ...listing.queries,
  ])
  return {
    queries: [merged.query],
    read: ([result]: Awaited<ReturnType<typeof executeBatch>>) => {
      const [products, ...related] = merged.read(result!)
      const rest = related.slice(0, -listing.queries.length)
      const rows = products!.results as Row[]
      const images = groupMediaPlacements(rest.at(-1)!.results)
      const offerings = hydrateProductRows(rows.map(mapProductRow), rest.slice(0, -1), new Map(), new Map())
      const cards = offerings.map((product, index) => ({
        product,
        internalName: rows[index]!.stay_internal_name == null ? null
          : requireTrimmedProductString(rows[index]!.stay_internal_name, 'stay.internal_name', PRODUCT_LIMITS.name),
        image: images.get(product.id)?.[0],
      }))
      return { offerings: cards, listing: (db: DbClient, env: CloudflareEnv, owner: string) => listing.read(related.slice(-listing.queries.length), db, env, owner, offerings) }
    },
  }
}

export function listOrganizationProducts(db: DbClient, input: OrganizationProductListInput & { withCounts: true }): Promise<ProductListResult>
export function listOrganizationProducts(db: DbClient, input: OrganizationProductListInput & { withCounts?: false }): Promise<Product[]>
export async function listOrganizationProducts(db: DbClient, input: OrganizationProductListInput & { withCounts?: boolean }): Promise<Product[] | ProductListResult> {
  const requireReadiness = input.publishedOnly === true && (!input.kind || input.kind === 'experience' || input.kind === 'service' || input.kind === 'stay')
  const window = requireReadiness ? undefined : input.window
  const { selection, params } = organizationProductSelection(input)
  return readProductList(db, input, selection, params, requireReadiness, window)
}

/**
 * Products offered at one location. Membership is its own relationship, not a
 * price.
 *
 * `publishedOnly` asks the public question: a product is publicly visible at a
 * location when both the organization and location publish it. Pausing an
 * offering disables ordering or booking while its information stays visible.
 */
export function listLocationProducts(db: DbClient, input: ProductListInput & { locationId: string; withCounts: true }): Promise<ProductListResult>
export function listLocationProducts(db: DbClient, input: ProductListInput & { locationId: string; withCounts?: false }): Promise<Product[]>
export async function listLocationProducts(db: DbClient, input: ProductListInput & { locationId: string; withCounts?: boolean }): Promise<Product[] | ProductListResult> {
  const published = input.publishedOnly === true
  const requireReadiness = published && (!input.kind || input.kind === 'experience' || input.kind === 'service' || input.kind === 'stay')
  const window = requireReadiness ? undefined : input.window
  const selection = `FROM products p
    JOIN product_locations pl ON pl.product_id = p.id AND pl.organization_id = p.organization_id
    ${published ? `JOIN product_publications pub ON pub.product_id = p.id AND pub.organization_id = p.organization_id
      AND (${PUBLIC_PRODUCT_SQL})` : ''}
    WHERE p.organization_id = ? AND ${presentProductSql('p')} AND pl.location_id = ?${published ? ' AND pl.published = 1' : ''}${input.kind ? ' AND p.kind = ?' : ''}${input.featured === undefined ? '' : " AND COALESCE(json_extract(p.details_json, '$.featured'), 0) = ?"}${input.assignedUserId ? ` AND (${ASSIGNED_SERVICE_SQL})` : ''}`
  const params = [input.organizationId, input.locationId,
    ...(input.kind ? [input.kind] : []),
    ...(input.featured === undefined ? [] : [Number(input.featured)]),
    ...(input.assignedUserId ? [input.assignedUserId] : [])]
  return readProductList(db, input, selection, params, requireReadiness, window)
}

async function readProductList(db: DbClient, input: ProductListInput & { withCounts?: boolean }, selection: string, params: unknown[], requireReadiness: boolean, window: ProductListInput['window']): Promise<Product[] | ProductListResult> {
  const plan = prepareProductRead(input.organizationId, {
    query: `SELECT ${PRODUCT_COLUMNS} ${selection} ORDER BY p.name, p.id ${window ? 'LIMIT ? OFFSET ?' : ''}`,
    params: [...params, ...(window ? [window.limit + 1, window.offset] : [])],
  })
  const count = input.withCounts && window
    ? { query: `SELECT p.kind, count(*) AS count ${selection} GROUP BY p.kind`, params } : null
  const { env } = input
  if (input.withCounts && !env) throw new Error('The organization environment is required to read listing statuses')
  // Its statements are what a public list's booking readiness reads too.
  const listing = input.withCounts || requireReadiness ? prepareListingStatuses(input.organizationId, { query: `SELECT id FROM (${plan.queries[0]!.query})`, params: plan.queries[0]!.params }) : null
  const rows = await executeBatch(db, [...plan.queries, ...listing?.queries ?? [], ...(count ? [count] : [])], { operation: 'Read product list' })
  const products = plan.read(rows.slice(0, plan.queries.length))
  const counts = count ? rows.at(-1)!.results as { kind: ProductKind; count: number }[] : undefined

  if (!listing) return products
  const statuses = rows.slice(plan.queries.length, plan.queries.length + listing.queries.length)
  const seller = checkoutSellerFromRows(statuses[1]!.results)
  const matching = requireReadiness ? await publicProductWindow(db, input.organizationId, products, input.withCounts ? undefined : input.window, env, {
    currency: seller && seller.default_currency, scheduledScopes: scheduleScopesFromRows(statuses[0]!.results as BookingScheduleScopeRow[]), seller: () => seller,
  }) : products
  if (!input.withCounts || !env) return matching
  return { products: requireReadiness && input.window ? matching.slice(input.window.offset, input.window.offset + input.window.limit + 1) : matching, counts: productListCounts(counts ?? matching),
    listing: await listing.read(statuses, db, env, input.organizationId, matching) }
}

export function prepareLocationProductSummary(organization: string | { sql: string }, location: string | { sql: string }) {
  return {
    queries: [{ query: `
    SELECT count(*) AS total,
           count(CASE WHEN p.kind = 'experience' THEN 1 END) AS experiences,
           count(CASE WHEN p.kind = 'dish' THEN 1 END) AS dishes,
           count(CASE WHEN p.kind = 'stay' THEN 1 END) AS stays,
           count(CASE WHEN p.kind IN ('service', 'item') THEN 1 END) AS products
      FROM products p
      JOIN product_locations pl ON pl.product_id = p.id AND pl.organization_id = p.organization_id
     WHERE p.organization_id = ${typeof organization === 'string' ? '?' : organization.sql} AND pl.location_id = ${typeof location === 'string' ? '?' : location.sql}
  `, params: [...(typeof organization === 'string' ? [organization] : []), ...(typeof location === 'string' ? [location] : [])] }],
    read([counts]: D1Result[]): CatalogCounts {
      const row = counts!.results[0] as CatalogCounts | undefined
      if (!row) throw new Error('Location catalog counts were not read')
      return { total: Number(row.total), experiences: Number(row.experiences), dishes: Number(row.dishes), stays: Number(row.stays), products: Number(row.products ?? 0) }
    },
  }
}

export async function listCollectionProducts(db: DbClient, input: {
  organizationId: string; collectionId: string
}): Promise<Product[]> {
  const plan = prepareProductRead(input.organizationId, {
    query: `SELECT ${PRODUCT_COLUMNS} FROM products p
      JOIN collection_products cp ON cp.product_id = p.id AND cp.organization_id = p.organization_id
      WHERE p.organization_id = ? AND cp.collection_id = ? ORDER BY cp.sort_order, p.id`,
    params: [input.organizationId, input.collectionId],
  })
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read collection products' }))
}

/**
 * The Product this site carries, or a 404.
 *
 * Ownership is the product's organization_id, independently of publication.
 */
export async function requireOrganizationProduct(db: DbClient, input: {
  organizationId: string; productId: string
}): Promise<Product> {
  return getProduct(db, input.organizationId, input.productId)
}

export function getProductBySlug(db: DbClient, organizationId: string, slug: string): Promise<Product | null>
export function getProductBySlug(db: DbClient, organizationId: string, slug: string, stay: 'kind-only'): Promise<Product | { kind: 'stay' } | null>
export async function getProductBySlug(db: DbClient, organizationId: string, slug: string, stay?: 'kind-only'): Promise<Product | { kind: 'stay' } | null> {
  if (stay === 'kind-only') {
    const kind = await queryFirst<{ kind: ProductKind }>(db, 'SELECT kind FROM products WHERE organization_id = ? AND slug = ?', [organizationId, slug])
    if (!kind) return null
    if (kind.kind === 'stay') return { kind: 'stay' }
  }
  const plan = prepareProductRead(organizationId, {
    query: `SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.organization_id = ? AND p.slug = ?`, params: [organizationId, slug],
  })
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read product by slug' }))[0] ?? null
}

/**
 * Resolve the price a specific surface should show.
 *
 * A thin, explicit wrapper over the one selection contract, so callers state
 * their currency and location instead of reaching into `variant.prices` and
 * inventing a rule. It throws on ambiguity and returns null when no offer
 * applies — the caller renders an empty state, never a substitute.
 */
export function resolveVariantPrice(variant: ProductVariant, selection: PriceSelection): Price | null {
  return selectPrice(variant.prices, selection)
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

interface Actor { actorId: string }

/** A write receipt, never a field on a stored or read Product. */
export type ProductMutation = Product & { channel_push: SuccessfulChannelPush | null }
/** A saved edit, with the Airbnb-only fields it changed that Airbnb does not receive. */
export type ProductUpdate = ProductMutation & { airbnb_unsynced: AirbnbUnsynced }

/** Internal source ownership; public Product patches cannot supply import provenance. */
export interface StayImportWrite { channelId: string; listingId: string; written: Record<string, string> }

/** The locked import keeps this mapping stable; hashes commit with their fields. */
export function stayImportWrittenQuery(organizationId: string, productId: string, source: StayImportWrite, fields: readonly string[]): BatchQuery {
  const written = Object.fromEntries(fields.filter(field => Object.hasOwn(source.written, field)).map(field => [field, source.written[field]]))
  return {
    query: `UPDATE product_airbnb_listings SET import_written = json_patch(COALESCE(import_written, '{}'), ?), updated_at = ?
      WHERE organization_id = ? AND product_id = ? AND channel_id = ? AND listing_id = ?`,
    params: [JSON.stringify(written), new Date().toISOString(), organizationId, productId, source.channelId, source.listingId],
  }
}

export function slugCandidate(base: string, attempt: number): string {
  const normalized = base.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, PRODUCT_LIMITS.slug)
  const root = normalized || 'product'
  return attempt === 0 ? root : `${root}-${attempt + 1}`
}

/**
 * A slug no other product in this organization holds.
 *
 * `taken` carries the slugs a batch has already claimed but not yet written,
 * so a hundred products in one request do not all take the same free slug —
 * and do not each ask the database whether they may.
 */
/**
 * A slug nothing else in this organization holds.
 *
 * `known` is the organization's slugs, already loaded — a bulk caller reads
 * them once instead of asking the database for every candidate of every
 * product. Without it each candidate is a round trip.
 */
export async function createProductSlug(
  db: DbClient,
  organizationId: string,
  base: string,
  excludeId?: string,
  taken?: Set<string>,
  known?: ReadonlyMap<string, string>,
): Promise<string> {
  for (let attempt = 0; attempt < MAX_SLUG_SUFFIX_ATTEMPTS; attempt += 1) {
    const candidate = slugCandidate(base, attempt)
    if (taken?.has(candidate)) continue
    const holder = known
      ? known.get(candidate) ?? null
      : (await queryFirst<{ id: string }>(db, 'SELECT id FROM products WHERE organization_id = ? AND slug = ? AND id <> COALESCE(?, \'\')', [organizationId, candidate, excludeId ?? null]))?.id ?? null
    if (!holder || holder === excludeId) {
      taken?.add(candidate)
      return candidate
    }
  }
  conflict('Could not derive a unique product slug')
}

/** Every slug this organization holds, so a batch derives its own without asking again. */
async function loadProductSlugs(db: DbClient, organizationId: string): Promise<Map<string, string>> {
  const rows = await queryAll<{ id: string; slug: string }>(db, 'SELECT id, slug FROM products WHERE organization_id = ?', [organizationId])
  return new Map(rows.map(row => [row.slug, row.id]))
}

export async function organizationDefaultCurrency(db: DbClient, organizationId: string): Promise<CurrencyCode> {
  // Currency comes from an explicit site when the caller has one. With no site
  // context the caller must supply the currency on the price itself; there is
  // no platform default standing in for a merchant's decision.
  if (!organizationId) invalid('currency is required when no organization context is given')
  const organization = await queryFirst<{ default_currency: string }>(db, 'SELECT default_currency FROM organization WHERE id = ?', [organizationId])
  if (!organization) notFound('Organization not found')
  return checkedOrganizationCurrency(organizationId, organization.default_currency)
}

/** What every product of an organization is planned against: the currency its prices default to and the kinds of offering its vertical sells. */
export interface OrganizationProductFacts { currency: CurrencyCode; vertical: OrganizationVertical; kinds: readonly ProductKind[] }

export const ORGANIZATION_PRODUCT_FACTS_SQL = 'SELECT default_currency, vertical FROM organization WHERE id = ?'

export function organizationProductFactsFrom(organizationId: string, row: { default_currency: string | null; vertical: string } | undefined): OrganizationProductFacts {
  if (!row) notFound('Organization not found')
  const vertical = normalizeVertical(row.vertical) as OrganizationVertical
  return { currency: checkedOrganizationCurrency(organizationId, row.default_currency), vertical, kinds: VERTICAL_PRODUCT_KINDS[vertical] }
}

/** A business offers the kinds its vertical sells: a restaurant has no practice areas, a law firm no dishes. */
export function requireOfferedKind(organization: OrganizationProductFacts, kind: ProductKind, locale = 'en') {
  if (organization.kinds.includes(kind)) return
  throw new HTTPError({ statusCode: 400, statusMessage: platformText(locale, 'cms.kind_outside_vertical', { value_1: productKindLabels(locale)[kind] }),
    data: { code: 'PRODUCT_KIND_OUTSIDE_VERTICAL', field: 'kind', kinds: organization.kinds } })
}

export async function organizationProductFacts(db: DbClient, organizationId: string): Promise<OrganizationProductFacts> {
  return organizationProductFactsFrom(organizationId, await queryFirst<{ default_currency: string; vertical: string }>(db, ORGANIZATION_PRODUCT_FACTS_SQL, [organizationId]) ?? undefined)
}

export function checkedOrganizationCurrency(organizationId: string, currency: string | null) {
  if (!isCurrencyCode(currency)) throw new Error(`Organization ${organizationId} has an unsupported default currency`)
  return currency
}

interface NormalizedPrice {
  id: string
  location_id: string | null
  active: boolean
  currency: CurrencyCode
  unit_amount: number
  type: Price['type']
  recurring_interval: Price['recurring_interval']
  recurring_interval_count: number | null
  tax_behavior: Price['tax_behavior']
  compare_at_unit_amount: number | null
  valid_from_at: string | null
  valid_until_at: string | null
  source: string
}

export function normalizePriceInput(input: PriceInput, defaultCurrency: CurrencyCode | null, field = 'price'): NormalizedPrice {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid(`${field} must be an object`)
  const currency = input.currency ?? defaultCurrency
  if (!currency || !isCurrencyCode(currency)) invalid(`${field}.currency must be a supported currency`)
  const type = input.type ?? 'one_time'
  if (!PRICE_TYPES.includes(type)) invalid(`${field}.type must be one of: ${PRICE_TYPES.join(', ')}`)
  const interval = input.recurring_interval ?? null
  if (interval !== null && !PRICE_RECURRING_INTERVALS.includes(interval)) {
    invalid(`${field}.recurring_interval must be one of: ${PRICE_RECURRING_INTERVALS.join(', ')}`)
  }
  const taxBehavior = input.tax_behavior ?? 'unspecified'
  if (!PRICE_TAX_BEHAVIORS.includes(taxBehavior)) invalid(`${field}.tax_behavior must be supported`)
  const normalized: NormalizedPrice = {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : crypto.randomUUID(),
    location_id: input.location_id ?? null,
    active: input.active ?? true,
    currency,
    unit_amount: input.unit_amount,
    type,
    recurring_interval: interval,
    recurring_interval_count: input.recurring_interval_count ?? null,
    tax_behavior: taxBehavior,
    compare_at_unit_amount: input.compare_at_unit_amount ?? null,
    valid_from_at: input.valid_from_at ?? null,
    valid_until_at: input.valid_until_at ?? null,
    source: input.source ?? 'manual',
  }
  // One shape validator, shared with the read path and the Stripe adapter.
  try { assertPriceShape(normalized) }
  catch (error) { invalid(`${field}: ${error instanceof Error ? error.message : String(error)}`) }
  return normalized
}

interface PlannedVariant extends ProductVariantGoods {
  id: string
  name: string
  sku: string | null
  active: boolean
  sort_order: number
  prices: NormalizedPrice[]
}

interface PlannedProduct {
  kind: ProductKind
  id: string
  name: string
  slug: string
  description: string
  active: boolean
  order_url: string | null
  unit_label: string | null
  marketing_features: string[]
  metadata: Record<string, string>
  tax_code: string | null
  options: ProductOption[]
  processing_days: number | null
  made_to_order_days: number | null
  variants: PlannedVariant[]
  details: Record<string, ProductDetailValue>
  source: ProductSource
  stay: Omit<ProductStayConfig, 'photo_rooms' | 'accessibility' | 'live' | 'listing_status'> | null
}

const STAY_TIME = /^([01]\d|2[0-3]):[0-5]\d$/

/** A place to stay is priced per night; no other unit describes its base rate. */
function stayUnitLabel(kind: ProductKind, unitLabel: string | null): string | null {
  if (kind !== 'stay') return unitLabel
  if (unitLabel !== null && unitLabel !== 'night') invalid('A place to stay is priced per night')
  return 'night'
}

/** A place to stay is at one location of this organization, with stay settings the calendar and channels enforce. */
async function planStayConfig(db: DbClient, organizationId: string, kind: ProductKind, value: unknown, stored?: { assigned_member_id: string | null; calendar_rules?: StayCalendarRules | null; confirmation_mode: ProductStayConfig['confirmation_mode'] }, locale = 'en'): Promise<Omit<ProductStayConfig, 'photo_rooms' | 'accessibility' | 'live' | 'listing_status'> | null> {
  if (kind !== 'stay') {
    if (value !== undefined && value !== null) invalid('Only a place to stay takes stay settings')
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('A place to stay needs its location, check-in and check-out times and maximum guests')
  const stay = value as Record<string, unknown>
  const locationId = typeof stay.location_id === 'string' ? stay.location_id.trim() : ''
  if (!locationId) invalid('stay.location_id is required')
  for (const field of ['check_in_time', 'check_out_time'] as const) {
    if (stay[field] !== null && (typeof stay[field] !== 'string' || !STAY_TIME.test(stay[field] as string))) invalid(`stay.${field} must be a 24-hour HH:MM time`)
  }
  const checkInEnd = stay.check_in_end_time ?? null
  if (checkInEnd !== null && (typeof checkInEnd !== 'string' || !STAY_TIME.test(checkInEnd))) invalidStayField('check_in_end_time', 'stay.check_in_end_time must be a 24-hour HH:MM time, or null for a flexible end')
  if (checkInEnd !== null && checkInEnd === stay.check_in_time) invalidStayField('check_in_end_time', 'stay.check_in_end_time must differ from stay.check_in_time')
  const confirmationMode = stay.confirmation_mode === undefined
    ? stored?.confirmation_mode ?? 'instant'
    : isLodgingConfirmationMode(stay.confirmation_mode) ? stay.confirmation_mode : invalidStayField('confirmation_mode', 'Choose Instant Book or Approve all reservations')
  const maxGuests = stay.max_guests
  if (typeof maxGuests !== 'number' || !Number.isInteger(maxGuests) || maxGuests < 1 || maxGuests > 99) invalid('stay.max_guests must be a whole number from 1 to 99')
  const minNights = stay.min_nights
  if (typeof minNights !== 'number' || !Number.isInteger(minNights) || minNights < 1 || minNights > MAX_STAY_NIGHTS) invalid(`stay.min_nights must be a whole number from 1 to ${MAX_STAY_NIGHTS}`)
  const depositMinor = stay.deposit_minor ?? null
  if (depositMinor !== null && (!Number.isSafeInteger(depositMinor) || (depositMinor as number) <= 0)) invalidStayField('deposit_minor', 'stay.deposit_minor must be a positive whole amount in the smallest currency unit, or null for none')
  let calendarRules: ProductStayConfig['calendar_rules']
  try { calendarRules = parseStayCalendarRules(stay.calendar_rules ?? null, stored?.calendar_rules?.weekend_adjustment_percent) }
  catch (error) {
    if (!(error instanceof StayCalendarRuleError)) throw error
    invalidStayField(error.field, error.readerMessage(locale))
  }
  calendarRules = stayRequestRules(confirmationMode, calendarRules)
  if (!stored) calendarRules = { max_days_notice: -1, ...calendarRules }
  const location = await queryFirst<{ id: string }>(db, 'SELECT id FROM business_locations WHERE organization_id = ? AND id = ?', [organizationId, locationId])
  if (!location) notFound('That location is not in this organization')
  // An edit names the responsibility it changes; the stored target it keeps is carried, not re-checked.
  const named = stored && (stay.assigned_member_id ?? null) === stored.assigned_member_id ? {} : stay
  const assignedMember = await assertResponsibleMember(db, organizationId, named, stored?.assigned_member_id ?? null)
  let questions: ProductStayConfig['questions']
  try { questions = normalizeFormQuestionsInput(stay.questions ?? []) }
  catch (error) {
    if (!(error instanceof FormQuestionDefinitionError)) throw error
    invalidStayField('questions', error.message)
  }
  return { internal_name: requireTrimmedProductString(stay.internal_name, 'stay.internal_name', PRODUCT_LIMITS.name), location_id: locationId, check_in_time: stay.check_in_time as string | null, check_in_end_time: checkInEnd as string | null, check_out_time: stay.check_out_time as string | null, max_guests: maxGuests, confirmation_mode: confirmationMode, min_nights: minNights, calendar_rules: calendarRules, deposit_minor: depositMinor as number | null,
    ...planStayListing(stay), assigned_member_id: assignedMember, questions, questions_revision: formQuestionsRevision(questions) }
}

function invalidStayField(field: string, message: string): never {
  throw new HTTPError({ statusCode: 400, statusMessage: message, data: { code: 'INVALID_STAY_FIELD', field: `stay.${field}` } })
}

function stayCode<T extends string>(stay: Record<string, unknown>, field: string, codes: readonly T[]): T | null {
  const value = stay[field] ?? null
  if (value !== null && !codes.includes(value as T)) invalidStayField(field, `stay.${field} must be one of ${codes.join(', ')}, or null`)
  return value as T | null
}

function stayCount(stay: Record<string, unknown>, field: string, min: number, max: number, step: 1 | 0.5): number | null {
  const value = stay[field] ?? null
  if (value !== null && (typeof value !== 'number' || !Number.isInteger(value / step) || value < min || value > max)) {
    invalidStayField(field, `stay.${field} must be a ${step === 1 ? 'whole number' : 'whole or half number'} from ${min} to ${max}, or null`)
  }
  return value as number | null
}

// A new type sent alone keeps the saved group when that group offers it; otherwise its group comes from the type.
function retypedGroup(current: Pick<ProductStayConfig, 'property_type_group'>, patch: Record<string, unknown> | undefined) {
  if (!patch || !Object.hasOwn(patch, 'property_type') || Object.hasOwn(patch, 'property_type_group')) return {}
  return { property_type_group: isStayPropertyType(current.property_type_group, patch.property_type) ? current.property_type_group : null }
}

/** Airbnb's property group and a type it offers, both or neither; a type offered in one group needs no group. */
function stayPropertyType(stay: Record<string, unknown>): Pick<ProductStayConfig, 'property_type_group' | 'property_type'> {
  const type = stay.property_type ?? null
  const groups = stayPropertyTypeGroupsOf(type)
  const group = stay.property_type_group ?? (groups.length === 1 ? groups[0]! : null)
  if (group === null && type === null) return { property_type_group: null, property_type: null }
  if (group === null && groups.length > 1) invalidStayField('property_type_group', `stay.property_type ${type} needs stay.property_type_group: ${groups.join(', ')}`)
  if (!isStayPropertyType(group, type)) invalidStayField('property_type', 'stay.property_type must be a type Airbnb offers in stay.property_type_group, or both null')
  return { property_type_group: group, property_type: type as StayPropertyType }
}

/** What a home is and offers, checked against the stay vocabularies. A field left out is unsaid. */
export function planStayListing(stay: Record<string, unknown>): Pick<ProductStayConfig, StayListingField> {
  const answers = plannedAmenityAnswers([], stay)
  const totalFloors = stayCount(stay, 'total_floors', 1, Number.MAX_SAFE_INTEGER, 1)
  const listingFloor = stayCount(stay, 'listing_floor', 1, Number.MAX_SAFE_INTEGER, 1)
  if (totalFloors !== null && listingFloor !== null && listingFloor > totalFloors) invalidStayField('listing_floor', 'stay.listing_floor cannot exceed stay.total_floors')
  const propertySize = stay.property_size ?? null
  if (propertySize !== null && (typeof propertySize !== 'number' || !Number.isFinite(propertySize) || propertySize <= 0)) invalidStayField('property_size', 'stay.property_size must be a finite positive number, or null')
  const propertySizeUnit = stayCode(stay, 'property_size_unit', stayCodes(stayPropertySizeUnits()))
  if (propertySize === null && propertySizeUnit !== null) invalidStayField('property_size', 'Provide stay.property_size with its unit, or clear both')
  if (propertySize !== null && propertySizeUnit === null) invalidStayField('property_size_unit', 'Provide stay.property_size_unit with its size, or clear both')
  return {
    ...stayPropertyType(stay),
    listing_type: stayCode(stay, 'listing_type', stayCodes(stayListingTypes())),
    total_floors: totalFloors,
    listing_floor: listingFloor,
    year_built: stayCount(stay, 'year_built', 1, Number.MAX_SAFE_INTEGER, 1),
    property_size: propertySize as number | null,
    property_size_unit: propertySizeUnit,
    bedrooms: stayCount(stay, 'bedrooms', 0, 50, 1),
    beds: stayCount(stay, 'beds', 0, Number.MAX_SAFE_INTEGER, 1),
    bathrooms: stayCount(stay, 'bathrooms', 0, 50, 0.5),
    amenities: answers.filter(answer => answer.available).map(answer => answer.code),
    amenity_answers: answers,
    cancellation_policy: stayPolicy(stay, 'cancellation_policy', stayCodes(stayCancellationPolicies())),
    long_term_cancellation_policy: stayPolicy(stay, 'long_term_cancellation_policy', stayCodes(stayLongTermCancellationPolicies())),
    non_refundable_option: stay.non_refundable_option === undefined ? false
      : typeof stay.non_refundable_option === 'boolean' ? stay.non_refundable_option
        : invalidStayField('non_refundable_option', 'stay.non_refundable_option must be true or false'),
  }
}

export function readStayAdditionalCancellationOption(value: unknown): boolean {
  if (value === 0 || value === 1) return value === 1
  throw new Error('Invalid stored non_refundable_option')
}

/**
 * New authored homes use the chosen new-listing policies. Explicitly unknown
 * provider policies remain null rather than acquiring authored defaults.
 */
function stayPolicy<T extends string>(stay: Record<string, unknown>, field: keyof typeof NEW_HOME_CANCELLATION_POLICIES, codes: readonly T[]): T | null {
  const value = stay[field] === undefined ? NEW_HOME_CANCELLATION_POLICIES[field] : stay[field]
  if (value === null) return null
  if (!codes.includes(value as T)) invalidStayField(field, `stay.${field} must be one of ${codes.join(', ')}`)
  return value as T
}

/** A stored home's listing facts; the table's checks guarantee their codes. */
function storedStayListing(row: Row): Pick<ProductStayConfig, StayListingField> {
  const answers = parseStayAmenityAnswers(JSON.parse(String(row.amenities)))
  return {
    property_type_group: row.property_type_group === null ? null : String(row.property_type_group) as StayPropertyTypeGroup,
    property_type: row.property_type === null ? null : String(row.property_type) as StayPropertyType,
    listing_type: row.listing_type === null ? null : String(row.listing_type) as StayListingType,
    total_floors: row.total_floors === null ? null : Number(row.total_floors),
    listing_floor: row.listing_floor === null ? null : Number(row.listing_floor),
    year_built: row.year_built === null ? null : Number(row.year_built),
    property_size: row.property_size === null ? null : Number(row.property_size),
    property_size_unit: row.property_size_unit === null ? null : String(row.property_size_unit) as StayPropertySizeUnit,
    bedrooms: row.bedrooms === null ? null : Number(row.bedrooms),
    beds: row.beds === null ? null : Number(row.beds),
    bathrooms: row.bathrooms === null ? null : Number(row.bathrooms),
    amenities: answers.filter(answer => answer.available).map(answer => answer.code),
    amenity_answers: answers,
    cancellation_policy: row.cancellation_policy === null ? null : String(row.cancellation_policy) as StayCancellationPolicy,
    long_term_cancellation_policy: row.long_term_cancellation_policy === null ? null : String(row.long_term_cancellation_policy) as StayLongTermCancellationPolicy,
    non_refundable_option: readStayAdditionalCancellationOption(row.non_refundable_option),
  }
}

function plannedAmenityAnswers(current: ProductStayConfig['amenity_answers'], patch: { amenities?: unknown; amenity_answers?: unknown }): ProductStayConfig['amenity_answers'] {
  try { return planStayAmenityAnswers(current, patch) }
  catch (error) {
    if (!(error instanceof TypeError)) throw error
    invalidStayField(Object.hasOwn(patch, 'amenities') && !isStayAmenityCodes(patch.amenities) ? 'amenities' : 'amenity_answers', error.message)
  }
}

async function assertBookableOffering(db: DbClient, organizationId: string, product: PlannedProduct, locationId: string | null): Promise<void> {
  if (!['experience', 'service', 'table'].includes(product.kind)) invalid('Only experiences, services and tables take scheduled bookings')
  if (product.kind === 'table') {
    // A location's tables are one product: guests book them, and a booking moves between locations' tables, by location.
    if (locationId === null) invalid('Tables are booked at a location')
    if (product.variants.filter(variant => variant.active).length !== 1) invalid('A location\'s tables are booked as one option, priced zero or at the deposit charged per booking')
    if (await queryFirst(db, `SELECT 1 FROM product_locations pl JOIN products p ON p.id = pl.product_id AND p.organization_id = pl.organization_id
      WHERE pl.organization_id = ? AND pl.location_id = ? AND p.kind = 'table' AND p.id <> ?`, [organizationId, locationId, product.id])) {
      throw new HTTPError({ statusCode: 409, statusMessage: 'This location already takes table bookings; change that table product instead', data: { code: 'TABLE_PRODUCT_EXISTS', field: 'booking.location_id' } })
    }
  }
  if (!product.active) invalid('Enable this offering before publishing its bookings')
  const currency = await organizationDefaultCurrency(db, organizationId)
  const variants = product.variants.filter(variant => variant.active)
  if (!currency || !variants.length || !variants.every(variant => selectPrice(variant.prices, { currency, location_id: locationId })?.type === 'one_time')) invalid('Provide a current one-time price for every active option, including explicit zero for a free offering, before creating bookings')
}

/**
 * Give every option, value and variant a concrete id before anything is
 * written.
 *
 * Ids supplied by the caller are kept. That is what makes an edit an edit: a
 * variant that keeps its id keeps the bookings and prices pointing at it,
 * rather than being deleted and recreated as a stranger.
 */
/**
 * Every id the caller supplied is either new or already this product's.
 *
 * The writes below upsert by primary key, so an id belonging to another
 * tenant's product would land an update on their row. Authorizing the site the
 * caller is editing says nothing about an id in the body, so each one is
 * checked against the product being written.
 */
/** Who owns each supplied variant id today: id → `<organization>:<product>`. */
export type SuppliedIdOwners = ReadonlyMap<string, string>

/**
 * Load the owner of every id a batch supplies, in one query.
 *
 * The check below is the same either way; this only decides whether it costs
 * one round trip for the whole batch or one for every product in it.
 */
async function loadSuppliedIdOwners(db: DbClient, ids: string[]): Promise<SuppliedIdOwners> {
  if (ids.length === 0) return new Map()
  const rows = await queryAll<{ id: string; organization_id: string; product_id: string }>(db, `
    SELECT id, organization_id, product_id FROM product_variants WHERE id IN (SELECT value FROM json_each(?))
  `, [d1JsonArray(ids)])
  return new Map(rows.map(row => [String(row.id), `${row.organization_id}:${row.product_id}`]))
}

async function assertSuppliedIdsBelongHere(
  db: DbClient,
  organizationId: string,
  productId: string | null,
  variants: NormalizedProductVariant[],
  owners?: SuppliedIdOwners,
): Promise<void> {
  const ids = variants.map(variant => variant.id).filter((id): id is string => Boolean(id))
  if (ids.length === 0) return
  const here = `${organizationId}:${productId ?? ''}`
  const foreign = owners
    ? ids.filter((id) => {
        const owner = owners.get(id)
        return owner !== undefined && owner !== here
      })
    : (await queryAll<{ id: string }>(db, `
        SELECT id FROM product_variants
         WHERE id IN (SELECT value FROM json_each(?))
           AND NOT (organization_id = ? AND product_id IS ?)
      `, [d1JsonArray(ids), organizationId, productId])).map(row => String(row.id))
  if (foreign.length > 0) notFound(`variants ${foreign.join(', ')} does not belong to this product`)
}

/**
 * Turn an input into the exact rows a product needs.
 *
 * A product that declares no variants still gets one real default variant. That variant is not a placeholder and not a special case in the
 * read path — every purchase, price and booking goes through variant identity,
 * so there is exactly one purchase path in the system.
 */
async function planProduct(
  db: DbClient,
  organizationId: string,
  input: CreateProductInput,
  context: {
    organizationId?: string
    locale?: string
    existingId?: string
    existingSlug?: string
    /** A batch reads its organization's facts once and hands them down. */
    organization?: OrganizationProductFacts
    takenSlugs?: Set<string>
    /** Preloaded answers for a batch: same rules, one round trip instead of per product. */
    idOwners?: SuppliedIdOwners
    knownSlugs?: ReadonlyMap<string, string>
    /** An edited place to stay's saved responsibility, which the edit keeps unless it names another. */
    stayResponsibility?: { assigned_member_id: string | null; calendar_rules: StayCalendarRules | null; confirmation_mode: ProductStayConfig['confirmation_mode'] }
  },
): Promise<PlannedProduct> {
  if (!context.existingId && input.stay && Object.hasOwn(input.stay, 'accessibility')) invalid('Use the home accessibility operation to author accessibility information')
  let kind: ProductKind
  try { kind = assertProductKind(input.kind); validateProductDetails(kind, input.details ?? {}) }
  catch (error) { if (!(error instanceof ProductDetailError)) throw error; invalid(error.message) }
  const organization = context.organization ?? await organizationProductFacts(db, organizationId)
  requireOfferedKind(organization, kind, context.locale)
  if (kind === 'item' && isLegalPractice(organization.vertical) && input.details?.gift_voucher !== true) {
    invalid('Legal practices can add items as digital gift vouchers.')
  }
  const voucherProductId = input.details?.eligible_product_id
  if (input.details?.gift_voucher === true) {
    if (input.order_url?.trim()) invalid('A gift voucher uses the storefront checkout')
    if (typeof voucherProductId === 'string') {
      const target = await queryFirst(db, `SELECT p.id FROM products p JOIN product_booking_configs c
        ON c.organization_id=p.organization_id AND c.product_id=p.id
        WHERE p.organization_id=? AND p.id=? AND p.kind IN ('experience','service','table') AND p.removed_at IS NULL`,
        [organizationId, voucherProductId])
      if (!target) invalid('Choose a bookable offering from this workspace')
    }
  }
  const name = requireTrimmedProductString(input.name, 'name', PRODUCT_LIMITS.name)
  const variants = input.variants === undefined
    ? [{ name, sku: null, active: true, sort_order: 0, ...validateVariantGoods({}, 'variants[0]') } satisfies NormalizedProductVariant]
    : validateProductVariants(input.variants)

  await assertSuppliedIdsBelongHere(db, organizationId, context.existingId ?? null, variants, context.idOwners)

  const defaultCurrency = organization.currency
  const declaredVariants = input.variants ?? []
  const plannedVariants: PlannedVariant[] = variants.map((variant, index) => ({
    id: variant.id ?? crypto.randomUUID(),
    name: variant.name,
    sku: variant.sku,
    active: variant.active,
    sort_order: variant.sort_order,
    ...variantGoods(variant),
    prices: (declaredVariants[index]?.prices ?? []).map((price, priceIndex) =>
      normalizePriceInput(price, defaultCurrency, `variants[${index}].prices[${priceIndex}]`)),
  }))
  // A variant's photo is one of this organization's images; the foreign key alone would admit another's.
  const variantPhotos = [...new Set(plannedVariants.flatMap(variant => variant.media_asset_id ? [variant.media_asset_id] : []))]
  await hydrateMediaAssetRefs(db, { organizationId, refs: variantPhotos.map(asset_id => ({ asset_id })), allowedKinds: ['image'], fieldName: 'variants.media_asset_id' })
  const stay = await planStayConfig(db, organizationId, kind, input.stay && { ...input.stay, internal_name: Object.hasOwn(input.stay, 'internal_name') ? input.stay.internal_name : name }, context.stayResponsibility, context.locale)
  if (stay) {
    const adjustment = stay.calendar_rules?.weekend_adjustment_percent
    if (defaultCurrency && adjustment !== undefined && adjustment >= STAY_WEEKEND_ADJUSTMENT_MIN && adjustment <= STAY_WEEKEND_ADJUSTMENT_MAX) {
      const base = selectPrice(plannedVariants.filter(variant => variant.active).flatMap(variant => variant.prices), { currency: defaultCurrency, location_id: stay.location_id })
      if (base && stayWeekendPrice(base.unit_amount, adjustment, defaultCurrency)! <= 0) {
        invalidStayField('calendar_rules.weekend_adjustment_percent', 'Set a base price or weekend adjustment that gives a positive weekend price')
      }
    }
    try { validateStayAlarmDetails(input.details ?? {}, stay.amenity_answers) }
    catch (error) { if (!(error instanceof ProductDetailError)) throw error; invalid(error.message) }
  }
  if (input.details?.no_property_parking === true && stay?.amenities.some(code => code === 'free_parking' || code === 'paid_parking_on_premises')) {
    invalid('Remove on-property parking amenities or change “No parking on the property” before saving.')
  }

  return {
    id: context.existingId ?? crypto.randomUUID(),
    name,
    slug: context.existingSlug ?? await createProductSlug(db, organizationId, name, context.existingId, context.takenSlugs, context.knownSlugs),
    // An empty description is a real choice, not a missing field. Only its
    // length is constrained.
    description: normalizeOptionalProductString(input.description, 'description', PRODUCT_LIMITS.description) ?? '',
    active: input.active ?? true,
    order_url: stayOrderUrl(kind, validateProductOrderUrl(input.order_url)),
    unit_label: stayUnitLabel(kind, validateProductUnitLabel(input.unit_label)),
    marketing_features: validateProductMarketingFeatures(input.marketing_features),
    metadata: validateProductMetadata(input.metadata),
    tax_code: normalizeOptionalProductString(input.tax_code, 'tax_code', PRODUCT_LIMITS.taxCode),
    ...planGoods(kind, input, plannedVariants),
    variants: plannedVariants,
    kind,
    details: validateProductDetails(kind, input.details ?? {}),
    source: input.source ?? 'manual',
    stay,
  }
}

/** A home's stay settings that are how it is booked: its booking configuration's, unit nights. */
const STAY_BOOKING_FIELDS = ['confirmation_mode', 'check_in_time', 'check_in_end_time', 'check_out_time', 'max_guests', 'min_nights', 'calendar_rules', 'cancellation_policy', 'long_term_cancellation_policy', 'non_refundable_option', 'assigned_member_id', 'questions', 'deposit_minor'] as const

/**
 * A home's booking settings, through the one booking-configuration writer, in
 * its product's own batch: all of them when the home is created, the ones an
 * edit names otherwise.
 */
async function stayBookingWrites(db: DbClient, input: {
  organizationId: string; planned: PlannedProduct; actorId: string; env?: CloudflareEnv
  /** Absent on creation; an edit's named stay fields, with the questions as sent and the revision they replace. */
  edit?: { fields: readonly string[]; questions?: unknown; expectedQuestionsRevision?: unknown }
}): Promise<BatchQuery[]> {
  const stay = input.planned.stay
  if (!stay) return []
  const named = (field: typeof STAY_BOOKING_FIELDS[number]) => !input.edit || input.edit.fields.includes(field)
  if (input.edit && !STAY_BOOKING_FIELDS.some(named)) return []
  const { NIGHTS_BOOKING_FIELDS, prepareProductBookingConfig } = await import('~/server/utils/availability')
  const patch: Parameters<typeof prepareProductBookingConfig>[1]['patch'] = {}
  for (const field of NIGHTS_BOOKING_FIELDS) if (field !== 'weekend_adjustment_percent' && named(field)) Object.assign(patch, { [field]: stay[field] })
  if (named('calendar_rules')) {
    const { weekend_adjustment_percent, ...bookingRules } = stay.calendar_rules ?? {}
    patch.calendar_rules = parseStayCalendarRules(bookingRules)
    patch.weekend_adjustment_percent = weekend_adjustment_percent ?? null
  }
  if (named('confirmation_mode')) patch.confirmation_mode = stay.confirmation_mode
  if (named('max_guests')) patch.default_capacity = stay.max_guests
  if (named('assigned_member_id')) patch.assigned_member_id = stay.assigned_member_id
  if (named('deposit_minor')) patch.deposit_minor = stay.deposit_minor
  if (input.edit?.fields.includes('questions')) Object.assign(patch, { questions: input.edit.questions, expected_questions_revision: input.edit.expectedQuestionsRevision })
  else if (!input.edit && stay.questions.length) Object.assign(patch, { questions: stay.questions, expected_questions_revision: formQuestionsRevision([]) })
  const { queries } = await prepareProductBookingConfig(db, { organizationId: input.organizationId, productId: input.planned.id, actorId: input.actorId, env: input.env, productInSameBatch: !input.edit, productKind: 'stay', patch })
  return queries
}

/**
 * Build the writes for one product's rows.
 *
 * Returns queries rather than executing, so create, update, batch and
 * reconcile all commit through a single `executeBatch` and cannot leave a
 * product half-written.
 */
function productWrites(
  organizationId: string,
  planned: PlannedProduct,
  actor: Actor,
  now: string,
  mode: 'insert' | 'upsert',
  // Prices are rewritten only by a caller that actually supplied variants.
  // Saving a description restates nothing about money, and must not retire and
  // remint every offer a product has.
  options: { writePrices: boolean; priceIds?: ReadonlySet<string>; variantIds?: ReadonlySet<string>; expectedUpdatedAt?: string; stayFields?: readonly (keyof ProductStayConfig)[] } = { writePrices: true },
): BatchQuery[] {
  const upsert = mode === 'upsert'
  const writes: BatchQuery[] = [{
    query: upsert
      ? `INSERT INTO products (id, organization_id, name, slug, description, active, order_url, unit_label,
             marketing_features, metadata, tax_code, options, processing_days, made_to_order_days, source, kind, details_json, created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${options.expectedUpdatedAt === undefined ? '?' : 'CASE WHEN EXISTS (SELECT 1 FROM products WHERE organization_id=? AND id=? AND updated_at=?) THEN ? ELSE NULL END'}, ?, ?)
           ON CONFLICT (id) DO UPDATE SET name = excluded.name, slug = excluded.slug, description = excluded.description,
             active = excluded.active, order_url = excluded.order_url, unit_label = excluded.unit_label,
             marketing_features = excluded.marketing_features, metadata = excluded.metadata,
             tax_code = excluded.tax_code, options = excluded.options, processing_days = excluded.processing_days, made_to_order_days = excluded.made_to_order_days,
             kind = excluded.kind, details_json = excluded.details_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by
           WHERE products.organization_id = excluded.organization_id`
      : `INSERT INTO products (id, organization_id, name, slug, description, active, order_url, unit_label,
             marketing_features, metadata, tax_code, options, processing_days, made_to_order_days, source, kind, details_json, created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [planned.id, organizationId, planned.name, planned.slug, planned.description, planned.active ? 1 : 0,
      planned.order_url, planned.unit_label, JSON.stringify(planned.marketing_features),
      JSON.stringify(planned.metadata), planned.tax_code, JSON.stringify(planned.options), planned.processing_days, planned.made_to_order_days,
      planned.source, planned.kind, JSON.stringify(planned.details), now,
      ...(options.expectedUpdatedAt === undefined ? [] : [organizationId, planned.id, options.expectedUpdatedAt]), now, actor.actorId, actor.actorId],
  }]

  // Stay settings are written when created or when an edit names them, so an
  // unrelated save never restates settings someone else changed.
  if (planned.stay && (options.stayFields === undefined || options.stayFields.some(field => !(STAY_BOOKING_FIELDS as readonly string[]).includes(field)))) {
    const columns = [
      'internal_name', 'property_type_group', 'property_type',
      'listing_type', 'total_floors', 'listing_floor', 'year_built', 'property_size', 'property_size_unit',
      'bedrooms', 'beds', 'bathrooms', 'amenities',
    ] as const satisfies readonly (keyof ProductStayConfig)[]
    const assignments = columns.filter(column => options.stayFields === undefined || options.stayFields.includes(column) || (column === 'amenities' && options.stayFields.includes('amenity_answers')))
      .map(column => `${column} = excluded.${column}`)
    // The location relationship first: the stay settings name it, so a home's one
    // location is the relationship its config holds.
    writes.push({
      // Its one location shows it: whether the public sees it is the product's
      // publication, which a place to stay takes only with its booking link.
      query: `INSERT INTO product_locations (organization_id, product_id, location_id, active, published, created_at, updated_at, created_by, updated_by)
               VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?) ON CONFLICT (product_id, location_id) DO NOTHING`,
      params: [organizationId, planned.id, planned.stay.location_id, now, now, actor.actorId, actor.actorId],
    }, {
      query: `INSERT INTO product_stay_configs (product_id, organization_id, internal_name, location_id,
                 property_type_group, property_type, listing_type, total_floors, listing_floor, year_built, property_size, property_size_unit,
                 bedrooms, beds, bathrooms, amenities, created_at, updated_at, created_by, updated_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (product_id) DO UPDATE SET ${[...assignments, 'updated_at = excluded.updated_at', 'updated_by = excluded.updated_by'].join(', ')}
               WHERE product_stay_configs.organization_id = excluded.organization_id AND product_stay_configs.location_id = excluded.location_id`,
      params: [planned.id, organizationId, planned.stay.internal_name, planned.stay.location_id, planned.stay.property_type_group, planned.stay.property_type,
        planned.stay.listing_type, planned.stay.total_floors, planned.stay.listing_floor, planned.stay.year_built, planned.stay.property_size, planned.stay.property_size_unit,
        planned.stay.bedrooms, planned.stay.beds, planned.stay.bathrooms,
        JSON.stringify(planned.stay.amenity_answers), now, now, actor.actorId, actor.actorId],
    })
    if (upsert && (options.stayFields === undefined || options.stayFields.includes('amenities') || options.stayFields.includes('amenity_answers'))) {
      // A removed listing fact cannot retain room references. Invalidate every
      // affected room draft before deleting the references in this same batch.
      writes.push({
        query: `UPDATE product_stay_photo_rooms SET details_version = details_version + 1
          WHERE organization_id = ? AND product_id = ? AND EXISTS (
            SELECT 1 FROM product_stay_photo_room_amenities a JOIN product_stay_configs c ON c.organization_id = a.organization_id AND c.product_id = a.product_id
            WHERE a.organization_id = product_stay_photo_rooms.organization_id AND a.product_id = product_stay_photo_rooms.product_id AND a.room_id = product_stay_photo_rooms.id
              AND NOT EXISTS (SELECT 1 FROM json_each(c.amenities) WHERE value ->> '$.code' = a.amenity_code AND value ->> '$.available' = 1))`,
        params: [organizationId, planned.id],
      }, {
        query: `DELETE FROM product_stay_photo_room_amenities WHERE organization_id = ? AND product_id = ? AND NOT EXISTS (
          SELECT 1 FROM product_stay_configs c, json_each(c.amenities) amenity
          WHERE c.organization_id = product_stay_photo_room_amenities.organization_id AND c.product_id = product_stay_photo_room_amenities.product_id
            AND amenity.value ->> '$.code' = product_stay_photo_room_amenities.amenity_code AND amenity.value ->> '$.available' = 1)`,
        params: [organizationId, planned.id],
      })
    }
  }

  if (planned.stay) {
    const clearedAlarmPaths = STAY_ALARM_AMENITIES.filter(code => stayAmenityAvailability(planned.stay!.amenity_answers, code) !== true || planned.details[STAY_ALARM_DETAIL_KEYS[code]] === undefined)
      .map(code => `$.details.${STAY_ALARM_DETAIL_KEYS[code]}`)
    if (clearedAlarmPaths.length) writes.push({
      query: `UPDATE content_documents SET metadata_json = json_remove(metadata_json, ${clearedAlarmPaths.map(() => '?').join(', ')}), updated_at = ?, updated_by = ?
        WHERE organization_id = ? AND resource_type = 'product' AND resource_id = ? AND (${clearedAlarmPaths.map(() => 'json_type(metadata_json, ?) IS NOT NULL').join(' OR ')})`,
      params: [...clearedAlarmPaths, now, actor.actorId, organizationId, planned.id, ...clearedAlarmPaths],
    })
  }

  for (const variant of planned.variants) {
    if (!options.variantIds || options.variantIds.has(variant.id)) writes.push({
      query: upsert
        ? `INSERT INTO product_variants (id, organization_id, product_id, name, sku, active, sort_order, ${VARIANT_GOODS_COLUMNS}, created_at, updated_at, created_by, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ${VARIANT_GOODS_PLACEHOLDERS}, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET name = excluded.name, sku = excluded.sku, active = excluded.active,
               sort_order = excluded.sort_order, ${PRODUCT_VARIANT_GOODS_FIELDS.map(field => `${field} = excluded.${field}`).join(', ')},
               updated_at = excluded.updated_at, updated_by = excluded.updated_by
             WHERE product_variants.organization_id = excluded.organization_id AND product_variants.product_id = excluded.product_id`
        : `INSERT INTO product_variants (id, organization_id, product_id, name, sku, active, sort_order, ${VARIANT_GOODS_COLUMNS}, created_at, updated_at, created_by, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ${VARIANT_GOODS_PLACEHOLDERS}, ?, ?, ?, ?)`,
      params: [variant.id, organizationId, planned.id, variant.name, variant.sku, variant.active ? 1 : 0, variant.sort_order, ...variantGoodsParams(variant), now, now, actor.actorId, actor.actorId],
    })
    for (const price of options.writePrices ? variant.prices : []) {
      if (options.priceIds && !options.priceIds.has(price.id)) continue
      // A restated price keeps its row: payments and checkout holds reference
      // price ids, and a kept row keeps when it was created.
      writes.push({
        query: upsert
          ? `INSERT INTO prices (id, organization_id, product_variant_id, location_id, active, currency, unit_amount, type,
                  recurring_interval, recurring_interval_count, tax_behavior, compare_at_unit_amount, valid_from_at, valid_until_at,
                  source, created_at, updated_at, created_by, updated_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (id) DO UPDATE SET location_id = excluded.location_id, active = excluded.active, currency = excluded.currency,
                  unit_amount = excluded.unit_amount, type = excluded.type, recurring_interval = excluded.recurring_interval,
                  recurring_interval_count = excluded.recurring_interval_count, tax_behavior = excluded.tax_behavior,
                  compare_at_unit_amount = excluded.compare_at_unit_amount, valid_from_at = excluded.valid_from_at,
                  valid_until_at = excluded.valid_until_at, source = excluded.source, updated_at = excluded.updated_at, updated_by = excluded.updated_by
                WHERE prices.organization_id = excluded.organization_id AND prices.product_variant_id = excluded.product_variant_id`
          : `INSERT INTO prices (id, organization_id, product_variant_id, location_id, active, currency, unit_amount, type,
                  recurring_interval, recurring_interval_count, tax_behavior, compare_at_unit_amount, valid_from_at, valid_until_at,
                  source, created_at, updated_at, created_by, updated_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [price.id, organizationId, variant.id, price.location_id, price.active ? 1 : 0, price.currency, price.unit_amount,
          price.type, price.recurring_interval, price.recurring_interval_count, price.tax_behavior, price.compare_at_unit_amount,
          price.valid_from_at, price.valid_until_at, price.source, now, now, actor.actorId, actor.actorId],
      })
    }
  }

  return writes
}

function assertVariantPricesConsistent(planned: PlannedProduct): void {
  // A product is priced in numbers or in words, never both. Whichever the
  // merchant chose is the one source the page reads; two would need a
  // precedence rule, and a precedence rule is a fallback.
  const note = planned.details[PRICING_NOTE_HANDLE]
  const priced = planned.variants.some(variant => variant.prices.length > 0)
  if (typeof note === 'string' && note.trim() !== '' && priced) {
    invalid(`a product states ${PRICING_NOTE_HANDLE} or a numeric price, not both`)
  }
  for (const variant of planned.variants) {
    if (variant.prices.length < 2) continue
    // A variant sells one recurring term at a time, as one membership: monthly and yearly together are two options, so two variants.
    const recurring = variant.prices.filter(price => price.active && price.type === 'recurring')
    for (const [index, price] of recurring.entries()) {
      const clash = recurring.slice(index + 1).find(other => other.currency === price.currency && (other.location_id ?? null) === (price.location_id ?? null)
        && (other.recurring_interval !== price.recurring_interval || other.recurring_interval_count !== price.recurring_interval_count)
        && (other.valid_until_at === null || price.valid_from_at === null || price.valid_from_at < other.valid_until_at)
        && (price.valid_until_at === null || other.valid_from_at === null || other.valid_from_at < price.valid_until_at))
      if (clash) invalid('A variant sells one recurring term at a time; offer another term as its own variant')
    }
    // Refuse two simultaneously-valid offers of the same scope at write time,
    // so the person creating them sees the conflict instead of a customer
    // hitting an ambiguous selection at checkout.
    assertNoConflictingPrices(variant.prices.map(price => ({
      ...price,
      organization_id: 'scope',
      product_variant_id: variant.id,
      created_by: 'scope', updated_by: 'scope', created_at: '', updated_at: '',
    })))
  }
}

type ProductPageInput = { data: Omit<TenantPageEditorInput, 'product_id' | 'page_id' | 'locale' | 'path'> & { path?: string }; env: CloudflareEnv }

function productPageInput(product: Pick<CreateProductInput, 'kind' | 'name' | 'description'>, env?: CloudflareEnv, page?: ProductPageInput): ProductPageInput | undefined {
  return page ?? (product.kind === 'service'
    ? { data: { title: product.name, summary: product.description ?? null, page_type: 'recipe', recipe: 'services', blocks: [] }, env: env ?? invalid('The service page requires the organization environment') }
    : undefined)
}

export async function prepareWorkspaceHomeBookingMethod(db: DbClient, env: CloudflareEnv, organizationId: string, actorId: string, confirmation_mode: ProductStayConfig['confirmation_mode']) {
  const homes = await listOrganizationProducts(db, { organizationId, kind: 'stay' })
  const { airbnbUnsyncedProductSave, pushStayHomeChannel } = await import('~/server/domain/stays')
  const { assertBookingBatchWrite } = await import('~/server/utils/availability')
  const patch = { stay: { confirmation_mode } }
  const actor = { actorId }
  const now = new Date().toISOString()
  const changedIds: string[] = []
  const channelSettings = new Map<string, AirbnbSettingSections>()
  const airbnb_unsynced: Array<AirbnbUnsynced[number] & { product_id: string }> = []
  const writes: BatchQuery[] = [assertBookingBatchWrite({
    query: `NOT EXISTS (SELECT 1 FROM products p WHERE p.organization_id = ? AND p.kind = 'stay'
      AND ${presentProductSql('p')} AND p.id NOT IN (SELECT value FROM json_each(?)))`,
    params: [organizationId, d1JsonArray(homes.map(home => home.id))],
  })]
  for (const current of homes) {
    const plan = await planProductUpdate(db, { organizationId, current, patch, actor, env, now, cacheInvalidations: [] })
    writes.push(...plan.writes)
    if (!plan.changedFields.length) continue
    changedIds.push(current.id)
    if (plan.airbnbSettings) channelSettings.set(current.id, plan.airbnbSettings)
    const saved = { ...current, stay: { ...current.stay!, confirmation_mode } }
    const notices = await airbnbUnsyncedProductSave(db, env, { organizationId, actorId, manage: true }, saved, current, patch)
    airbnb_unsynced.push(...notices.map(notice => ({ ...notice, product_id: current.id })))
    writes.push(organizationEventQuery({ organizationId, actorId, eventType: 'product.updated', entityType: 'product', entityId: current.id,
      beforeState: { confirmation_mode: current.stay!.confirmation_mode }, afterState: { confirmation_mode },
      metadata: { operation: 'updated', changed_fields: ['stay'], evidence_basis: 'persisted_change' } }))
  }
  return { writes, changed: changedIds.length > 0, airbnb_unsynced, async complete() {
    if (!changedIds.length) return
    const products = await readProductBatch(db, organizationId, changedIds)
    await publishStayProducts(env, products)
    await Promise.all(products.flatMap(product => {
      const settings = channelSettings.get(product.id)
      return settings ? [pushStayHomeChannel(db, env, { organizationId, actorId, manage: true }, product, { nights: false, settings })
        .then(result => completeChannelPush(result, { product_id: product.id, updated_at: product.updated_at }, async () => ({})))] : []
    }))
  } }
}

export async function publishStayProducts(env: CloudflareEnv, products: readonly Product[]): Promise<void> {
  for (const product of products) {
    if (product.kind !== 'stay') continue
    if (!product.stay) throw new HTTPError({ statusCode: 500, message: 'The place to stay has no home configuration', data: { code: 'STAY_HOME_CONFIGURATION_REQUIRED', field: 'stay' } })
    const input = { organization_id: product.organization_id, product_id: product.id, location_id: product.stay.location_id, booking_id: null }
    await publishStayInvalidation(env, { ...input, type: 'stay.changed' }, { updated_at: product.updated_at })
    await publishStayInvalidation(env, { ...input, type: 'nights.changed' }, { updated_at: product.updated_at })
  }
}

/**
 * Create one product, and — when the caller asks — the source page it owns,
 * in one batch: the product, its default variant, its publication, the page
 * and the binding commit together or not at all.
 *
 * `idempotencyKey` makes a retry of the same request return what it created:
 * the record is the creation's audit row, written in the same batch under a
 * unique key, so a lost response or a concurrent duplicate never makes a
 * second product. The same key with a different request conflicts.
 */
/**
 * A stay product is a home, billed and limited as one: its writes run guarded
 * as a home, and the counts are reported to Stripe after. Other products are
 * not billed by count, so their writes run as they are.
 */
async function executeProductWrites(db: DbClient, env: CloudflareEnv, organizationId: string, writes: BatchQuery[], options: { operation: string; action: string; stay: boolean; allowHomeActivation?: boolean }): Promise<D1Result[]> {
  if (options.stay) return await executeWithinCapacity(env, db, organizationId, writes, options)
  return await executeBatch(db, writes, { operation: options.operation })
}

export async function createProduct(db: DbClient, input: {
  organizationId: string
  product: CreateProductInput
  actor: Actor
  env: CloudflareEnv
  /** Publish it on `organizationId` in the same batch — see planProductCreateWrites. */
  publication?: { published: boolean }
  /**
   * A source page created with the product and bound to it, through the one
   * page writer. A service's page may omit its path: it is given the first
   * free `/services/<slug>`, once, and keeps it when the product is renamed.
   */
  page?: ProductPageInput
  idempotencyKey?: string
  booking?: { data: ProductBookingSetupInput; env: CloudflareEnv }
  placement?: {
    location_id: string | null
    collection_id?: string
    image_asset_id?: string
    expected_product_ids?: string[]
    first_menu?: true
  }
}): Promise<Product> {
  const key = input.idempotencyKey?.trim()
  if (input.idempotencyKey !== undefined && (!key || key.length > 200)) invalid('idempotency_key must be 1 to 200 characters')
  const env = input.env
  const pageInput = productPageInput(input.product, env, input.page)
  const product = input.product
  const dedupeKey = key ? creationDedupeKey('product', input.organizationId, key) : null
  const placement = input.placement
  const collectionId = placement?.collection_id
  // Keep existing first-menu idempotency records valid when the same owner resumes setup.
  const placementIntent = placement?.first_menu
    ? { firstMenuSection: { id: collectionId, locationId: placement.location_id, expectedProductIds: placement.expected_product_ids } }
    : placement ? { placement } : {}
  const requestHash = dedupeKey ? await creationRequestHash({ product, page: pageInput?.data ?? null, publication: input.publication ?? null,
    booking: input.booking?.data ?? null, ...placementIntent }) : null
  const replay = async (): Promise<Product | null> => {
    if (!dedupeKey) return null
    const record = await readCreationRecord(db, dedupeKey)
    if (!record) return null
    if (record.requestHash !== requestHash) conflict('This idempotency_key was already used for a different product')
    const existing = await queryFirst<{ id: string }>(db, 'SELECT id FROM products WHERE organization_id = ? AND id = ?', [input.organizationId, record.entityId])
    if (!existing) throw new HTTPError({ statusCode: 410, statusMessage: 'The product this idempotency_key created has been deleted; it is not created again' })
    const created = await getProduct(db, input.organizationId, record.entityId)
    if (created.kind === 'stay') await reportBillingUsage(env, db, input.organizationId, { committed: true })
    if (created.page && pageInput) await refreshTenantPageCard(db, pageInput.env, { variantId: created.page.id, path: created.page.path }, input.actor.actorId)
    await publishStayProducts(env, [created])
    return created
  }
  const earlier = await replay()
  if (earlier) return earlier

  // No earlier creation exists. Planning rejects authored input before this
  // operation reaches the write boundary; later failures cannot make that claim.
  let writeStarted = false
  try {
    const planned = await planProduct(db, input.organizationId, product, { organizationId: input.organizationId })
    assertVariantPricesConsistent(planned)
    const now = new Date().toISOString()
    const writes = [...productWrites(input.organizationId, planned, input.actor, now, 'insert'), ...await stayBookingWrites(db, { organizationId: input.organizationId, planned, actorId: input.actor.actorId, env })]
    const locationId = placement?.location_id ?? null
    if (placement?.first_menu && (planned.kind !== 'dish' || input.publication?.published !== false)) invalid('First menu setup requires an unpublished dish')
    if (locationId && planned.kind === 'stay' && locationId !== planned.stay?.location_id) invalid('The product location must match the home location')
    if (locationId && planned.kind !== 'stay') {
      const activeLocation = [input.organizationId, locationId]
      if (!await queryFirst(db, "SELECT 1 FROM business_locations WHERE organization_id = ? AND id = ? AND status = 'active'", activeLocation)) {
        notFound('Active location not found')
      }
      writes.push({
        query: `INSERT INTO product_locations (organization_id, product_id, location_id, active, published, created_at, updated_at, created_by, updated_by)
          VALUES (?, ?, ?, (SELECT 1 FROM business_locations WHERE organization_id = ? AND id = ? AND status = 'active'), 0, ?, ?, ?, ?)`,
        params: [input.organizationId, planned.id, locationId, ...activeLocation, now, now, input.actor.actorId, input.actor.actorId],
      })
    }
    if (collectionId) {
      const section = await queryFirst(db, 'SELECT 1 FROM collections WHERE organization_id = ? AND id = ? AND (location_id IS NULL OR location_id = ?)',
        [input.organizationId, collectionId, locationId])
      if (!section) notFound('Collection not found at this location')
      const expected = placement?.expected_product_ids ?? (await queryAll<{ product_id: string }>(db, `SELECT product_id FROM collection_products
        WHERE organization_id = ? AND collection_id = ? ORDER BY sort_order, product_id`, [input.organizationId, collectionId])).map(row => row.product_id)
      if (expected.length >= PRODUCT_LIMITS.collectionProducts) invalid('This section is full')
      writes.push(collectionProductsGuard(input.organizationId, collectionId, expected, input.actor),
        ...collectionProductsWrites(input.organizationId, collectionId, [...expected, planned.id], input.actor, now))
    }
    if (placement?.image_asset_id) {
      const media = await hydrateMediaAssetRefs(db, { organizationId: input.organizationId, refs: [{ asset_id: placement.image_asset_id }],
        allowedKinds: ['image'], fieldName: 'image_asset_id' })
      writes.push(...buildMediaPlacementReplacementQueries({ organizationId: input.organizationId,
        placement: { owner_type: 'product', owner_id: planned.id, slot: 'image' }, media, now }))
    }
    if (input.booking) {
      await assertBookableOffering(db, input.organizationId, planned, input.booking.data.location_id)
      const { prepareProductBookingSetup } = await import('~/server/utils/availability')
      writes.push(...await prepareProductBookingSetup(db, { organizationId: input.organizationId, productId: planned.id, actorId: input.actor.actorId, env: input.booking.env, now, booking: input.booking.data, productInSameBatch: true, productKind: planned.kind }))
    }
    if (input.publication?.published && planned.kind === 'experience' && !input.booking && !planned.order_url) invalid('Provide booking details or an external booking destination before publishing an experience')
    // A home's photos are attached to the saved home, so it is published after it is created.
    if (input.publication?.published) assertStayPhotos(planned.kind, 0)
    const page = await prepareProductPageCreate(db, { organizationId: input.organizationId, product: planned, actor: input.actor, page: pageInput, env })
    if (page) writes.push(...page.queries)
    if (input.publication && input.organizationId) {
      writes.push({
        query: `INSERT INTO product_publications (organization_id, product_id, published, created_at, updated_at, created_by, updated_by)
                VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [input.organizationId, planned.id, input.publication.published ? 1 : 0, now, now, input.actor.actorId, input.actor.actorId],
      })
      writes.push(publicResourceCacheInvalidationQuery(input.organizationId, 'product_created'))
    }
    writes.push(organizationEventQuery({
      organizationId: input.organizationId, actorId: input.actor.actorId, eventType: 'product.created', entityType: 'product', entityId: planned.id,
      ...(dedupeKey ? { metadata: { request_hash: requestHash, page_id: page?.variantId ?? null }, dedupeKey } : {}),
    }))
    if (writes.length > MAX_D1_BATCH_STATEMENTS) invalid('This offering has too many schedule entries for one atomic write')
    writeStarted = true
    try {
      await executeProductWrites(db, env, input.organizationId, writes, { operation: 'Create product', action: 'create it', stay: planned.kind === 'stay' })
    } catch (error) {
      // A confirmed commit with unfinished billing is retried by the caller.
      if (HTTPError.isError(error) && error.data !== null && typeof error.data === 'object' && 'committed' in error.data && error.data.committed === true) throw error
      // A competing creation can claim the slug or page before the audit key.
      const concurrent = await replay()
      if (concurrent) return concurrent
      const errorMessage = error instanceof Error ? error.message : String(error)
      if (collectionId && /collection_products_sort_order_check/.test(errorMessage)) collectionProductsChanged(collectionId, error)
      if (locationId && /NOT NULL constraint failed: product_locations\.active/.test(errorMessage)) conflict('The selected location changed during creation')
      if (isProductPageConflict(error)) conflict('Product already has a canonical page')
      if (input.booking) {
        const { bookingConfigurationWriteError } = await import('~/server/utils/availability')
        throw bookingConfigurationWriteError(error)
      }
      throw error
    }
    // The product and its page are committed. The page's social card is drawn
    // after, and a failure there is reported as itself; a retry under the same
    // key returns this product rather than making another.
    if (page && pageInput) await refreshTenantPageCard(db, pageInput.env, page, input.actor.actorId)
    const created = await getProduct(db, input.organizationId, planned.id)
    await publishStayProducts(env, [created])
    return created
  } catch (error) {
    if (!writeStarted && HTTPError.isError(error)) {
      const concurrent = await replay()
      if (concurrent) return concurrent
      throw new HTTPError({
        cause: error, body: error.body,
        data: { ...(error.data !== null && typeof error.data === 'object' && !Array.isArray(error.data) ? error.data : {}), mutation_applied: false },
      })
    }
    throw error
  }
}

/**
 * The first `/services/<slug>` no page or redirect holds, by the same rule the
 * page writer enforces. A taken candidate is the reason to try the next one;
 * running out is a conflict the caller sees.
 */
async function availableServicePagePath(db: DbClient, organizationId: string, slug: string, options: { takenPaths?: ReadonlySet<string>; replacedPages?: ReadonlyMap<string, string> } = {}): Promise<string> {
  const { site } = await loadOrganizationSite(db, organizationId)
  const sourceLocale = await getSourceLocale(db, organizationId)
  for (let attempt = 0; attempt < MAX_SLUG_SUFFIX_ATTEMPTS; attempt += 1) {
    const path = `/services/${slugCandidate(slug, attempt)}`
    if (options.takenPaths?.has(path)) continue
    try {
      return await assertTenantPagePathAvailable(db, { organizationId, locale: sourceLocale, path, site, excludeVariantId: options.replacedPages?.get(path) })
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode !== 409) throw error
    }
  }
  conflict('Could not find a free page path for this service')
}

async function prepareProductPageCreate(db: DbClient, input: {
  organizationId: string; product: PlannedProduct; actor: Actor; env?: CloudflareEnv; page?: ProductPageInput
  takenPaths?: Set<string>; replacedPages?: ReadonlyMap<string, string>
}) {
  const pageInput = productPageInput(input.product, input.env, input.page)
  if (!pageInput) return null
  const path = pageInput.data.path ?? (input.product.kind === 'service'
    ? await availableServicePagePath(db, input.organizationId, input.product.slug, input)
    : invalid('page.path is required for this kind of product'))
  const page = await prepareTenantPageCreate(db, {
    organizationId: input.organizationId, userId: input.actor.actorId,
    data: { ...pageInput.data, path, product_id: input.product.id }, env: pageInput.env,
    productInSameBatch: true, pathOwnerDeletedInSameBatch: input.replacedPages?.get(path),
  })
  input.takenPaths?.add(page.path)
  return page
}

/**
 * Plan the writes that create these products, without running them.
 *
 * Onboarding commits product creation together with a site's whole catalogue
 * and content in one D1 batch, with the same planning, validation and SQL as
 * every other create; there is no second product writer.
 */
export async function planProductCreateWrites(db: DbClient, input: {
  organizationId: string
  products: CreateProductInput[]
  actor: Actor
  now: string
  env?: CloudflareEnv
  replacedProductIds?: ReadonlySet<string>
  replacedPages?: ReadonlyMap<string, string>
  /**
   * Publish the new products on `organizationId` as part of the same batch.
   *
   * A caller that writes its own publication rows leaves this out. One that
   * wants the site to carry what it just created says so here, rather than
   * following the batch with one round trip per product.
   */
  publication?: { published: boolean }
}): Promise<{ ids: string[]; queries: BatchQuery[]; pages: Array<{ variantId: string; path: string }> }> {
  if (input.products.length === 0) invalid('at least one product is required')
  if (input.products.length > PRODUCT_LIMITS.batchCreate) invalid(`at most ${PRODUCT_LIMITS.batchCreate} products may be created at once`)
  // What is the same for every product in the batch is asked once: the
  // vocabulary, the currency, the organization's slugs, and who owns any id
  // the caller supplied. Asking per product turned a hundred-row create into a
  // hundred round trips before a single row was written.
  const [knownSlugs, idOwners] = await Promise.all([
    loadProductSlugs(db, input.organizationId),
    loadSuppliedIdOwners(db, input.products.flatMap(product => (product.variants ?? []).map(variant => variant.id).filter((id): id is string => Boolean(id)))),
  ])
  for (const [slug, id] of knownSlugs) if (input.replacedProductIds?.has(id)) knownSlugs.delete(slug)
  const organization = await organizationProductFacts(db, input.organizationId)
  const queries: BatchQuery[] = []
  const ids: string[] = []
  const pages: Array<{ variantId: string; path: string }> = []
  const takenPaths = new Set<string>()
  // Slugs are derived sequentially and the set carries what this batch has
  // already claimed: deriving them in parallel would let two products in one
  // batch both take the same free slug.
  const taken = new Set<string>()
  for (const product of input.products) {
    const planned = await planProduct(db, input.organizationId, product, { organizationId: input.organizationId, organization, takenSlugs: taken, knownSlugs, idOwners })
    assertVariantPricesConsistent(planned)
    if (input.publication?.published && planned.kind === 'experience' && !planned.order_url) invalid('Create experiences with booking details before publishing them')
    queries.push(...productWrites(input.organizationId, planned, input.actor, input.now, 'insert'), ...await stayBookingWrites(db, { organizationId: input.organizationId, planned, actorId: input.actor.actorId, env: input.env }))
    const page = await prepareProductPageCreate(db, { ...input, product: planned, takenPaths })
    if (page) {
      queries.push(...page.queries)
      pages.push({ variantId: page.variantId, path: page.path })
    }
    if (input.publication && input.organizationId) {
      queries.push({
        query: `INSERT INTO product_publications (organization_id, product_id, published, created_at, updated_at, created_by, updated_by)
                VALUES (?, ?, ?, ?, ?, ?, ?)`,
        params: [input.organizationId, planned.id, input.publication.published ? 1 : 0,
          input.now, input.now, input.actor.actorId, input.actor.actorId],
      })
    }
    ids.push(planned.id)
  }
  // One site, one invalidation: a hundred products landing together change
  // that site's public projection once.
  if (input.publication && input.organizationId) queries.push(publicResourceCacheInvalidationQuery(input.organizationId, 'products_created'))
  return { ids, queries, pages }
}

async function readProductBatch(db: DbClient, organizationId: string, ids: string[]): Promise<Product[]> {
  const plan = prepareProductRead(organizationId, {
    query: `SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.organization_id=? AND p.id IN (SELECT value FROM json_each(?))`,
    params: [organizationId, d1JsonArray(ids)],
  })
  const products = plan.read(await executeBatch(db, plan.queries, { operation: 'Read catalog products' }))
  if (products.length !== ids.length) throw new HTTPError({ statusCode: 410, statusMessage: 'A product from this completed catalog operation has been removed' })
  const byId = new Map(products.map(product => [product.id, product]))
  return ids.map(id => byId.get(id)!)
}

/** The channel work planned before the Product commit, retained for completion retries. */
function readProductChannelCompletion(value: unknown, product: Pick<Product, 'id' | 'updated_at'>): Parameters<typeof pushStayHomeChannel>[4] {
  const invalidPlan = new HTTPError({ statusCode: 503, message: 'The home was saved, but its channel completion plan is missing or invalid. Its saved receipt requires repair before completion.',
    data: { code: 'CHANNEL_PUSH_FAILED', field: 'channel_push', committed: true, reason: 'Product audit record has a missing or invalid channel completion plan', channel_outcome: 'unknown', product_id: product.id, updated_at: product.updated_at } })
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalidPlan
  const plan = value as Record<string, unknown>
  if (typeof plan.nights !== 'boolean') throw invalidPlan
  if (plan.settings === null) return { nights: plan.nights, settings: null }
  if (typeof plan.settings !== 'object' || Array.isArray(plan.settings)) throw invalidPlan
  const settings = plan.settings as Record<string, unknown>
  // A plan saved before a home's discounts and listing settings were sent names neither.
  const sections = ['booking', 'cancellation', 'availability', 'discounts', 'non_refundable'] as const
  const listing = settings.listing ?? false
  if (sections.some(section => typeof (settings[section] ?? false) !== 'boolean') || (typeof listing !== 'boolean' && listing !== 'window' && listing !== 'availability') || (!listing && sections.every(section => !settings[section]))) throw invalidPlan
  return { nights: plan.nights, settings: { booking: settings.booking as boolean, cancellation: settings.cancellation as boolean, availability: settings.availability as boolean, discounts: settings.discounts === true, listing, non_refundable: settings.non_refundable === true } }
}

/**
 * The writes one patch makes, given the product it is patching.
 *
 * Planning is separated from loading so a batch can load every product it is
 * about in one hydration and still go through exactly this validation. The
 * caller supplies what is the same for every row — the attribute vocabulary,
 * the site's currency, the organization's slugs — and gets back the statements
 * plus the variants this patch would remove, which a caller checks against
 * bookings before running anything.
 */
async function planProductUpdate(db: DbClient, input: {
  organizationId: string
  current: Product
  patch: UpdateProductInput
  actor: Actor
  now: string
  env?: CloudflareEnv
  booking?: ProductBookingSetupInput
  homeEdit?: { submittedRules: unknown }
  partialRules?: StayCalendarRules
  /** Product-owned child changes committed in the same transaction. */
  additionalChangedFields?: string[]
  organization?: OrganizationProductFacts
  takenSlugs?: Set<string>
  idOwners?: SuppliedIdOwners
  knownSlugs?: ReadonlyMap<string, string>
  cacheInvalidations: BatchQuery[]
  locale?: string
}): Promise<{ writes: BatchQuery[]; keptVariants: string; product: PlannedProduct; airbnbSettings: AirbnbSettingSections | null; changedFields: string[]; updatedAt: string }> {
  const { current, organizationId } = input
  const { patch } = input
  let nextSlug = current.slug
  if ('slug' in patch && patch.slug !== undefined) {
    if (typeof patch.slug !== 'string') invalid('slug must be a string')
    nextSlug = slugifyTitle(patch.slug)
    if (!nextSlug) invalid('slug must contain at least one letter or digit')
    if (nextSlug.length > PRODUCT_LIMITS.slug) invalid(`slug must be at most ${PRODUCT_LIMITS.slug} characters`)
    if (nextSlug !== current.slug) {
      const collision = await queryFirst<{ id: string }>(db, 'SELECT id FROM products WHERE organization_id = ? AND slug = ? AND id <> ? LIMIT 1', [organizationId, nextSlug, current.id])
      if (collision) slugInUse(nextSlug)
    }
  }
  if (patch.updated_at !== undefined) {
    if (typeof patch.updated_at !== 'string' || !Number.isFinite(Date.parse(patch.updated_at))) invalid('updated_at must be the Product updated_at value from the latest read')
    if (patch.updated_at !== current.updated_at) throw new HTTPError({ statusCode: 409, statusMessage: 'The product changed while you were editing. Nothing was changed; read it again before saving.', data: { code: 'PRODUCT_UPDATE_CONFLICT', field: 'updated_at', product_id: current.id } })
  }
  if (patch.stay && Object.hasOwn(patch.stay, 'accessibility')) invalid('Use the home accessibility operation to author accessibility information')
  if (patch.stay?.expected_questions_revision !== undefined && patch.stay.questions === undefined) invalidStayField('expected_questions_revision', 'stay.expected_questions_revision is only sent with stay.questions')
  if (patch.stay?.questions !== undefined && !current.stay) invalid('Only a place to stay takes stay settings')
  const previousUpdate = Date.parse(current.updated_at)
  const requestedUpdate = Date.parse(input.now)
  if (!Number.isFinite(previousUpdate) || !Number.isFinite(requestedUpdate)) throw new Error('The Product update timestamp is invalid')
  const now = new Date(Math.max(requestedUpdate, previousUpdate + 1)).toISOString()
  const productId = current.id
  const variantsMode = patchListMode(patch.variants_mode, patch.variants, 'variants')
  const suppliedVariants = patch.variants ?? []
  const suppliedIds = new Set<string>()
  for (const [index, variant] of suppliedVariants.entries()) {
    if (!variant || typeof variant !== 'object' || Array.isArray(variant)) invalid(`variants[${index}] must be an object`)
    if (variant.id && suppliedIds.has(variant.id)) invalid(`variants[${index}].id is repeated`)
    if (variant.id) suppliedIds.add(variant.id)
  }
  const variants: ProductVariantInput[] = variantsMode === 'replace'
    ? []
    : current.variants.map(variant => ({ ...variantInput(variant), prices: variant.prices.map(priceInput) }))
  for (const [index, supplied] of suppliedVariants.entries()) {
    const mergedVariant = mergeVariantPatch(supplied, current.variants.find(variant => variant.id === supplied.id), `variants[${index}]`)
    const at = supplied.id ? variants.findIndex(variant => variant.id === supplied.id) : -1
    if (at < 0) variants.push(mergedVariant)
    else variants[at] = mergedVariant
  }
  let details: Product['details']
  try { details = patchProductDetails(patch.kind ?? current.kind, current.details, patch.details, patch.details_mode) }
  catch (error) { if (!(error instanceof ProductDetailError)) throw error; invalid(error.message) }
  const answers = current.stay ? plannedAmenityAnswers(current.stay.amenity_answers, patch.stay ?? {}) : undefined
  if (answers) for (const code of STAY_ALARM_AMENITIES) {
    const key = STAY_ALARM_DETAIL_KEYS[code]
    if (stayAmenityAvailability(answers, code) !== true && !Object.hasOwn(patch.details ?? {}, key)) Reflect.deleteProperty(details, key)
  }
  const merged: CreateProductInput = {
    kind: patch.kind ?? current.kind,
    name: patch.name ?? current.name,
    description: patch.description ?? current.description,
    active: patch.active ?? current.active,
    order_url: patch.order_url === undefined ? current.order_url : patch.order_url,
    unit_label: patch.unit_label === undefined ? current.unit_label : patch.unit_label,
    marketing_features: patch.marketing_features ?? current.marketing_features,
    metadata: patch.metadata ?? current.metadata,
    tax_code: patch.tax_code === undefined ? current.tax_code : patch.tax_code,
    options: patch.options ?? current.options,
    processing_days: patch.processing_days === undefined ? current.processing_days : patch.processing_days,
    made_to_order_days: patch.made_to_order_days === undefined ? current.made_to_order_days : patch.made_to_order_days,
    variants,
    details,
    // The location a home is at is fixed: a patch naming another one is refused, never merged.
    stay: current.stay ? { ...current.stay, ...patch.stay, ...retypedGroup(current.stay, patch.stay), amenity_answers: answers, amenities: answers!.filter(answer => answer.available).map(answer => answer.code), location_id: current.stay.location_id } : patch.stay as CreateProductInput['stay'],
  }
  const patchedLocation = (patch.stay as { location_id?: unknown } | undefined)?.location_id
  if (current.stay && patchedLocation !== undefined && patchedLocation !== current.stay.location_id) conflict('A place to stay keeps its location; create a new place to stay instead')
  if ((current.kind === 'stay') !== (merged.kind === 'stay')) invalid('A place to stay keeps its kind, and another kind cannot become one; create a new place to stay instead')
  const kindBlock = productKindChangeBlock(current, merged.kind)
  if (kindBlock) throw new HTTPError({ statusCode: 409, statusMessage: platformText(input.locale ?? 'en', kindBlock === 'bookings' ? 'cms.kind_unavailable_with_bookings' : 'cms.kind_unavailable_with_goods'),
    data: { code: 'PRODUCT_KIND_CHANGE_BLOCKED', field: 'kind', product_id: current.id, reason: kindBlock } })
  const planned = await planProduct(db, organizationId, merged, {
    organizationId: input.organizationId, locale: input.locale, existingId: productId, existingSlug: nextSlug, organization: input.organization,
    takenSlugs: input.takenSlugs,
    idOwners: input.idOwners ?? (variants.every(variant => !variant.id || current.variants.some(saved => saved.id === variant.id))
      ? new Map(current.variants.map(variant => [variant.id, `${organizationId}:${current.id}`])) : undefined),
    knownSlugs: input.knownSlugs,
    stayResponsibility: current.stay ? { assigned_member_id: current.stay.assigned_member_id, calendar_rules: current.stay.calendar_rules, confirmation_mode: current.stay.confirmation_mode } : undefined,
  })
  planned.source = current.source
  assertVariantPricesConsistent(planned)
  const { homeToday, requireAirbnbAcceptable, seasonalNightPricesQuery, seasonalPriceHome, touchesAirbnbSettings } = await import('~/server/domain/stays')
  // Changing the direct booking method must not restate Airbnb's settings.
  const resendListing = patch.stay?.confirmation_mode === undefined || patch.stay.calendar_rules !== undefined
  const airbnbSettings = touchesAirbnbSettings({ stay: planned.stay ?? undefined, details: planned.details }, { stay: current.stay ?? undefined, details: current.details }, patch.variants === undefined ? (input.homeEdit ? input.homeEdit.submittedRules : patch.stay?.calendar_rules) : undefined, resendListing, input.partialRules)
  await requireAirbnbAcceptable(db, organizationId, current.id, planned, airbnbSettings, input.locale ?? 'en')

  if (current.publications.some(publication => publication.organization_id === organizationId && publication.published)) await assertStayBookable(db, organizationId, { ...current, ...planned })

  const comparableCurrent: Record<string, unknown> = {
    ...current,
    variants: current.variants.map(variant => ({ ...variantInput(variant), prices: variant.prices.map(priceInput) })),
    stay: planned.stay && current.stay ? Object.fromEntries(Object.keys(planned.stay).map(key => [key, current.stay![key as keyof ProductStayConfig]])) : current.stay,
  }
  const changedFields: string[] = [...(input.additionalChangedFields ?? []), ...(nextSlug !== current.slug ? ['slug'] : [])]
  for (const field of ['kind', 'name', 'description', 'active', 'order_url', 'unit_label', 'marketing_features', 'metadata', 'tax_code', 'options', 'processing_days', 'made_to_order_days', 'variants', 'details', 'stay'] as const) {
    if (await creationRequestHash(planned[field]) !== await creationRequestHash(comparableCurrent[field])) changedFields.push(field)
  }

  const keptVariants = d1JsonArray(planned.variants.map(variant => variant.id))
  const bookingFields = Object.keys(patch.stay ?? {})
  if (!bookingFields.includes('calendar_rules') && STAY_REQUEST_EXCEPTION_FIELDS.some(field => planned.stay?.calendar_rules?.[field] !== current.stay?.calendar_rules?.[field])) bookingFields.push('calendar_rules')

  // A patch that says nothing about variants says nothing about money. Its
  // prices keep their rows, their identity and their scopes; only a caller
  // that restated the variants is describing the offers.
  const writesPrices = patch.variants !== undefined
  const keptPrices = d1JsonArray(planned.variants.flatMap(variant => variant.prices.map(price => price.id)))
  const currentPriceIds = new Set(current.variants.flatMap(variant => variant.prices.map(price => price.id)))
  const suppliedPriceIds = new Set(suppliedVariants.flatMap(variant => (variant.prices ?? []).map(price => price.id).filter((id): id is string => Boolean(id))))
  const priceIds = new Set(planned.variants.flatMap(variant => variant.prices)
    .filter(price => !currentPriceIds.has(price.id) || suppliedPriceIds.has(price.id)).map(price => price.id))
  const variantIds = new Set(planned.variants.filter(variant => {
    const before = current.variants.find(candidate => candidate.id === variant.id)
    return !before || variant.name !== before.name || variant.sku !== before.sku || variant.active !== before.active || variant.sort_order !== before.sort_order
      || PRODUCT_VARIANT_GOODS_FIELDS.some(field => JSON.stringify(variant[field]) !== JSON.stringify(before[field]))
  }).map(variant => variant.id))
  const writes: BatchQuery[] = changedFields.length ? [
    // Only explicit replacement removes prices; merged omissions remain in the plan.
    ...(writesPrices
      ? [{ query: 'DELETE FROM prices WHERE organization_id = ? AND product_variant_id IN (SELECT id FROM product_variants WHERE organization_id = ? AND product_id = ?) AND stay_date IS NULL AND weekend = 0 AND id NOT IN (SELECT value FROM json_each(?))', params: [organizationId, organizationId, productId, keptPrices] }]
      : []),
    // Variants are UPSERTED, never dropped and recreated:
    // bookings reference variant identity, and recreating a variant under a
    // fresh id is the same as deleting it as far as they are concerned. Only
    // rows the caller actually removed are deleted — and a booking RESTRICTS
    // that delete, so a booking taken after the check above raises here and
    // takes the whole rewrite down with it. Keeping the variant row while the
    // statements around it deleted its prices would preserve an id and nothing
    // it meant.
    { query: 'DELETE FROM product_variants WHERE organization_id = ? AND product_id = ? AND id NOT IN (SELECT value FROM json_each(?))', params: [organizationId, productId, keptVariants] },
    ...productWrites(organizationId, planned, input.actor, now, 'upsert', {
      writePrices: writesPrices, priceIds, variantIds,
      // A home's type and group are saved together, as a type sent alone can change its group.
      stayFields: [...new Set([...Object.keys(patch.stay ?? {}), ...(['property_type', 'property_type_group'].some(field => Object.hasOwn(patch.stay ?? {}, field)) ? ['property_type', 'property_type_group'] : [])])] as (keyof ProductStayConfig)[],
      // A narrow edit still restates the Product it read, including its details.
      expectedUpdatedAt: current.updated_at,
    }),
    // A home's questions are replaced whole by the booking writer, against the revision the caller read.
    ...await stayBookingWrites(db, { organizationId, planned, actorId: input.actor.actorId, env: input.env,
      edit: { fields: bookingFields, questions: patch.stay?.questions, expectedQuestionsRevision: patch.stay?.expected_questions_revision } }),
  ] : [{
    // An unchanged save still names the Product it read, but must not
    // replace its revision, editor or child rows merely to check that fact.
    // The deliberately invalid timestamp uses the existing atomic Product
    // conflict signal, including when the original row was deleted.
    query: `INSERT INTO products (id, organization_id, kind, name, slug, updated_at, created_by, updated_by)
      SELECT ?, ?, ?, ?, ?, NULL, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM products WHERE organization_id = ? AND id = ? AND updated_at = ?)`,
    params: [productId, organizationId, planned.kind, planned.name, planned.slug, input.actor.actorId, input.actor.actorId, organizationId, productId, current.updated_at],
  }]
  if (patch.stock) {
    // Stock counts ride the product's own batch: variants named by their option values get the ids this save plans for them.
    const { inventoryLevelQueries } = await import('~/server/domain/goods')
    writes.push(...inventoryLevelQueries({ organizationId, productId, actorId: input.actor.actorId, now, levels: patch.stock.levels.map((level, index) => {
      const variant = planned.variants.find(entry => JSON.stringify(entry.option_values ?? []) === JSON.stringify(level.option_values))
      if (!variant) invalid(`stock.levels[${index}] names a variant this product does not have`)
      return { product_variant_id: variant.id, location_id: patch.stock!.location_id, available: level.available }
    }) }))
  }
  const slugRedirectQueries: BatchQuery[] = []
  if (nextSlug !== current.slug) {
    const locales = await queryAll<{ locale: string; is_source: number }>(db,
      "SELECT locale, is_source FROM organization_locales WHERE organization_id = ? AND status = 'published'",
      [organizationId])
    const sourceLocale = locales.find(row => row.is_source === 1)?.locale ?? await getSourceLocale(db, organizationId)
    const oldPresentation = presentationForProduct({ kind: current.kind })
    const newPresentation = presentationForProduct({ kind: planned.kind })
    const pairs: SlugRenamePair[] = []
    const oldIsSite = hasSiteProductPage(current.kind)
    const newIsSite = hasSiteProductPage(planned.kind)
    if (oldIsSite && newIsSite) {
      const oldPath = oldPresentation.productPath('', current.slug)
      const newPath = newPresentation.productPath('', nextSlug)
      for (const row of locales) {
        pairs.push({
          locale: row.locale,
          oldPath: row.is_source ? oldPath : `/${row.locale}${oldPath}`,
          newPath: row.is_source ? newPath : `/${row.locale}${newPath}`,
        })
      }
    } else {
      const locs = await queryAll<{ slug: string }>(db, `
        SELECT bl.slug
          FROM product_locations pl
          JOIN business_locations bl ON bl.id = pl.location_id AND bl.organization_id = pl.organization_id
         WHERE pl.organization_id = ? AND pl.product_id = ? AND pl.published = 1 AND bl.status = 'active'
      `, [organizationId, productId])
      const oldPaths = oldIsSite
        ? [oldPresentation.productPath('', current.slug)]
        : locs.map(loc => oldPresentation.productPath(loc.slug, current.slug))
      const newPath = newIsSite
        ? newPresentation.productPath('', nextSlug)
        : locs[0] ? newPresentation.productPath(locs[0].slug, nextSlug) : null
      for (let i = 0; i < oldPaths.length; i++) {
        const target = newIsSite ? newPath : newPresentation.productPath(locs[i]!.slug, nextSlug)
        if (target) pairs.push({ locale: sourceLocale, oldPath: oldPaths[i]!, newPath: target })
      }
    }
    if (pairs.length) slugRedirectQueries.push(...prepareSlugRenameRedirects({ organizationId, pairs, now }))
  }
  // Its translations keep only the new kind's details, in the same write.
  const otherKindPaths = planned.kind === current.kind ? [] : allProductDetailFields().filter(field => field.localizable && !field.kinds.includes(planned.kind)).map(field => `$.details.${field.key}`)
  writes.push(
    ...(otherKindPaths.length ? [{
      query: `UPDATE content_documents SET metadata_json = json_remove(metadata_json, ${otherKindPaths.map(() => '?').join(', ')}), updated_at = ?, updated_by = ?
        WHERE organization_id = ? AND kind = 'resource' AND row_role = 'representation' AND resource_type = 'product' AND resource_id = ? AND (${otherKindPaths.map(() => 'json_type(metadata_json, ?) IS NOT NULL').join(' OR ')})`,
      params: [...otherKindPaths, now, input.actor.actorId, organizationId, productId, ...otherKindPaths],
    }] : []),
    ...(planned.kind === 'stay' && patch.stay && Object.hasOwn(patch.stay, 'beds') ? [stayBedAllocationGuardQuery(organizationId, productId)] : []),
    ...slugRedirectQueries,
    ...input.cacheInvalidations,
  )
  if (planned.stay && (writesPrices || airbnbSettings?.availability)) {
    const location = await queryFirst<{ timezone: string }>(db, 'SELECT timezone FROM business_locations WHERE organization_id = ? AND id = ?', [organizationId, planned.stay.location_id])
    if (!location) throw new Error(`Home ${productId} has no booking location`)
    // A seasonal rule's price is a percent of the listing's, so its coming nights move with it.
    const [variant] = planned.variants
    const currency = input.organization?.currency ?? await organizationDefaultCurrency(db, organizationId)
    const base = selectPrice(variant!.prices, { currency, location_id: planned.stay.location_id })
    const from = homeToday(location.timezone)
    writes.push(base ? seasonalNightPricesQuery(JSON.stringify([seasonalPriceHome({ product_id: productId, variant_id: variant!.id, currency: base.currency, base_price_minor: base.unit_amount, min_nights: planned.stay.min_nights, calendar_rules: planned.stay.calendar_rules })]),
      { organizationId, actorId: input.actor.actorId, now, from }) : {
      query: `DELETE FROM prices WHERE organization_id = ? AND product_variant_id = ? AND stay_date IN (SELECT n.date FROM product_nights n JOIN seasonal_rules r ON r.id = n.seasonal_rule_id
        WHERE n.organization_id = ? AND n.product_id = ? AND n.date >= ? AND r.price_change_percent IS NOT NULL)`,
      params: [organizationId, variant!.id, organizationId, productId, from],
    })
    writes.push(pendingConnectedChannelCalendarQuery(organizationId, productId, location.timezone, now))
  }
  return { writes, keptVariants, product: planned, airbnbSettings, changedFields, updatedAt: changedFields.length ? now : current.updated_at }
}

const variantInput = (variant: ProductVariant) => ({
  id: variant.id, name: variant.name, sku: variant.sku, active: variant.active, sort_order: variant.sort_order,
  ...variantGoods(variant),
})

function variantGoods(variant: ProductVariantGoods): ProductVariantGoods {
  return { option_values: variant.option_values, media_asset_id: variant.media_asset_id, weight_grams: variant.weight_grams, length_mm: variant.length_mm,
    width_mm: variant.width_mm, height_mm: variant.height_mm, hs_code: variant.hs_code, country_of_origin: variant.country_of_origin,
    inventory_tracked: variant.inventory_tracked, inventory_policy: variant.inventory_policy }
}

const VARIANT_GOODS_COLUMNS = PRODUCT_VARIANT_GOODS_FIELDS.join(', ')
const VARIANT_GOODS_PLACEHOLDERS = PRODUCT_VARIANT_GOODS_FIELDS.map(() => '?').join(', ')

function variantGoodsParams(variant: ProductVariantGoods): unknown[] {
  return [JSON.stringify(variant.option_values), variant.media_asset_id, variant.weight_grams, variant.length_mm, variant.width_mm, variant.height_mm,
    variant.hs_code, variant.country_of_origin, variant.inventory_tracked ? 1 : 0, variant.inventory_policy]
}

function mapVariantGoods(row: Row): ProductVariantGoods {
  const number = (value: unknown) => value === null ? null : Number(value)
  return {
    option_values: parseOptionValues(String(row.option_values)), media_asset_id: row.media_asset_id === null ? null : String(row.media_asset_id),
    weight_grams: number(row.weight_grams), length_mm: number(row.length_mm), width_mm: number(row.width_mm), height_mm: number(row.height_mm),
    hs_code: row.hs_code === null ? null : String(row.hs_code), country_of_origin: row.country_of_origin === null ? null : String(row.country_of_origin),
    inventory_tracked: Number(row.inventory_tracked) === 1, inventory_policy: String(row.inventory_policy) as InventoryPolicy,
  }
}

/**
 * A product's options and fulfilment days. Options are a physical item's
 * (Shopify's): each variant names one value per option, every variant a
 * distinct combination. Other kinds are sold one way per variant name.
 */
/** What only a physical item carries: options, shipping times, and variants with option values, stock or a parcel. */
function carriesGoods(goods: { options: readonly unknown[]; processing_days: number | null; made_to_order_days: number | null }, variants: readonly Pick<ProductVariantGoods, 'option_values' | 'inventory_tracked' | 'weight_grams'>[]): boolean {
  return goods.options.length > 0 || goods.processing_days !== null || goods.made_to_order_days !== null
    || variants.some(variant => variant.option_values.length > 0 || variant.inventory_tracked || variant.weight_grams !== null)
}

const BOOKED_KINDS: readonly ProductKind[] = ['experience', 'service', 'table']
/**
 * Why a product cannot become another kind, or null when it can. Its details the
 * new kind has no field for are removed in the same write; its bookings and its
 * goods are not, because a table's seatings, a session's bookings and an item's
 * stock mean nothing to another kind and are not this edit's to discard.
 */
export function productKindChangeBlock(product: Pick<Product, 'kind' | 'booking' | 'options' | 'processing_days' | 'made_to_order_days' | 'variants'>, kind: ProductKind): 'bookings' | 'goods' | null {
  if (kind === product.kind) return null
  if (product.booking && (!BOOKED_KINDS.includes(kind) || (kind === 'table') !== (product.kind === 'table'))) return 'bookings'
  if (product.kind === 'item' && carriesGoods(product, product.variants)) return 'goods'
  return null
}

function planGoods(kind: ProductKind, input: Pick<CreateProductInput, 'options' | 'processing_days' | 'made_to_order_days'>, variants: readonly ProductVariantGoods[]) {
  const parsedOptions = productOptionsSchema.safeParse(input.options ?? [])
  if (!parsedOptions.success) invalid(`options: ${parsedOptions.error.issues[0]?.message ?? 'invalid'}`)
  const options = parsedOptions.data
  const days = (value: unknown, field: string) => {
    if (value === undefined || value === null) return null
    if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 365) invalid(`${field} must be 0–365 business days`)
    return value as number
  }
  const goods = { options, processing_days: days(input.processing_days, 'processing_days'), made_to_order_days: days(input.made_to_order_days, 'made_to_order_days') }
  if (kind !== 'item') {
    if (carriesGoods(goods, variants)) invalid('Only a physical item has options, shipping times, stock and parcels')
    return goods
  }
  const seen = new Set<string>()
  variants.forEach((variant, index) => {
    if (!optionValuesMatch(options, variant.option_values)) invalid(`variants[${index}].option_values must name one value of each option, in order`)
    const key = JSON.stringify(variant.option_values)
    if (seen.has(key)) invalid(`variants[${index}] repeats the option values of another variant`)
    seen.add(key)
  })
  return goods
}
const priceInput = (price: Price): PriceInput => ({
  id: price.id, unit_amount: price.unit_amount, currency: price.currency, location_id: price.location_id, active: price.active,
  type: price.type, recurring_interval: price.recurring_interval, recurring_interval_count: price.recurring_interval_count,
  tax_behavior: price.tax_behavior, compare_at_unit_amount: price.compare_at_unit_amount,
  valid_from_at: price.valid_from_at, valid_until_at: price.valid_until_at, source: price.source,
})

/**
 * An edit names what changes. A variant restated with its id keeps every field
 * it does not restate; its prices merge by id, so a price restated with its id
 * keeps its row — payments and checkout holds reference price ids — and its
 * unstated fields, and a price left out is kept. A variant or price without an
 * id is new, and must say what it is.
 */
function mergeVariantPatch(supplied: ProductVariantPatchInput, current: ProductVariant | undefined, field: string): ProductVariantInput {
  const pricesMode = patchListMode(supplied.prices_mode, supplied.prices, `${field}.prices`)
  const suppliedPriceIds = new Set<string>()
  for (const [index, price] of (supplied.prices ?? []).entries()) {
    if (!price || typeof price !== 'object' || Array.isArray(price)) invalid(`${field}.prices[${index}] must be an object`)
    if (price.id && suppliedPriceIds.has(price.id)) invalid(`${field}.prices[${index}].id is repeated`)
    if (price.id) suppliedPriceIds.add(price.id)
  }
  if (!current) {
    if (supplied.id) invalid(`${field}.id ${supplied.id} does not belong to this product`)
    if (typeof supplied.name !== 'string') invalid(`${field}.name is required for a new variant`)
    for (const [index, price] of (supplied.prices ?? []).entries()) {
      if (price.id) invalid(`${field}.prices[${index}].id names a price this product does not have`)
      if (typeof price.unit_amount !== 'number') invalid(`${field}.prices[${index}].unit_amount is required for a new price`)
    }
    return supplied as ProductVariantInput
  }
  const base = variantInput(current)
  // Prices merge by id: a restated price is updated in place, a new one is
  // added, and a price left unstated is kept unless replacement was explicit.
  const prices = pricesMode === 'replace' ? [] : current.prices.map(priceInput)
  for (const [index, price] of (supplied.prices ?? []).entries()) {
    const existing = price.id ? current.prices.find(candidate => candidate.id === price.id) : undefined
    const at = price.id ? prices.findIndex(candidate => candidate.id === price.id) : -1
    if (price.id && !existing) invalid(`${field}.prices[${index}].id ${price.id} does not belong to variant ${current.id}`)
    // An empty amount is no price in that scope: it retires the one there and adds nothing.
    if (price.unit_amount === null) {
      if (existing) prices[at] = { ...priceInput(existing), active: false }
      continue
    }
    if (!existing && typeof price.unit_amount !== 'number') invalid(`${field}.prices[${index}].unit_amount is required for a new price`)
    const merged = existing ? { ...priceInput(existing), ...definedFields(price) } : price as PriceInput
    if (at < 0) prices.push(merged)
    else prices[at] = merged
  }
  return { ...base, ...definedFields(supplied), prices }
}

function patchListMode(mode: unknown, values: unknown, field: string): 'merge' | 'replace' {
  if (mode !== undefined && mode !== 'merge' && mode !== 'replace') invalid(`${field}_mode must be merge or replace`)
  if (mode !== undefined && values === undefined) invalid(`${field} is required when ${field}_mode is supplied`)
  if (values !== undefined && !Array.isArray(values)) invalid(`${field} must be an array`)
  return mode === 'replace' ? 'replace' : 'merge'
}

/** The fields a patch actually states; `undefined` is absence, `null` is a value. */
function definedFields<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>
}

/**
 * The variants a patch would remove that anything has ever been booked on.
 *
 * One question for however many products are being edited: the message the
 * merchant reads. The delete statements carry the same rule themselves, so a
 * booking taken between this read and the write is kept either way.
 */
async function bookedRemovals(db: DbClient, organizationId: string, products: Array<{ productId: string; keptVariants: string }>): Promise<string[]> {
  if (products.length === 0) return []
  // One statement for however many products: each entry carries its own kept
  // list, so a hundred-product reconcile asks once rather than a hundred times.
  const payload = JSON.stringify(products.map(entry => ({ product_id: entry.productId, kept: entry.keptVariants })))
  const booked = await queryAll<{ name: string }>(db, `
    SELECT v.name FROM json_each(?) entry
    JOIN product_variants v ON v.product_id = entry.value ->> '$.product_id' AND v.organization_id = ?
    WHERE v.id NOT IN (SELECT value FROM json_each(entry.value ->> '$.kept'))
      AND EXISTS (SELECT 1 FROM bookings b WHERE b.product_variant_id = v.id)
  `, [payload, organizationId])
  return booked.map(row => row.name)
}

type StayRoomDetail = { roomId: string; expectedDetailsVersion: number | null; accessibility?: StayRoomAccessibility } & Partial<Pick<StayPhotoRoom, 'sleeping_arrangements' | 'private_attached_bathroom' | 'amenities'>>
/** A home's photo rooms written in one Product transaction. A new room's details carry no version; its id is made before the batch. */
export type StayRoomsWrite = {
  removed: string[]
  created: Array<{ id: string; type: StayPhotoRoomType }>
  details: StayRoomDetail[]
  /** Each photo leaves the room it is in (from) for another, or for Additional photos (to null). */
  photos: Array<{ photo_id: string; from: string | null; to: string | null }>
}

export async function updateProduct(db: DbClient, input: {
  organizationId: string
  productId: string
  patch: UpdateProductInput
  /** An MCP edit names individual rules. The host editors submit complete snapshots. */
  mergeCalendarRules?: boolean
  actor: Actor
  env: CloudflareEnv
  allowHomeActivation?: boolean
  booking?: { data: ProductBookingSetupInput; env: CloudflareEnv }
  idempotencyKey?: string
  /** updateStayHome completes once after its optional location timezone write. */
  deferStayNightPush?: { nights: boolean; settings: AirbnbSettingSections | null; submittedRules: unknown }
  /** Only fields committed by this Product patch advance the import's edit guard. */
  stayImport?: StayImportWrite
  /** A home's photo rooms: added, removed, their details and their photos, all in this Product transaction. */
  stayRooms?: StayRoomsWrite
  /** Listing accessibility answers use the Product version and the same photo transaction as room evidence. */
  stayAccessibilityUpdate?: { expectedUpdatedAt: string; answers: StayHomeAccessibility[] }
  /** A saved booking's settings changed field by field and its weekly times, written in this batch. */
  bookingChange?: { patch: Parameters<typeof import('~/server/utils/availability').planBookingChange>[1]['patch']; weekly?: { locationId: string; slots: unknown } }
  /** Writes another part of this record planned for the same operation, such as a home's arrival guide, with the request they came from for the retry key. */
  additionalWrites?: { writes: BatchQuery[]; request: unknown; includesHomeClock?: boolean }
  /** The language a refusal of the write is told in: the dashboard reader's; the assistant and an import read English. */
  locale?: string
}): Promise<ProductUpdate> {
  const env = input.env
  if (input.patch.stay && Object.hasOwn(input.patch.stay, 'unit_with_product_id')) {
    if (Object.keys(input.patch).some(key => key !== 'stay' && key !== 'updated_at') || Object.keys(input.patch.stay).some(key => key !== 'unit_with_product_id') || input.booking || input.stayRooms || input.stayAccessibilityUpdate) invalid('Change the shared availability on its own: send stay.unit_with_product_id without other changes.')
    const { setStayUnit, stayAccessFor } = await import('~/server/domain/stays')
    const { resolveMembership, memberAccessPrincipal } = await import('~/server/utils/member-access')
    const membership = await resolveMembership(env, { organizationId: input.organizationId, userId: input.actor.actorId })
    if (!membership) throw new HTTPError({ statusCode: 403, message: 'This operation requires access to both homes' })
    const access = await stayAccessFor(memberAccessPrincipal(membership, { env }))
    const result = await setStayUnit(db, env, access, input.productId, input.patch.stay.unit_with_product_id, input.locale)
    return { ...await getProduct(db, input.organizationId, input.productId), airbnb_unsynced: result.airbnb_unsynced, channel_push: result.channel_push }
  }
  const rooms = input.stayRooms
  const roomDetails = rooms?.details ?? []
  const homeUpdate = input.stayAccessibilityUpdate
  let photoPlan: Awaited<ReturnType<typeof prepareArrangeProductPhotos>> | undefined
  if (rooms && (Object.keys(input.patch).length || input.booking || input.bookingChange || input.additionalWrites)) invalid('Rooms cannot be combined with unrelated product edits')
  if (homeUpdate && (rooms || Object.keys(input.patch).length || input.booking || input.bookingChange || input.additionalWrites)) invalid('Home accessibility cannot be combined with unrelated product edits')
  if (homeUpdate && (!homeUpdate.answers.length || !homeUpdate.answers.every(isStayHomeAccessibility) || new Set(homeUpdate.answers.map(answer => answer.feature)).size !== homeUpdate.answers.length || typeof homeUpdate.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(homeUpdate.expectedUpdatedAt)))) invalid('Home accessibility needs a valid answer and the Product updated_at value')
  const { pushStayHomeChannel, airbnbUnsyncedProductSave } = await import('~/server/domain/stays')
  const partialRules = input.mergeCalendarRules ? input.patch.stay?.calendar_rules ?? undefined : undefined
  let reprice = false
  let settings: AirbnbSettingSections | null = null
  let before: Product | null = null
  const complete = async (product: Product, alreadyQueued = false): Promise<ProductUpdate> => {
    if ((product.kind === 'stay' && input.patch.stay?.assigned_member_id !== undefined)
      || input.booking?.data.assigned_member_id !== undefined) {
      await publishAccessInvalidation(env, { organizationId: input.organizationId })
      if (product.kind !== 'stay') await publishBusinessInvalidation(env, input.organizationId)
    }
    let channelPush: ChannelPushCompletion = null
    if (product.kind === 'stay' && (reprice || settings !== null) && !input.deferStayNightPush) {
      if (!env) throw new HTTPError({ statusCode: 503, message: 'The saved home requires its organization environment to update the channel', data: { code: 'ORGANIZATION_ENVIRONMENT_REQUIRED', field: 'env', committed: true, product_id: product.id, updated_at: product.updated_at } })
      channelPush = await pushStayHomeChannel(db, env, { organizationId: input.organizationId, actorId: input.actor.actorId, manage: true }, product, { nights: reprice, settings, partial: partialRules }, alreadyQueued)
    }
    return completeChannelPush(channelPush, { product_id: product.id, updated_at: product.updated_at }, async () => {
      if (photoPlan) await photoPlan.complete()
      if (product.kind === 'stay') await publishBusinessInvalidation(env, input.organizationId)
      await publishStayProducts(env, [product])
      return { ...product, airbnb_unsynced: await airbnbUnsyncedProductSave(db, env, { organizationId: input.organizationId, actorId: input.actor.actorId, manage: true }, product, before, input.patch) }
    })
  }
  const dedupeKey = input.idempotencyKey ? `product-update:${input.organizationId}:${input.productId}:${input.idempotencyKey}` : null
  // The host PATCH has no request key. Its product.updated receipt belongs to one saved revision.
  const rulesEdit = !dedupeKey && !input.stayImport && input.patch.stay?.calendar_rules !== undefined
  const rulesKey = (revision: string) => `product-rules:${input.organizationId}:${input.productId}:${revision}`
  const requestHash = rulesEdit ? await creationRequestHash({ actor: input.actor.actorId, patch: { ...input.patch, updated_at: undefined } })
    : dedupeKey ? await creationRequestHash({ patch: input.patch, booking: input.booking?.data ?? null, ...(rooms ? { stayRooms: rooms } : {}), ...(input.bookingChange ? { bookingChange: input.bookingChange } : {}), ...(input.additionalWrites ? { additional: input.additionalWrites.request } : {}), ...(homeUpdate ? { stayAccessibilityUpdate: homeUpdate } : {}) }) : null
  const replay = async () => {
    if (!dedupeKey) return null
    const record = await readCreationRecord(db, dedupeKey)
    if (!record) return null
    if (record.requestHash !== requestHash || record.entityId !== input.productId) conflict('This idempotency key belongs to a different product update')
    const product = await getProduct(db, input.organizationId, input.productId)
    if (product.kind === 'stay') {
      const completion = readProductChannelCompletion(record.metadata.channel_completion, product)
      reprice = completion.nights
      settings = completion.settings
      await reportBillingUsage(env, db, input.organizationId, { committed: true })
    }
    return product
  }
  const earlier = await replay()
  if (earlier) return complete(earlier)
  if (input.booking && !dedupeKey) invalid('An idempotency key is required when configuring bookable sessions')
  const currentPlan = prepareOrganizationProduct(input.organizationId, input.productId)
  const currentRows = await executeBatch(db, [...currentPlan.queries, homeMessagesQuery(input.organizationId, input.productId), {
    query: ORGANIZATION_PRODUCT_FACTS_SQL, params: [input.organizationId],
  }], { operation: 'Read product update facts' })
  const current = currentPlan.read(currentRows.slice(0, currentPlan.queries.length))[0] ?? notFound('Product not found')
  before = current
  const organization = organizationProductFactsFrom(input.organizationId, currentRows.at(-1)!.results[0] as { default_currency: string; vertical: string } | undefined)
  const roomChanged = (): never => {
    throw new HTTPError({ statusCode: 409, statusMessage: 'The room or listing changed while you were editing. Nothing was changed; reload the room and try again.', data: { code: 'ROOM_DETAILS_CHANGED', field: 'expected_details_version', product_id: input.productId } })
  }
  const homeChanged = (): never => {
    throw new HTTPError({ statusCode: 409, statusMessage: 'The listing changed while you were editing. Nothing was changed; reload the accessibility information and try again.', data: { code: 'STAY_ACCESSIBILITY_CHANGED', field: 'updated_at', product_id: input.productId } })
  }
  if (homeUpdate && (!current.stay || current.updated_at !== homeUpdate.expectedUpdatedAt)) homeChanged()
  const roomsNow = current.stay?.photo_rooms ?? []
  if (rooms && (rooms.removed.some(id => !roomsNow.some(room => room.id === id))
    || roomDetails.some(detail => detail.expectedDetailsVersion !== null && !roomsNow.some(room => room.id === detail.roomId && room.details_version === detail.expectedDetailsVersion))
    || rooms.photos.some(photo => (roomsNow.find(room => room.photo_ids.includes(photo.photo_id))?.id ?? null) !== photo.from))) roomChanged()
  // Evidence for every true answer this write makes, the listing's and its rooms'.
  const evidence = [...new Set([...(homeUpdate?.answers ?? []), ...roomDetails.flatMap(detail => detail.accessibility ? [detail.accessibility] : [])]
    .filter(answer => answer.available === true).flatMap(answer => answer.photo_ids))]
  if (evidence.length) {
    const images = await hydrateMediaAssetRefs(db, { organizationId: input.organizationId, refs: evidence.map(asset_id => ({ asset_id })), allowedKinds: ['image'], fieldName: 'accessibility.photo_ids' })
    if (images.some(image => !image.public_url.trim())) throw new HTTPError({ statusCode: 400, statusMessage: 'accessibility.photo_ids must reference images with a public URL', data: { field: 'accessibility.photo_ids' } })
    const photos = ((await readProductPhotos(db, { organizationId: input.organizationId, productIds: [input.productId] })).get(input.productId) ?? []).map(photo => photo.asset_id)
    const additions = evidence.filter(id => !photos.includes(id))
    if (additions.length) {
      const membership = await resolveMembership(env, { organizationId: input.organizationId, userId: input.actor.actorId })
      if (!membership) throw new HTTPError({ statusCode: 403, statusMessage: 'Organization membership is required to attach accessibility photos' })
      photoPlan = await prepareArrangeProductPhotos(db, { organizationId: input.organizationId, productId: input.productId, env, principal: memberAccessPrincipal(membership, { env }), from: photos, to: [...photos, ...additions] })
    }
  }
  // Only the current Product read supplies global facts. A room contributes
  // additions, never a stale replacement of the listing's amenity set.
  const roomAmenities = roomDetails.filter(detail => detail.amenities !== undefined)
  const patch: UpdateProductInput = !roomAmenities.length ? { ...input.patch } : {
    stay: { amenities: [...new Set([...current.stay!.amenities, ...roomAmenities.flatMap(detail => detail.amenities!)])] },
  }
  // Merge against the same revision we write, after hashing the caller's unmodified request for replay.
  if (partialRules && current.stay) {
    const stored = current.stay.calendar_rules
    const calendar_rules = { ...stored, ...partialRules }
    if (partialRules.standard_fees) calendar_rules.standard_fees = { ...stored?.standard_fees, ...partialRules.standard_fees }
    patch.stay = { ...patch.stay, calendar_rules }
  }
  const additionalChangedFields = input.booking ? ['booking'] : []
  for (const answer of homeUpdate?.answers ?? []) {
    const existing = current.stay!.accessibility.find(stored => stored.feature === answer.feature)
    const before = existing?.available === null ? null : existing ?? null
    const after = answer.available === null ? null : answer
    if (await creationRequestHash(before) !== await creationRequestHash(after) && !additionalChangedFields.includes('stay.accessibility')) additionalChangedFields.push('stay.accessibility')
  }
  const now = new Date().toISOString()
  // Sleeping/privacy facts have their own room version and live inventory
  // guard. Only room amenity assignments also author the Product's global set.
  const plan = rooms && !roomAmenities.length ? null : await planProductUpdate(db, {
    organizationId: input.organizationId, current, patch, actor: input.actor, now,
    env: input.env, booking: input.booking?.data, additionalChangedFields, organization, locale: input.locale, homeEdit: input.deferStayNightPush, partialRules,
    cacheInvalidations: rooms ? [publicResourceCacheInvalidationQuery(input.organizationId, 'stay-photo-room-details')] : [publicResourceCacheInvalidationQuery(input.organizationId, 'product_updated')],
  })
  settings = plan?.airbnbSettings ?? null
  reprice = input.patch.variants !== undefined || settings?.availability === true
  // An identical resubmission can follow a failed provider write. Keep the original scope, including removed discounts.
  if (rulesEdit && settings?.listing === 'window' && plan?.changedFields.length === 0) {
    const prior = await readCreationRecord(db, rulesKey(current.updated_at))
    if (prior?.requestHash === requestHash && prior.entityId === current.id) {
      const completion = readProductChannelCompletion(prior.metadata.channel_completion, current)
      settings = completion.settings
      reprice = completion.nights
    }
  }
  if (input.deferStayNightPush) Object.assign(input.deferStayNightPush, { nights: reprice, settings })
  if (plan?.product.stay && current.stay) {
    requireUnusedHomeVariables({ stay: { ...current.stay }, details: current.details }, { stay: { ...plan.product.stay }, details: plan.product.details }, currentRows.at(-2)!.results as HomeMessageRow[], input.locale ?? 'en')
  }
  const writes = plan ? plan.writes : [publicResourceCacheInvalidationQuery(input.organizationId, 'stay-photo-room-details')]
  const keptVariants = plan ? plan.keptVariants : d1JsonArray(current.variants.map(variant => variant.id))
  if (photoPlan) writes.push(...photoPlan.queries)
  for (const answer of homeUpdate?.answers ?? []) {
    writes.push({ query: 'DELETE FROM product_stay_accessibility WHERE organization_id = ? AND product_id = ? AND feature_code = ?', params: [input.organizationId, input.productId, answer.feature] })
    if (answer.available !== null) writes.push({
      query: 'INSERT INTO product_stay_accessibility (organization_id, product_id, feature_code, available) VALUES (?, ?, ?, ?)', params: [input.organizationId, input.productId, answer.feature, answer.available ? 1 : 0],
    })
    writes.push(...buildMediaPlacementReplacementQueries({ organizationId: input.organizationId,
      placement: { owner_type: 'stay_home_accessibility', owner_id: input.productId, slot: answer.feature },
      media: answer.photo_ids.map(asset_id => ({ asset_id })), now,
    }))
  }
  if (rooms) {
    const { organizationId, productId } = input
    // A room named by id must still be as read, at the version its details were read at: a changed one refuses the whole batch.
    writes.unshift(...[...rooms.removed.map(id => ({ id, version: null as number | null })),
      ...roomDetails.filter(detail => detail.expectedDetailsVersion !== null).map(detail => ({ id: detail.roomId, version: detail.expectedDetailsVersion }))].map(({ id, version }): BatchQuery => ({
      query: `UPDATE products SET updated_at = NULL WHERE organization_id = ? AND id = ? AND NOT EXISTS (
        SELECT 1 FROM product_stay_photo_rooms WHERE organization_id = ? AND product_id = ? AND id = ?${version === null ? '' : ' AND details_version = ?'})`,
      params: [organizationId, productId, organizationId, productId, id, ...(version === null ? [] : [version])],
    })))
    // Each photo moved is still in the room it was read in when the batch commits.
    if (rooms.photos.length) writes.unshift({
      query: `UPDATE products SET updated_at = NULL WHERE organization_id = ? AND id = ? AND EXISTS (SELECT 1 FROM json_each(?) selected WHERE
        (SELECT r.id FROM product_stay_photo_rooms r JOIN media_placements m ON m.organization_id = r.organization_id AND m.owner_type = 'stay_photo_room' AND m.owner_id = r.id AND m.status = 'active'
          WHERE r.organization_id = ? AND r.product_id = ? AND m.asset_id = json_extract(selected.value, '$.photo_id')) IS NOT json_extract(selected.value, '$.from'))`,
      params: [organizationId, productId, JSON.stringify(rooms.photos.map(photo => ({ photo_id: photo.photo_id, from: photo.from }))), organizationId, productId],
    })
    for (const id of rooms.removed) writes.push(
      { query: 'DELETE FROM product_stay_photo_rooms WHERE organization_id = ? AND product_id = ? AND id = ?', params: [organizationId, productId, id] },
      buildDeleteOwnerPlacementsQuery({ organizationId, ownerType: 'stay_photo_room', ownerId: id }),
      buildDeleteOwnerPlacementsQuery({ organizationId, ownerType: 'stay_room_accessibility', ownerId: id }))
    for (const room of rooms.created) writes.push({
      query: `INSERT INTO product_stay_photo_rooms (id, organization_id, product_id, type, sort_order, created_at, created_by)
        VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order) + 1, 0) FROM product_stay_photo_rooms WHERE organization_id = ? AND product_id = ?), ?, ?)`,
      params: [room.id, organizationId, productId, room.type, organizationId, productId, now, input.actor.actorId],
    })
    for (const detail of roomDetails) {
      const assignments = ['details_version = details_version + 1']
      const params: unknown[] = []
      if (Object.hasOwn(detail, 'sleeping_arrangements')) {
        const arrangements = parseStaySleepingArrangements(detail.sleeping_arrangements)
        assignments.push('sleeping_arrangements = ?')
        params.push(arrangements === null ? null : JSON.stringify(arrangements))
      }
      if (Object.hasOwn(detail, 'private_attached_bathroom')) {
        assignments.push('private_attached_bathroom = ?')
        params.push(detail.private_attached_bathroom === null ? null : detail.private_attached_bathroom ? 1 : 0)
      }
      writes.push({ query: `UPDATE product_stay_photo_rooms SET ${assignments.join(', ')} WHERE organization_id = ? AND product_id = ? AND id = ?`, params: [...params, input.organizationId, input.productId, detail.roomId] })
      if (detail.amenities !== undefined) writes.push({
        query: 'DELETE FROM product_stay_photo_room_amenities WHERE organization_id = ? AND product_id = ? AND room_id = ?', params: [input.organizationId, input.productId, detail.roomId],
      }, {
        query: `INSERT INTO product_stay_photo_room_amenities (organization_id, product_id, room_id, amenity_code)
          SELECT ?, ?, ?, value FROM json_each(?)`, params: [input.organizationId, input.productId, detail.roomId, d1JsonArray(detail.amenities)],
      })
      if (detail.accessibility) {
        const answer = detail.accessibility
        writes.push({ query: 'DELETE FROM product_stay_room_accessibility WHERE organization_id = ? AND product_id = ? AND room_id = ? AND feature_code = ?', params: [input.organizationId, input.productId, detail.roomId, answer.feature] })
        if (answer.available !== null) writes.push({
          query: 'INSERT INTO product_stay_room_accessibility (organization_id, product_id, room_id, feature_code, available) VALUES (?, ?, ?, ?, ?)', params: [input.organizationId, input.productId, detail.roomId, answer.feature, answer.available ? 1 : 0],
        })
        writes.push(...buildMediaPlacementReplacementQueries({ organizationId: input.organizationId,
          placement: { owner_type: 'stay_room_accessibility', owner_id: detail.roomId, slot: answer.feature },
          media: answer.photo_ids.map(asset_id => ({ asset_id })), now,
        }))
      }
    }
    if (rooms.photos.length) {
      const moved = d1JsonArray(rooms.photos.map(photo => photo.photo_id))
      writes.push({
        // Every photo moved is one of the home's live photos.
        query: `UPDATE products SET updated_at = NULL WHERE organization_id = ? AND id = ? AND EXISTS (SELECT 1 FROM json_each(?) selected WHERE NOT EXISTS (
          SELECT 1 FROM media_placements mp JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.status = 'active'
          WHERE mp.organization_id = ? AND mp.owner_type = 'product' AND mp.owner_id = ? AND mp.slot IN ('image', 'gallery') AND mp.status = 'active' AND mp.asset_id = selected.value))`,
        params: [organizationId, productId, moved, organizationId, productId],
      }, {
        query: `DELETE FROM media_placements WHERE organization_id = ? AND owner_type = 'stay_photo_room'
          AND owner_id IN (SELECT id FROM product_stay_photo_rooms WHERE organization_id = ? AND product_id = ?) AND asset_id IN (SELECT value FROM json_each(?))`,
        params: [organizationId, organizationId, productId, moved],
      })
      for (const roomId of new Set(rooms.photos.flatMap(photo => photo.to === null ? [] : [photo.to]))) {
        writes.push(addStayPhotoRoomPlacementsQuery(organizationId, productId, roomId, rooms.photos.filter(photo => photo.to === roomId).map(photo => photo.photo_id)))
      }
    }
    writes.push(stayBedAllocationGuardQuery(input.organizationId, input.productId), {
      // All room references must still have their canonical listing fact.
      query: `UPDATE products SET updated_at = NULL WHERE organization_id = ? AND id = ? AND EXISTS (
        SELECT 1 FROM product_stay_photo_room_amenities a JOIN product_stay_configs c ON c.organization_id = a.organization_id AND c.product_id = a.product_id
        WHERE a.organization_id = ? AND a.product_id = ? AND NOT EXISTS (SELECT 1 FROM json_each(c.amenities) WHERE value ->> '$.code' = a.amenity_code AND value ->> '$.available' = 1))`,
      params: [input.organizationId, input.productId, input.organizationId, input.productId],
    })
  }
  if (rooms || homeUpdate) writes.push(...stayAccessibilityEvidenceGuardQueries(input.organizationId, { productId: input.productId }))
  if (current.kind === 'stay' && reprice) {
    if (!env) throw new HTTPError({ statusCode: 503, message: 'The home change requires the organization environment', data: { code: 'ORGANIZATION_ENVIRONMENT_REQUIRED', field: 'env', product_id: current.id } })
    await requireChannelPush(db, env, input.organizationId, current.id)
  }

  let bookingChange: Awaited<ReturnType<typeof import('~/server/utils/availability').planBookingChange>> | null = null
  if (input.bookingChange) {
    if (input.booking) invalid('Set up a booking or change a saved one, not both')
    const { planBookingChange } = await import('~/server/utils/availability')
    bookingChange = await planBookingChange(db, { organizationId: input.organizationId, productId: input.productId, actorId: input.actor.actorId, env, patch: input.bookingChange.patch, weekly: input.bookingChange.weekly })
    writes.push(...bookingChange.queries)
  }
  if (input.additionalWrites) writes.push(...input.additionalWrites.writes)
  if (current.stay && plan?.product.stay && !input.additionalWrites?.includesHomeClock && (current.stay.check_in_time !== plan.product.stay.check_in_time
    || current.stay.check_out_time !== plan.product.stay.check_out_time)) {
    const { turnoverClockQueries } = await import('~/server/domain/cleaner-jobs')
    const { queries } = await turnoverClockQueries(db, input.organizationId, { productId: input.productId,
      checkIn: plan.product.stay.check_in_time, checkOut: plan.product.stay.check_out_time,
      homeName: plan.product.stay.internal_name }, now)
    writes.push(...queries)
  }
  if (input.booking) {
    if (!plan) throw new Error('Booking configuration requires its Product update plan')
    await assertBookableOffering(db, input.organizationId, plan.product, input.booking.data.location_id)
    const { prepareProductBookingSetup } = await import('~/server/utils/availability')
    writes.push(...await prepareProductBookingSetup(db, { organizationId: input.organizationId, productId: input.productId, actorId: input.actor.actorId, env: input.booking.env, now, booking: input.booking.data }))
    writes.push({ query: `INSERT INTO product_publications(organization_id,product_id,published,created_at,updated_at,created_by,updated_by) VALUES(?,?,1,?,?,?,?) ON CONFLICT(product_id,organization_id) DO UPDATE SET published=1,updated_at=excluded.updated_at,updated_by=excluded.updated_by`, params: [input.organizationId, input.productId, now, now, input.actor.actorId, input.actor.actorId] })
  }
  const changedFields = [...(plan?.changedFields ?? [])]
  if (bookingChange) changedFields.push('booking')
  if (rooms) {
    let roomsChanged = rooms.removed.length > 0 || rooms.created.length > 0 || rooms.photos.length > 0
    for (const detail of roomDetails) {
      const currentRoom = roomsNow.find(room => room.id === detail.roomId)
      if (!currentRoom) { roomsChanged = true; continue }
      for (const field of ['sleeping_arrangements', 'private_attached_bathroom', 'amenities'] as const) {
        if (Object.hasOwn(detail, field) && await creationRequestHash(detail[field]) !== await creationRequestHash(currentRoom[field])) roomsChanged = true
      }
      if (detail.accessibility) {
        const existing = currentRoom.accessibility.find(answer => answer.feature === detail.accessibility!.feature)
        const before = existing?.available === null ? null : existing ?? null
        const after = detail.accessibility.available === null ? null : detail.accessibility
        if (await creationRequestHash(before) !== await creationRequestHash(after)) roomsChanged = true
      }
    }
    if (roomsChanged) changedFields.push('stay.photo_rooms')
  }
  if (dedupeKey || changedFields.length) writes.push(organizationEventQuery({ organizationId: input.organizationId, actorId: input.actor.actorId,
    eventType: 'product.updated', entityType: 'product', entityId: input.productId,
    dedupeKey: dedupeKey ?? (rulesEdit && plan && plan.updatedAt !== current.updated_at ? rulesKey(plan.updatedAt) : undefined),
    beforeState: { updated_at: current.updated_at }, afterState: { updated_at: plan?.updatedAt ?? current.updated_at },
    metadata: { operation: changedFields.length ? 'updated' : 'unchanged', changed_fields: changedFields, evidence_basis: 'persisted_change', request_hash: requestHash, channel_completion: { nights: reprice, settings } } }))
  const importWrittenIndex = writes.length
  if (input.stayImport) writes.push(stayImportWrittenQuery(input.organizationId, input.productId, input.stayImport, [...Object.keys(input.patch), ...Object.keys(input.patch.stay ?? {}), ...Object.keys(input.patch.details ?? {})]))
  if (writes.length > MAX_D1_BATCH_STATEMENTS) invalid('This offering exceeds one atomic update')

  // A variant anything was ever booked on is not removed by an edit. Stopping
  // the sale of an option is `active`, not deletion.
  const removesVariants = plan !== null && current.variants.some(variant => !plan.product.variants.some(kept => kept.id === variant.id))
  const booked = removesVariants ? await bookedRemovals(db, input.organizationId, [{ productId: input.productId, keptVariants }]) : []
  if (booked.length > 0) {
    conflict(`${booked.join(', ')} ${booked.length > 1 ? 'have' : 'has'} bookings, so ${booked.length > 1 ? 'they cannot be removed' : 'it cannot be removed'}. Turn ${booked.length > 1 ? 'them' : 'it'} off instead.`)
  }

  // A booking taken between the check above and this batch makes the variant
  // delete raise, and D1 rolls the whole batch back: the product is exactly as
  // it was, and the merchant is told why rather than reading a constraint name.
  const results = await executeProductWrites(db, env, input.organizationId, writes, { operation: 'Update product', action: 'turn it on', stay: current.kind === 'stay', allowHomeActivation: input.allowHomeActivation }).catch(async (error: unknown) => {
    if (isUniqueDedupeConflict(error) && await replay()) return
    if (/UNIQUE constraint failed: products\.organization_id, products\.slug/.test(error instanceof Error ? error.message + String(error.cause ?? '') : String(error)) && plan && plan.product.slug !== current.slug) slugInUse(plan.product.slug)
    const { turnoverClockWriteError } = await import('~/server/domain/tasks')
    const clockError = turnoverClockWriteError(error)
    if (clockError !== error) throw clockError
    const evidenceError = stayAccessibilityEvidenceWriteError(error)
    if (evidenceError !== error) throw evidenceError
    const photoError = photoPlan?.writeError(error)
    if (photoPlan && photoError !== error) throw photoError
    if (isStayBedAllocationConflict(error)) {
      const message = 'The listing bed total must cover its assigned room beds. Reduce room quantities or update the listing total.'
      throw new HTTPError({ statusCode: 409, statusMessage: message, message, data: { code: 'STAY_BED_ALLOCATION_EXCEEDED', field: rooms ? 'sleeping_arrangements' : 'stay.beds', product_id: input.productId }, cause: error })
    }
    if (/NOT NULL constraint failed: products\.updated_at/.test(error instanceof Error ? error.message : String(error))) {
      if (await replay()) return
      if (rooms) roomChanged()
      if (homeUpdate) homeChanged()
      throw new HTTPError({ statusCode: 409, statusMessage: 'The offering or its availability changed while you were editing. Nothing was changed; read its current state and retry.', data: { code: 'PRODUCT_UPDATE_CONFLICT', ...(input.patch.updated_at !== undefined ? { field: 'updated_at' } : {}), product_id: input.productId }, cause: error })
    }
    if (input.booking || input.bookingChange) {
      const { bookingConfigurationWriteError } = await import('~/server/utils/availability')
      const configurationError = bookingConfigurationWriteError(error)
      if (configurationError !== error) throw configurationError
    }
    if (!removesVariants) throw error
    const raced = await bookedRemovals(db, input.organizationId, [{ productId: input.productId, keptVariants }])
    if (raced.length === 0) throw error
    conflict(`${raced.join(', ')} was booked while you were editing, so nothing was changed. Turn it off instead of removing it.`)
  })
  if (input.stayImport && (!results || !results[importWrittenIndex] || results[importWrittenIndex].meta.changes !== 1)) throw new HTTPError({ statusCode: 409, statusMessage: 'The import changed. Refresh and try again.', data: { code: 'IMPORT_CHANGED', committed: true, product_id: input.productId } })
  if (results) await publishChangedJobs(env, input.organizationId, changedTaskIds(results))
  if (results && bookingChange) await bookingChange.after(results)
  return complete(await getProduct(db, input.organizationId, input.productId), Boolean(results))
}

/**
 * Delete a product, or remove a home. A home is let go of its channels first:
 * each Airbnb listing it syncs stops, its Channex property is deleted and its
 * mappings are forgotten, so the listing reads not imported until the host
 * imports it again. A home with stays or guest conversations is then kept so
 * they stay readable where they appear, but turned off, unpublished and
 * marked removed, which takes it out of every list, picker, calendar, editor
 * and count (`deleted: false`); any other product is deleted. A location
 * nothing else uses goes with its home, the same way. A home with a
 * stay still to come, or an active checkout, is refused.
 */
export async function deleteProduct(db: DbClient, input: {
  organizationId: string; productId: string; env: CloudflareEnv; actorId: string
}): Promise<{ deleted: boolean }> {
  const product = await getProduct(db, input.organizationId, input.productId)
  const stay = product.kind === 'stay'
  const now = new Date().toISOString()
  const locations = product.stay ? await import('~/server/utils/location-management') : null
  const [booked, upcoming, threads, written] = await executeBatch(db, [
    { query: 'SELECT count(*) AS n FROM bookings WHERE organization_id = ? AND product_id = ?', params: [input.organizationId, input.productId] },
    { query: "SELECT count(*) AS n FROM bookings WHERE organization_id = ? AND product_id = ? AND status <> 'cancelled' AND ends_at > ?", params: [input.organizationId, input.productId, now] },
    { query: 'SELECT count(*) AS n FROM channel_threads WHERE organization_id = ? AND product_id = ?', params: [input.organizationId, input.productId] },
    ...(locations ? [locations.homeLocationHistoryQuery(input.organizationId, input.productId)] : []),
  ], { operation: 'Read product history' })
  const count = (result: D1Result | undefined) => Number((result?.results[0] as { n: number } | undefined)?.n ?? 0)
  // The same rule an edit follows: a product anything was ever booked on is
  // not deleted. Its variants and sessions cascade, and the bookings hanging
  // off both would go with them. A home is kept, removed, for its history.
  if (!stay && count(booked) > 0) conflict('This product has bookings. Cancel them, or turn the product off instead of deleting it.')
  if (stay && count(upcoming) > 0) conflict('This home has stays still to come. Cancel or move them before removing it.')
  if (await queryFirst(db, "SELECT 1 FROM payment_checkout_holds WHERE organization_id=? AND product_id=? AND status='active' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') LIMIT 1", [input.organizationId, input.productId])) {
    conflict('This product has an active checkout. Turn it off instead of deleting it.')
  }
  if (await queryFirst(db, "SELECT 1 FROM message_templates t, json_each(t.schedule_json, '$.product_ids') home WHERE t.organization_id = ? AND t.schedule_json IS NOT NULL AND home.value = ? LIMIT 1", [input.organizationId, input.productId])) {
    conflict('An automatic message is sent for this home. Remove the home from that message first.')
  }
  const { ChannexConnection } = await import('~/server/integrations/channex/channel-connection')
  const released = stay ? await new ChannexConnection(db, input.env, input.organizationId, input.actorId).releaseHome(input.productId) : []
  const leftUnit = stay ? await (await import('~/server/domain/stays')).unitHomeRemovalQueries(db, input.organizationId, input.productId) : []
  const kept = stay && (count(booked) > 0 || count(threads) > 0 || count(written) > 0)
  const removal = kept ? [
    { query: 'UPDATE products SET active = 0, removed_at = ?, updated_at = ? WHERE organization_id = ? AND id = ? AND removed_at IS NULL', params: [now, now, input.organizationId, input.productId] },
    { query: 'UPDATE product_publications SET published = 0, updated_at = ?, updated_by = ? WHERE organization_id = ? AND product_id = ?', params: [now, input.actorId, input.organizationId, input.productId] },
    { query: 'UPDATE product_locations SET active = 0, published = 0 WHERE organization_id = ? AND product_id = ?', params: [input.organizationId, input.productId] },
  ] : await productDeletionWrites(db, input)
  await executeProductWrites(db, input.env, input.organizationId, [
    ...released,
    ...leftUnit,
    ...removal,
    ...(locations ? await locations.unusedLocationRemovalQueries(input.organizationId, product.stay!.location_id) : []),
    publicResourceCacheInvalidationQuery(input.organizationId, 'product_deleted'),
  ], { operation: kept ? 'Remove home' : 'Delete product', action: kept ? 'remove it' : 'delete it', stay }).catch((error: unknown) => {
    if (/NOT NULL constraint failed: products\.updated_at/.test(error instanceof Error ? error.message : String(error))) conflict('This product received a booking, guest conversation, schedule or checkout while you were deleting it. Try again.')
    throw error
  })
  await publishStayProducts(input.env, [product])
  return { deleted: !kept }
}

/** The writes that delete a product with no history: its pages, translations and pictures, then the product, guarded against anything that arrived since it was read. */
async function productDeletionWrites(db: DbClient, input: { organizationId: string; productId: string }): Promise<BatchQuery[]> {
  const bound = await queryAll<{ id: string; updated_at: string }>(db, `
    SELECT id, updated_at FROM content_documents WHERE organization_id = ? AND product_id = ? AND kind='page' AND row_role='root'
  `, [input.organizationId, input.productId])
  const pages = await Promise.all(bound.map(page => prepareTenantPageDelete(db, page.id, { scope: { organizationId: input.organizationId }, expectedUpdatedAt: page.updated_at })))
  // A home deleted is one fewer home, and a location it leaves behind is a
  // location again: guarded as one, since Basic may already have the locations it includes.
  return [
    { query: `UPDATE products SET updated_at=NULL WHERE organization_id=? AND id=? AND (EXISTS(SELECT 1 FROM bookings WHERE organization_id=? AND product_id=?)
      OR EXISTS(SELECT 1 FROM channel_threads WHERE organization_id=? AND product_id=?)
      OR EXISTS(SELECT 1 FROM message_templates t, json_each(t.schedule_json, '$.product_ids') home WHERE t.organization_id=? AND t.schedule_json IS NOT NULL AND home.value=?)
      OR EXISTS(SELECT 1 FROM payment_checkout_holds WHERE organization_id=? AND product_id=? AND status='active' AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')))`, params: [input.organizationId, input.productId, input.organizationId, input.productId, input.organizationId, input.productId, input.organizationId, input.productId, input.organizationId, input.productId] },
    ...pages.flatMap(page => page.queries),
    ...resourceLocalizationDeletionQueries('product', { query: 'SELECT ?', params: [input.productId] }),
    // Its pictures go with it; the assets stay in the library.
    deleteProductMediaPlacementsQuery(input.organizationId, [input.productId]),
    { query: 'DELETE FROM products WHERE organization_id = ? AND id = ?', params: [input.organizationId, input.productId] },
  ]
}

// ---------------------------------------------------------------------------
// Publication and location relationships
// ---------------------------------------------------------------------------

/** Read which product scopes have a schedule, without projecting an entire catalog. */
export async function bookingScheduleScopes(db: DbClient, organizationId: string, productIds: string[]): Promise<Map<string, Set<string | null>>> {
  if (!productIds.length) return new Map()
  const { query, params } = bookingScheduleScopesQuery(organizationId, { query: 'SELECT value FROM json_each(?)', params: [d1JsonValue(productIds)] })
  return scheduleScopesFromRows(await queryAll<BookingScheduleScopeRow>(db, query, params))
}

type BookingScheduleScopeRow = { product_id: string; location_id: string | null }

export function bookingScheduleScopesQuery(organizationId: string | { sql: string }, ids: BatchQuery) {
  return { query: `
    WITH configured AS MATERIALIZED (
      SELECT c.* FROM product_booking_configs c WHERE c.organization_id=${typeof organizationId === 'string' ? '?' : organizationId.sql} AND c.duration_minutes>0
        AND c.product_id IN (${ids.query})
        AND (c.scheduling_mode<>'provider' OR EXISTS (
          SELECT 1 FROM member_scheduling ms WHERE ms.organization_id=c.organization_id AND ms.member_id=c.assigned_member_id
            AND ms.timezone IS NOT NULL AND json_array_length(ms.weekly_json)>0))
    )
    SELECT c.product_id, pl.location_id FROM configured c
      CROSS JOIN product_locations pl ON pl.organization_id=c.organization_id AND pl.product_id=c.product_id
      CROSS JOIN business_locations l ON l.id=pl.location_id AND l.organization_id=c.organization_id
      WHERE l.status='active' AND ((
        c.seating_interval_minutes IS NOT NULL AND (json_array_length(l.opening_hours,'$.periods')>0 OR EXISTS (
          SELECT 1 FROM json_each(l.special_hours) WHERE json_extract(value,'$.kind')='hours'
            AND json_extract(value,'$.date')>=date('now','-1 day') AND json_array_length(value,'$.periods')>0))
      ) OR (c.seating_interval_minutes IS NULL AND (
        EXISTS (SELECT 1 FROM product_availability_rules r WHERE r.organization_id=c.organization_id
          AND r.product_id=c.product_id AND r.location_id=pl.location_id AND COALESCE(r.capacity,c.default_capacity,1)>0)
        OR EXISTS (SELECT 1 FROM product_sessions s WHERE s.organization_id=c.organization_id AND s.product_id=c.product_id
          AND s.location_id=pl.location_id AND s.status='scheduled' AND COALESCE(s.capacity,1)>0
          AND s.starts_at>strftime('%Y-%m-%dT%H:%M:%fZ','now',printf('+%d minutes',COALESCE(c.advance_notice_minutes,0)))
          AND s.starts_at<strftime('%Y-%m-%dT%H:%M:%fZ','now',printf('+%d days',?))))))
    UNION ALL
    SELECT c.product_id, NULL FROM configured c WHERE c.held_online=1 AND c.scheduling_mode='provider'
  `, params: [...(typeof organizationId === 'string' ? [organizationId] : []), ...ids.params ?? [], BOOKING_HORIZON_DAYS] }
}

export function scheduleScopesFromRows(rows: BookingScheduleScopeRow[]) {
  const byProduct = new Map<string, Set<string | null>>()
  for (const row of rows) {
    const scopes = byProduct.get(row.product_id) ?? new Set()
    scopes.add(row.location_id)
    byProduct.set(row.product_id, scopes)
  }
  return byProduct
}

type BookingReadinessProduct = Pick<Product, 'id' | 'active' | 'order_url' | 'locations' | 'kind'> & {
  booking: Pick<NonNullable<Product['booking']>, 'duration_minutes' | 'held_online' | 'online_payment_required'> | null
  stay: Pick<ProductStayConfig, 'location_id'> | null
  variants: Pick<PlannedVariant, 'active' | 'prices'>[]
}

/**
 * Publish or withhold a product on one site.
 *
 * Three controls, none implying another: `products.active` is the merchant's
 * sale switch, this row is site visibility, and `product_locations.published`
 * is per-location visibility. A withheld product is not sold out and a
 * disabled product is not unpublished.
 */
export async function productBookingReadiness(db: DbClient, organizationId: string, product: BookingReadinessProduct, options: { requireAllocation?: boolean; prepareAllocation?: boolean; requireActive?: boolean; locationId?: string; env?: CloudflareEnv; paymentSetup?: () => ReturnType<typeof readStripeCheckoutSetup>; currency?: CurrencyCode; scheduledScopes?: ReadonlySet<string | null> } = {}): Promise<{ ready: boolean; missing: string[]; allocation?: BatchQuery }> {
  const missing: string[] = []
  const requireActive = options.requireAllocation || options.requireActive
  const locations = options.locationId === undefined ? product.locations : product.locations.filter(location => location.location_id === options.locationId)
  if (product.kind === 'stay') return stayBookingReadiness(db, organizationId, product, { requireActive, currency: options.currency })
  if (requireActive && !product.active) missing.push('active')
  if (product.order_url) return { ready: missing.length === 0, missing }
  // A membership is bought for its recurring price, with no session: it needs that price where it is offered and payments set up, never a schedule.
  if (isMembershipProduct(product)) {
    const currency = options.currency ?? await organizationDefaultCurrency(db, organizationId)
    const scopes = product.locations.length
      ? locations.filter(location => location.published && (!requireActive || location.active)).map(location => location.location_id)
      : [null]
    const variants = product.variants.filter(variant => variant.active)
    const priced = (variant: (typeof variants)[number], scope: string | null) => {
      try { return (membershipPrice(variant.prices, { currency, location_id: scope })?.unit_amount ?? 0) > 0 }
      catch (error) { if (error instanceof AmbiguousPriceError) return false; throw error }
    }
    if (!scopes.length || !variants.length || !scopes.every(scope => variants.every(variant => priced(variant, scope)))) missing.push('variants.prices')
    if (!options.env) throw new Error('The organization environment is required to assess paid membership readiness')
    missing.push(...(options.paymentSetup ? await options.paymentSetup() : await readStripeCheckoutSetup(db, organizationId, options.env)).missing)
    return { ready: missing.length === 0, missing }
  }
  if (!product.booking) missing.push('booking')
  else if (!product.booking.duration_minutes) missing.push('booking.duration_minutes')
  if (!options.env) throw new Error('The organization environment is required to assess booking readiness')
  const currency = options.currency ?? await organizationDefaultCurrency(db, organizationId)
  const scopes = [...new Set([
    ...locations.filter(location => location.published && (!requireActive || location.active)).map(location => location.location_id),
    ...(options.locationId === undefined && product.booking?.held_online ? [null] : []),
  ])]
  const variants = product.variants.filter(variant => variant.active)
  const prices = currency ? scopes.flatMap(locationId => variants.map(variant => selectPrice(variant.prices, { currency, location_id: locationId }))) : []
  if (!currency || !variants.length || !scopes.length || prices.some(price => price?.type !== 'one_time')) missing.push('variants.prices')
  if (product.booking?.online_payment_required && prices.some(price => price && price.unit_amount > 0)) {
    let setup: Awaited<ReturnType<typeof readStripeCheckoutSetup>>
    if (options.paymentSetup) setup = await options.paymentSetup()
    else {
      if (!options.env) throw new Error('The organization environment is required to assess paid booking readiness')
      setup = await readStripeCheckoutSetup(db, organizationId, options.env)
    }
    missing.push(...setup.missing)
  }
  const scheduled = options.scheduledScopes ?? (await bookingScheduleScopes(db, organizationId, [product.id])).get(product.id)
  if (!options.requireAllocation && !options.prepareAllocation) {
    if (!scopes.some(scope => scheduled?.has(scope))) missing.push('booking.schedule')
    return { ready: missing.length === 0, missing }
  }
  const { firstBookableOpening, sessionAllocationPredicate } = await import('~/server/utils/availability')
  const env = options.env
  let allocation: BatchQuery | undefined
  if (product.booking?.duration_minutes && scopes.length && (scheduled?.size || options.prepareAllocation)) {
    const now = new Date().toISOString()
    const first = await firstBookableOpening(db, env, { organizationId, productId: product.id, locationId: options.locationId, now, scope: options.prepareAllocation ? 'publication' : 'bookable' },
      { match: session => scopes.includes(session.location_id) })
    if (first) {
      allocation = await sessionAllocationPredicate(db, {
        env, organizationId, productId: product.id, sessionId: first.session.id, partySize: first.partySize, now,
        requireActive: Boolean(requireActive), resolved: first.resolve('system'), preview: true,
      })
    }
  }
  if (allocation) {
    allocation.query = `(${allocation.query}) AND EXISTS (SELECT 1 FROM organization WHERE id=? AND default_currency=?)
      AND EXISTS (SELECT 1 FROM product_booking_configs WHERE organization_id=? AND product_id=? AND held_online=? AND online_payment_required=?)
      AND (SELECT COUNT(*) FROM product_locations WHERE organization_id=? AND product_id=?)=?
      AND NOT EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id=? AND pl.product_id=? AND NOT EXISTS (
        SELECT 1 FROM json_each(?) expected WHERE json_extract(expected.value,'$.location_id')=pl.location_id AND json_extract(expected.value,'$.active')=pl.active AND json_extract(expected.value,'$.published')=pl.published))`
    allocation.params = [...allocation.params!, organizationId, currency, organizationId, product.id, product.booking?.held_online ? 1 : 0, product.booking?.online_payment_required ? 1 : 0,
      organizationId, product.id, product.locations.length, organizationId, product.id, JSON.stringify(product.locations)]
  }
  // A location's prospective flags are written before this predicate in the
  // guarded batch. Ordinary publication still evaluates the current flags.
  if (!allocation || (!options.prepareAllocation && !(await queryFirst<{ ready: number }>(db, `SELECT (${allocation.query}) AS ready`, allocation.params))?.ready)) missing.push('booking.schedule')
  return { ready: missing.length === 0, missing, allocation }
}

export async function prepareProductPublication(db: DbClient, input: {
  organizationId: string; productId: string; published: boolean; actor: Actor & { actorType?: 'system' }; env: CloudflareEnv; allowHomeActivation?: boolean; locale?: string
  /** The product as the same batch leaves it, when earlier writes in it change its locations. */
  product?: Product
}) {
  const product = input.product ?? await requireOrganizationProduct(db, input)
  if (input.published) await assertStayBookable(db, input.organizationId, product)
  const alreadyPublished = product.publications.some(publication => publication.organization_id === input.organizationId && publication.published)
  if (input.published && !alreadyPublished) {
    await assertHostForPublication(db, input.organizationId, product)
    const photos = product.kind === 'stay' ? (await readProductPhotos(db, { organizationId: input.organizationId, productIds: [product.id] })).get(product.id) ?? [] : []
    assertStayPhotos(product.kind, photos.filter(photo => photo.kind === 'image').length, input.locale)
  }
  let readiness: Awaited<ReturnType<typeof productBookingReadiness>> | undefined
  if (input.published && (product.kind === 'experience' || product.booking)) {
    readiness = await productBookingReadiness(db, input.organizationId, product, { requireAllocation: !alreadyPublished, env: input.env })
    if (!readiness.ready) throw new HTTPError({ statusCode: 409, statusMessage: 'This offering needs booking and payment setup before it can be published', data: { code: 'EXPERIENCE_BOOKING_INCOMPLETE', product_id: product.id, missing: readiness.missing } })
  }
  if (alreadyPublished === input.published) return { product, writes: [] as BatchQuery[] }
  const now = new Date().toISOString()
  // A home published goes live, so it is billed and held to Basic's limit; one withdrawn reports its count again.
  const writes: BatchQuery[] = [{
    query: `INSERT INTO product_publications (organization_id, product_id, published, created_at, updated_at, created_by, updated_by)
            VALUES (?, ?, CASE WHEN EXISTS(SELECT 1 FROM products p WHERE p.organization_id=? AND p.id=? AND p.updated_at=?) ${readiness?.allocation ? `AND (${readiness.allocation.query})` : ''} ${alreadyPublished ? 'AND EXISTS(SELECT 1 FROM product_publications WHERE organization_id=? AND product_id=? AND published=1)' : ''} THEN ? ELSE NULL END, ?, ?, ?, ?)
            ON CONFLICT (product_id, organization_id) DO UPDATE SET published = excluded.published, updated_at = excluded.updated_at, updated_by = excluded.updated_by
              WHERE product_publications.published <> excluded.published`,
    params: [input.organizationId, input.productId, input.organizationId, input.productId, product.updated_at, ...(readiness?.allocation?.params ?? []), ...(alreadyPublished ? [input.organizationId, input.productId] : []), input.published ? 1 : 0, now, now, input.actor.actorId, input.actor.actorId],
  }, organizationEventQuery({ organizationId: input.organizationId, actorId: input.actor.actorType === 'system' ? null : input.actor.actorId, actorType: input.actor.actorType,
    eventType: 'product.updated', entityType: 'product', entityId: input.productId,
    beforeState: { published: alreadyPublished }, afterState: { published: input.published, updated_at: now },
    metadata: { changed_fields: ['publication'], evidence_basis: 'persisted_change' }, onlyIfPreviousChangedOneRow: true }),
  publicResourceCacheInvalidationQuery(input.organizationId, 'product_publication_changed')]
  return { product, writes }
}

/**
 * Where a product is published: on the site, and whether each location offers and shows it.
 * Every part is planned against the product as stored and written in one batch, so all of it
 * saves or none of it.
 */
export async function setProductPublication(db: DbClient, input: Omit<Parameters<typeof prepareProductPublication>[1], 'published'> & {
  published?: boolean
  locations?: Array<{ locationId: string; active?: boolean; published?: boolean }>
}): Promise<void> {
  if (input.published === undefined && !input.locations?.length) invalid('Send published, locations or both')
  if (input.locations && new Set(input.locations.map(location => location.locationId)).size !== input.locations.length) invalid('List each location once')
  // Each part is planned against the product as the writes before it in this batch leave it, so every check matches what commits.
  let product = await requireOrganizationProduct(db, input)
  const placements: BatchQuery[] = []
  for (const location of input.locations ?? []) {
    placements.push(...await prepareProductLocation(db, { organizationId: input.organizationId, productId: input.productId, locationId: location.locationId,
      active: location.active, published: location.published, actor: input.actor, env: input.env, product }))
    const current = product.locations.find(entry => entry.location_id === location.locationId)
    product = { ...product, locations: [...product.locations.filter(entry => entry.location_id !== location.locationId),
      { location_id: location.locationId, active: location.active ?? current?.active ?? true, published: location.published ?? current?.published ?? true }] }
  }
  const publication = input.published === undefined ? null : await prepareProductPublication(db, { ...input, published: input.published, product })
  const writes = [...placements, ...publication?.writes ?? []]
  if (!writes.length) {
    if (product.kind === 'stay') await reportBillingUsage(input.env, db, input.organizationId, { committed: true })
    return
  }
  const operation = 'Set product publication'
  await (product.kind === 'stay' && publication?.writes.length
    ? executeWithinCapacity(input.env, db, input.organizationId, writes, { operation, action: 'publish it', allowHomeActivation: input.allowHomeActivation })
    : executeBatch(db, writes, { operation })).catch(error => {
    const located = productLocationWriteError(error, { productId: input.productId, locationId: null })
    throw located !== error ? located : productPublicationWriteError(error)
  })
}

export function productPublicationWriteError(error: unknown) {
  if (/NOT NULL constraint failed: product_publications\.published/.test(error instanceof Error ? error.message : String(error))) {
    return new HTTPError({ statusCode: 409, statusMessage: 'The offering or its availability changed before publication. Review it and retry.', cause: error })
  }
  return error
}

export async function prepareProductLocation(db: DbClient, input: {
  organizationId: string; productId: string; locationId: string | null; active?: boolean; published?: boolean; actor: Actor; env: CloudflareEnv
  /** The onboarding guide sets at most one active venue for its draft offering. */
  replaceDraftLocations?: { updatedAt: string; activeLocationIds: string[] }
  /** The product as the same batch leaves it, when earlier writes in it change its locations. */
  product?: Product
}): Promise<BatchQuery[]> {
  if (input.locationId !== null && !await queryFirst(db, 'SELECT 1 FROM business_locations WHERE organization_id = ? AND id = ?', [input.organizationId, input.locationId])) notFound('Location not found')
  const product = input.product ?? await requireOrganizationProduct(db, input)
  const move = input.replaceDraftLocations
  const experience = product.kind === 'experience'
  if (move && ((!experience && product.kind !== 'service') || input.active !== true || input.published !== false)) invalid('Only a draft offering can replace its location in setup')
  if (input.locationId === null && (!move || product.kind !== 'service')) invalid('Choose a location')
  if (product.stay && product.stay.location_id !== input.locationId) conflict('A place to stay is at exactly one location')
  // A table is seated through one location's hours; a second placement would be a second schedule.
  if (product.kind === 'table' && product.locations.some(location => location.location_id !== input.locationId)) conflict('A location\'s tables are at exactly one location')
  const currentLocation = product.locations.find(location => location.location_id === input.locationId)
  const expectedProductUpdatedAt = product.updated_at
  const location = input.locationId === null ? null : { location_id: input.locationId, active: input.active ?? currentLocation?.active ?? true, published: input.published ?? currentLocation?.published ?? true }
  let readiness: Awaited<ReturnType<typeof productBookingReadiness>> | undefined
  if (location?.published && (experience || product.booking)) {
    const newPublication = !currentLocation?.published
    if (newPublication) await assertHostForPublication(db, input.organizationId, product)
    const prospective = { ...product, locations: [...product.locations.filter(existing => existing.location_id !== input.locationId), location] }
    readiness = await productBookingReadiness(db, input.organizationId, prospective, { locationId: location.location_id, prepareAllocation: newPublication, requireActive: newPublication, env: input.env })
    if (!readiness.ready) throw new HTTPError({ statusCode: 409, statusMessage: 'This offering needs booking and payment setup at this location before it can be published', data: { code: 'EXPERIENCE_BOOKING_INCOMPLETE', product_id: product.id, location_id: input.locationId, missing: readiness.missing } })
  }
  if (!move && currentLocation && location && currentLocation.active === location.active && currentLocation.published === location.published) return []
  const now = new Date(Math.max(Date.now(), Date.parse(product.updated_at) + 1)).toISOString()
  return [...(move ? [{
    query: `UPDATE products SET updated_at = CASE WHEN updated_at = ?
      AND NOT EXISTS (SELECT 1 FROM product_publications WHERE organization_id=? AND product_id=? AND published=1)
      AND NOT EXISTS (SELECT 1 FROM product_locations WHERE organization_id=? AND product_id=? AND published=1)
      AND (kind<>'experience' OR NOT EXISTS (SELECT 1 FROM product_sessions WHERE organization_id=? AND product_id=?))
      AND (? IS NULL OR EXISTS (SELECT 1 FROM business_locations WHERE organization_id=? AND id=? AND status='active'))
      AND (SELECT count(*) FROM product_locations WHERE organization_id=? AND product_id=? AND active=1)=?
      AND NOT EXISTS (SELECT 1 FROM product_locations WHERE organization_id=? AND product_id=? AND active=1 AND location_id NOT IN (SELECT value FROM json_each(?)))
      THEN ? ELSE NULL END,
      details_json=?, updated_by=?
      WHERE organization_id=? AND id=? AND kind=?`,
    params: [move.updatedAt, input.organizationId, input.productId, input.organizationId, input.productId, input.organizationId, input.productId,
      input.locationId, input.organizationId, input.locationId, input.organizationId, input.productId, move.activeLocationIds.length,
      input.organizationId, input.productId, d1JsonArray(move.activeLocationIds), now,
      JSON.stringify(experience ? patchProductDetails('experience', product.details, { meeting_point: null }, 'merge') : product.details),
      input.actor.actorId, input.organizationId, input.productId, product.kind],
  }, experience ? {
    query: 'DELETE FROM product_locations WHERE organization_id=? AND product_id=? AND active=1 AND location_id<>?',
    params: [input.organizationId, input.productId, input.locationId],
  } : {
    query: 'UPDATE product_locations SET active=0, updated_at=?, updated_by=? WHERE organization_id=? AND product_id=? AND active=1 AND location_id IS NOT ?',
    params: [now, input.actor.actorId, input.organizationId, input.productId, input.locationId],
  }] : []), ...(location ? [{
    query: `INSERT INTO product_locations (organization_id, product_id, location_id, active, published, created_at, updated_at, created_by, updated_by)
            VALUES (?, ?, ?, COALESCE(?, 1), COALESCE(?, 1), ?, ?, ?, ?)
            ON CONFLICT (product_id, location_id) DO UPDATE SET active = COALESCE(?, product_locations.active), published = COALESCE(?, product_locations.published),
              updated_at = excluded.updated_at, updated_by = excluded.updated_by
              WHERE product_locations.active <> COALESCE(?, product_locations.active) OR product_locations.published <> COALESCE(?, product_locations.published)`,
    params: [input.organizationId, input.productId, input.locationId, input.active === undefined ? null : Number(input.active), input.published === undefined ? null : Number(input.published),
      now, now, input.actor.actorId, input.actor.actorId, input.active === undefined ? null : Number(input.active), input.published === undefined ? null : Number(input.published), input.active === undefined ? null : Number(input.active), input.published === undefined ? null : Number(input.published)],
  }] : []), organizationEventQuery({ organizationId: input.organizationId, locationId: input.locationId, actorId: input.actor.actorId,
    eventType: 'product.updated', entityType: 'product', entityId: input.productId,
    beforeState: currentLocation ?? null, afterState: location ? { ...location, updated_at: now } : { location_id: null, updated_at: now },
    metadata: { changed_fields: move && experience && product.details.meeting_point ? ['locations', 'details'] : ['locations'], evidence_basis: 'persisted_change' }, onlyIfPreviousChangedOneRow: !move }), ...(location ? [{
    query: `UPDATE product_locations SET published=CASE WHEN EXISTS (SELECT 1 FROM products WHERE organization_id=? AND id=? AND updated_at=?) ${readiness?.allocation ? `AND (${readiness.allocation.query})` : ''} THEN published ELSE NULL END
      WHERE organization_id=? AND product_id=? AND location_id=?`,
    params: [input.organizationId, input.productId, move ? now : expectedProductUpdatedAt, ...(readiness?.allocation?.params ?? []), input.organizationId, input.productId, input.locationId],
  }] : []), publicResourceCacheInvalidationQuery(input.organizationId, 'product_location_changed')]
}

export function productLocationWriteError(error: unknown, input: Pick<Parameters<typeof prepareProductLocation>[1], 'productId' | 'locationId' | 'replaceDraftLocations'>) {
  const message = error instanceof Error ? error.message : String(error)
  if (input.replaceDraftLocations && /NOT NULL constraint failed: products\.updated_at/.test(message)) {
    return new HTTPError({ statusCode: 409, statusMessage: 'The offering or location changed. Reopen setup to continue.', data: { code: 'OFFERING_SETUP_CHANGED' }, cause: error })
  }
  if (/NOT NULL constraint failed: product_locations\.published/.test(message)) return new HTTPError({ statusCode: 409, statusMessage: 'The offering or its availability changed before location publication. Review it and retry.', data: { code: 'PRODUCT_LOCATION_PUBLICATION_CONFLICT', product_id: input.productId, location_id: input.locationId }, cause: error })
  return error
}

export async function setProductLocation(db: DbClient, input: Parameters<typeof prepareProductLocation>[1] & { locationId: string }): Promise<void> {
  const queries = await prepareProductLocation(db, input)
  if (queries.length) await executeBatch(db, queries, { operation: 'Set product location' }).catch(error => { throw productLocationWriteError(error, input) })
}

export async function removeProductLocation(db: DbClient, input: {
  organizationId: string; productId: string; locationId: string
}): Promise<void> {
  const organization = await queryFirst<{ organization_id: string }>(db, 'SELECT organization_id FROM business_locations WHERE organization_id = ? AND id = ?', [input.organizationId, input.locationId])
  if (!organization) notFound('Location not found')
  const home = await queryFirst<{ product_id: string }>(db, 'SELECT product_id FROM product_stay_configs WHERE organization_id = ? AND product_id = ? AND location_id = ?', [input.organizationId, input.productId, input.locationId])
  if (home) conflict('A place to stay cannot leave the location it is at; delete the place to stay instead')
  // A table is seated through this location's hours; without the location it has no open time.
  const table = await queryFirst<{ id: string }>(db, "SELECT id FROM products WHERE organization_id = ? AND id = ? AND kind = 'table'", [input.organizationId, input.productId])
  if (table) conflict('A location\'s tables cannot leave the location they are at; delete the tables instead')
  await executeBatch(db, [
    { query: 'DELETE FROM product_locations WHERE organization_id = ? AND product_id = ? AND location_id = ?', params: [input.organizationId, input.productId, input.locationId] },
    publicResourceCacheInvalidationQuery(input.organizationId, 'product_location_changed'),
  ], { operation: 'Remove product location' })
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

/** Sections as the API returns them, each with its own picture read in one query. */
async function mapCollectionRows(db: DbClient, organizationId: string, rows: Row[]): Promise<Collection[]> {
  const images = await readMediaPlacements(db, { organizationId, ownerType: 'collection', ownerIds: rows.map(row => String(row.id)), slot: 'image' })
  return collectionRows(rows, images)
}

function collectionRows(rows: Row[], images: Awaited<ReturnType<typeof readMediaPlacements>>): Collection[] {
  return rows.map(row => ({
    id: String(row.id), organization_id: String(row.organization_id),
    location_id: row.location_id === null ? null : String(row.location_id),
    name: String(row.name), slug: String(row.slug),
    description: row.description === null ? null : String(row.description),
    image: images.get(String(row.id))?.[0] ?? null,
    sort_order: Number(row.sort_order),
    created_at: String(row.created_at), updated_at: String(row.updated_at),
    created_by: String(row.created_by), updated_by: String(row.updated_by),
  }))
}

interface CollectionReadScope { organizationId: string; locationId?: string | null; assignedUserId?: string; collectionIds?: readonly string[] }

export function prepareCollectionList(input: { organizationId: string | { sql: string }; locationId?: string | null; assignedUserId?: OfferingReadScope; collectionIds?: readonly string[] | BatchQuery; includeImages?: boolean }) {
  const assignment = input.assignedUserId ? assignedOfferingCondition(input.assignedUserId) : null
  const org = typeof input.organizationId === 'string' ? '?' : input.organizationId.sql
  const selection = `
    FROM collections
    WHERE organization_id = ${org}
      AND (? = 0 OR location_id IS ?)
      ${input.collectionIds ? `AND id IN (${Array.isArray(input.collectionIds) ? 'SELECT value FROM json_each(?)' : (input.collectionIds as BatchQuery).query})` : ''}
      ${assignment ? `AND (${assignment.unrestricted} OR EXISTS (SELECT 1 FROM collection_products cp JOIN products p ON p.id = cp.product_id AND p.organization_id = cp.organization_id
        WHERE cp.collection_id = collections.id AND cp.organization_id = collections.organization_id AND (${assignment.sql})))` : ''}
  `
  const params = [...(typeof input.organizationId === 'string' ? [input.organizationId] : []), input.locationId === undefined ? 0 : 1, input.locationId ?? null, ...(input.collectionIds ? Array.isArray(input.collectionIds) ? [d1JsonArray(input.collectionIds)] : (input.collectionIds as BatchQuery).params ?? [] : []), ...assignment?.params ?? []]
  const includeImages = input.includeImages !== false
  return {
    queries: [
      { query: `SELECT ${tableColumnsSql(schema.collections, 'collections')} ${selection} ORDER BY sort_order, name, id`, params },
      ...(includeImages ? [mediaPlacementsQuery({ organizationId: input.organizationId, ownerType: 'collection', slot: 'image',
        owners: { sql: `SELECT id ${selection}`, params } })] : []),
    ],
    read: ([rows, media]: Awaited<ReturnType<typeof executeBatch>>) =>
      collectionRows(rows!.results as Row[], includeImages ? groupMediaPlacements(media!.results) : new Map()),
  }
}

/**
 * The catalog's offerings and sections as one location sees them, and its menu: the sections holding nothing but dishes, shared or at that
 * location, and whether any menu is there at all. The Catalog and Add read the same answer.
 */
export function prepareCatalogMenu(scope: { organizationId: string | { sql: string }; assignedUserId?: OfferingReadScope }, locationId: string | null, includeImages = true) {
  const assignment = scope.assignedUserId ? assignedOfferingCondition(scope.assignedUserId) : null
  const org = typeof scope.organizationId === 'string' ? '?' : scope.organizationId.sql
  const scopeParams = [...typeof scope.organizationId === 'string' ? [scope.organizationId] : [], ...assignment?.params ?? []]
  const collectionRead = prepareCollectionList({ ...scope, includeImages })
  const queries: BatchQuery[] = [{ query: `
      SELECT p.id, p.kind,
        EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id) AS has_location,
        EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id AND pl.location_id = ?) AS at_location,
        (SELECT json_group_array(json_object('id', cp.collection_id, 'position', cp.sort_order)) FROM collection_products cp WHERE cp.organization_id = p.organization_id AND cp.product_id = p.id) AS memberships
      FROM products p WHERE p.organization_id = ${org} AND ${presentProductSql('p')}${assignment ? ` AND (${assignment.unrestricted} OR (${assignment.sql}))` : ''}`,
    params: [locationId, ...scopeParams] }, ...collectionRead.queries]
  return { queries, read([identityRows, ...collectionRows]: Awaited<ReturnType<typeof executeBatch>>) {
    const products = (identityRows!.results as { id: string; kind: ProductKind; has_location: number; at_location: number; memberships: string }[]).map(product => {
      if (!PRODUCT_KINDS.includes(product.kind)) throw new Error('The catalog contains an invalid offering kind')
      const memberships = JSON.parse(product.memberships) as { id: string; position: number }[]
      return { ...product, memberships, collection_ids: memberships.map(membership => membership.id) }
    })
    const collections = collectionRead.read(collectionRows)
    const occupied = new Set(products.flatMap(product => product.collection_ids))
    const dishSections = new Set(products.filter(product => product.kind === 'dish').flatMap(product => product.collection_ids))
    const menu = collections.filter(section => !occupied.has(section.id) || dishSections.has(section.id))
    return { products, collections, menu, atLocation(placeId: string | null) {
      if (placeId !== null && placeId !== locationId) throw new Error('The catalog read belongs to a different location')
      const includes = (section: Collection) => !placeId || section.location_id === null || section.location_id === placeId
      const scopedProducts = placeId ? products.filter(product => product.at_location) : products
      const scopedMenu = menu.filter(includes)
      return { scopedProducts, scopedCollections: collections.filter(includes), scopedMenu,
        hasMenu: scopedMenu.length > 0 || scopedProducts.some(product => product.kind === 'dish') }
    } }
  } }
}

export function prepareEditorCatalog(input: { organizationId: { sql: string }; assignedUserId?: OfferingReadScope; kind?: ProductKind; locationId?: string }) {
  const { organizationId } = input
  const cards = prepareCatalogOfferings({ ...input, includeDishes: true })
  const collections = prepareCollectionList({ ...input, locationId: undefined })
  const all = organizationProductSelection({ organizationId, assignedUserId: input.assignedUserId })
  const queries = [
    ...cards.queries,
    ...collections.queries,
    {
      query: `SELECT cp.collection_id, count(*) AS product_count, sum(p.kind = 'dish') AS dish_count
        FROM (SELECT p.id, p.kind ${all.selection}) p
        JOIN collection_products cp ON cp.organization_id = ${organizationId.sql} AND cp.product_id = p.id GROUP BY cp.collection_id`,
      params: all.params,
    },
  ]
  return { queries, read(rows: D1Result[]) {
    const counts = new Map((rows.at(-1)!.results as { collection_id: string; product_count: number; dish_count: number }[])
      .map(({ collection_id, ...counts }) => [collection_id, counts]))
    return {
      collections: collections.read(rows.slice(cards.queries.length, -1)).map(row => ({
        ...row, product_count: counts.get(row.id)?.product_count ?? 0, dish_count: counts.get(row.id)?.dish_count ?? 0,
      })),
      products: cards.read(rows.slice(0, cards.queries.length)).offerings.map(({ product, internalName, image }): CatalogProduct => ({
        id: product.id, name: product.name, kind: product.kind, active: product.active, variants: product.variants,
        collections: product.collections, locations: product.locations, publications: product.publications, image: image ?? null,
        stay: internalName === null ? null : { internal_name: internalName },
        booking: product.booking ? { held_online: product.booking.held_online, duration_minutes: product.booking.duration_minutes } : null,
      })),
    }
  } }
}

export async function listCollections(db: DbClient, input: CollectionReadScope): Promise<Collection[]> {
  const plan = prepareCollectionList(input)
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read collections and pictures' }))
}

export async function createCollection(db: DbClient, input: {
  organizationId: string; collection: CreateCollectionInput; actor: Actor; firstAtLocation?: true
  /** Its products in order, written with it. */
  productIds?: string[]
}): Promise<Collection> {
  const name = requireTrimmedProductString(input.collection.name, 'name', PRODUCT_LIMITS.collectionName)
  const productIds = input.productIds === undefined ? null : collectionProductIds(input.productIds, 'product_ids', PRODUCT_LIMITS.collectionProducts)
  if (productIds?.length) {
    const found = new Set((await queryAll<{ id: string }>(db, 'SELECT id FROM products WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?))', [input.organizationId, JSON.stringify(productIds)])).map(product => product.id))
    const missing = productIds.filter(id => !found.has(id))
    if (missing.length) throw new HTTPError({ statusCode: 400, message: 'Collection contains products outside this organization or missing products', data: { missing_product_ids: missing } })
  }
  if (input.collection.location_id && !await queryFirst(db, 'SELECT 1 FROM business_locations WHERE organization_id = ? AND id = ?', [input.organizationId, input.collection.location_id])) {
    notFound('Location not found')
  }
  const slug = await uniqueCollectionSlug(db, input.organizationId, input.collection.location_id ?? null, name)
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  await executeBatch(db, [{
    query: `INSERT INTO collections (id, organization_id, location_id, name, slug, description, sort_order, created_at, updated_at, created_by, updated_by)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            ${input.firstAtLocation ? 'WHERE NOT EXISTS (SELECT 1 FROM collections WHERE organization_id = ? AND location_id IS ?)' : ''}`,
    params: [id, input.organizationId, input.collection.location_id ?? null, name, slug,
      normalizeOptionalProductString(input.collection.description, 'description', PRODUCT_LIMITS.collectionDescription),
      input.collection.sort_order ?? 0, now, now, input.actor.actorId, input.actor.actorId,
      ...(input.firstAtLocation ? [input.organizationId, input.collection.location_id ?? null] : [])],
  }, ...(productIds?.length ? [...collectionProductsWrites(input.organizationId, id, productIds, input.actor, now), collectionProductsGuard(input.organizationId, id, productIds, input.actor)] : []),
  publicResourceCacheInvalidationQuery(input.organizationId, 'collection_created')], { operation: 'Create collection' })
  const row = await queryFirst<Row>(db, 'SELECT * FROM collections WHERE organization_id = ? AND id = ?', [input.organizationId, id])
  if (!row) conflict('A menu section already exists at this location. Reopen menu setup to continue.')
  return (await mapCollectionRows(db, input.organizationId, [row]))[0]!
}

async function uniqueCollectionSlug(db: DbClient, organizationId: string, locationId: string | null, base: string): Promise<string> {
  for (let attempt = 0; attempt < MAX_SLUG_SUFFIX_ATTEMPTS; attempt += 1) {
    const candidate = slugCandidate(base, attempt)
    const clash = await queryFirst<{ id: string }>(db, `
      SELECT id FROM collections WHERE organization_id = ?  AND location_id IS ? AND slug = ?
    `, [organizationId, locationId, candidate])
    if (!clash) return candidate
  }
  conflict('Could not derive a unique collection slug')
}

/**
 * A collection's name, description, place among its scope's collections and products, in one batch:
 * all of it saves or none of it. sort_order in the patch is a raw value; sortOrder is a place.
 */
export async function updateCollection(db: DbClient, input: {
  organizationId: string; collectionId: string; patch: UpdateCollectionInput; actor: Actor; expectedUpdatedAt?: string
  sortOrder?: number
  products?: Omit<Parameters<typeof planCollectionProducts>[1], 'organizationId' | 'collectionId' | 'actor'>
}): Promise<Collection> {
  const existing = await queryFirst<Row>(db, 'SELECT * FROM collections WHERE organization_id = ? AND id = ?', [input.organizationId, input.collectionId])
  if (!existing) notFound('Collection not found')
  const expected = input.expectedUpdatedAt
  const now = new Date(Math.max(Date.now(), Date.parse(String(existing.updated_at)) + 1)).toISOString()
  const order = input.sortOrder === undefined ? null : await planCollectionPlace(db, {
    organizationId: input.organizationId, collectionId: input.collectionId, locationId: existing.location_id === null ? null : String(existing.location_id), place: input.sortOrder, actor: input.actor })
  const products = input.products === undefined ? null : await planCollectionProducts(db, { ...input.products, organizationId: input.organizationId, collectionId: input.collectionId, actor: input.actor })
  const [updated] = await executeBatch(db, [{
    query: `UPDATE collections SET name = ?, description = ?, sort_order = ?, updated_at = ?, updated_by = ?
            WHERE organization_id = ? AND id = ?${expected === undefined ? '' : ' AND updated_at = ?'}`,
    params: [
      input.patch.name === undefined ? String(existing.name) : requireTrimmedProductString(input.patch.name, 'name', PRODUCT_LIMITS.collectionName),
      input.patch.description === undefined ? existing.description : normalizeOptionalProductString(input.patch.description, 'description', PRODUCT_LIMITS.collectionDescription),
      input.patch.sort_order ?? Number(existing.sort_order), now, input.actor.actorId,
      input.organizationId, input.collectionId,
      ...(expected === undefined ? [] : [expected]),
    ],
  }, publicResourceCacheInvalidationQuery(input.organizationId, 'collection_updated', { query: 'changes() = 1', params: [] }),
  // A collection that changed since it was read refuses the whole batch, its place and products included.
  ...(order || products ? [{ query: 'UPDATE collections SET updated_at = NULL WHERE organization_id = ? AND id = ? AND updated_at IS NOT ?', params: [input.organizationId, input.collectionId, now] }] : []),
  ...order?.queries ?? [], ...products?.queries ?? []], { operation: 'Update collection' }).catch((error: unknown) => {
    if (/NOT NULL constraint failed: collections\.updated_at/.test(error instanceof Error ? error.message : String(error))) {
      if (expected !== undefined) conflict('This section changed while you were editing. Reopen setup to continue.')
      notFound('Collection not found')
    }
    order?.failed(error)
    products?.failed(error)
    throw error
  })
  if (updated?.meta.changes !== 1) {
    if (expected !== undefined) conflict('This section changed while you were editing. Reopen setup to continue.')
    notFound('Collection not found')
  }
  const row = await queryFirst<Row>(db, 'SELECT * FROM collections WHERE organization_id = ? AND id = ?', [input.organizationId, input.collectionId])
  if (!row) notFound('Collection not found')
  return (await mapCollectionRows(db, input.organizationId, [row]))[0]!
}

export async function deleteCollection(db: DbClient, input: { organizationId: string; collectionId: string }): Promise<void> {
  const existing = await queryFirst<{ organization_id: string }>(db, 'SELECT organization_id FROM collections WHERE organization_id = ? AND id = ?', [input.organizationId, input.collectionId])
  if (!existing) notFound('Collection not found')
  // Membership cascades; the products themselves are untouched. Deleting a
  // grouping is not deleting what was grouped. Its own picture goes with it.
  await executeBatch(db, [
    buildDeleteOwnerPlacementsQuery({ ownerType: 'collection', ownerId: input.collectionId, organizationId: input.organizationId }),
    { query: 'DELETE FROM collections WHERE organization_id = ? AND id = ?', params: [input.organizationId, input.collectionId] },
    publicResourceCacheInvalidationQuery(existing.organization_id, 'collection_deleted'),
  ], { operation: 'Delete collection' })
}

/**
 * Set a collection's complete membership and order.
 *
 * The caller supplies the whole intended list; a partial list is a different
 * operation and is rejected upstream. Position lives on the membership row, so
 * the same product can sit third here and first somewhere else without being
 * copied.
 */
function collectionProductIds(value: unknown, field: string, limit?: number): string[] {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id.trim())) invalid(`${field} must contain non-empty IDs`)
  const ids = (value as string[]).map(id => id.trim())
  if (limit !== undefined && ids.length > limit) invalid(`${field} may contain at most ${limit} products`)
  if (new Set(ids).size !== ids.length) invalid(`${field} must be unique`)
  return ids
}

function collectionProductsChanged(collectionId: string, cause?: unknown): never {
  throw new HTTPError({ statusCode: 409, statusMessage: 'The section membership or order changed while you were editing. Nothing was changed; reload the sections and try again.', data: { code: 'COLLECTION_PRODUCTS_CHANGED', field: 'expected_product_ids', collection_id: collectionId }, cause })
}

/** A mismatch must fail the complete batch, including an empty or deleted collection. */
function collectionProductsGuard(organizationId: string, collectionId: string, productIds: string[], actor: Actor): BatchQuery {
  return {
    query: `INSERT INTO collection_products (organization_id, collection_id, product_id, sort_order, created_by, updated_by)
      SELECT ?, ?, '__collection_membership_guard__', -1, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM collections WHERE organization_id = ? AND id = ?)
        OR (SELECT json_group_array(product_id) FROM (
          SELECT product_id FROM collection_products WHERE organization_id = ? AND collection_id = ? ORDER BY sort_order, product_id)) <> ?`,
    params: [organizationId, collectionId, actor.actorId, actor.actorId, organizationId, collectionId, organizationId, collectionId, JSON.stringify(productIds)],
  }
}

/** The one membership writer, used for a replacement and both sides of a move. */
function collectionProductsWrites(organizationId: string, collectionId: string, productIds: string[], actor: Actor, now: string): BatchQuery[] {
  const ids = JSON.stringify(productIds)
  return [{
    query: 'DELETE FROM collection_products WHERE organization_id = ? AND collection_id = ? AND product_id NOT IN (SELECT value FROM json_each(?))', params: [organizationId, collectionId, ids],
  }, {
    query: `INSERT INTO collection_products (organization_id, collection_id, product_id, sort_order, created_at, updated_at, created_by, updated_by)
      SELECT ?, ?, value, CAST(key AS INTEGER), ?, ?, ?, ? FROM json_each(?) WHERE 1
      ON CONFLICT (collection_id, product_id) DO UPDATE SET sort_order = excluded.sort_order, updated_at = excluded.updated_at, updated_by = excluded.updated_by
        WHERE collection_products.organization_id = excluded.organization_id AND collection_products.sort_order <> excluded.sort_order`,
    params: [organizationId, collectionId, now, now, actor.actorId, actor.actorId, ids],
  }]
}

export async function setCollectionProducts(db: DbClient, input: Parameters<typeof planCollectionProducts>[1]) {
  const plan = await planCollectionProducts(db, input)
  await executeBatch(db, plan.queries, { operation: 'Set collection products' }).catch((error: unknown) => {
    plan.failed(error)
    throw error
  })
  return plan.result
}

/** The writes that set a collection's products and their order, and move the ones left out, for the caller's batch. */
async function planCollectionProducts(db: DbClient, input: {
  organizationId: string; collectionId: string; productIds: string[]; expectedProductIds?: string[]; moveTo?: SetCollectionProductsInput['move_to']; actor: Actor
}) {
  const productIds = collectionProductIds(input.productIds, 'product_ids', PRODUCT_LIMITS.collectionProducts)
  const expected = input.expectedProductIds === undefined ? undefined : collectionProductIds(input.expectedProductIds, 'expected_product_ids', PRODUCT_LIMITS.collectionProducts)
  const move = input.moveTo
  if (move !== undefined && (!move || typeof move !== 'object' || Array.isArray(move)
    || Object.keys(move).some(key => !['collection_id', 'expected_product_ids'].includes(key))
    || typeof move.collection_id !== 'string' || !move.collection_id.trim())) invalid('move_to must name its destination collection and complete expected_product_ids')
  if (move && expected === undefined) invalid('A move requires expected_product_ids for the source section')
  const targetId = move?.collection_id.trim()
  if (targetId === input.collectionId) invalid('A move must name a different destination collection')
  const targetExpected = move ? collectionProductIds(move.expected_product_ids, 'move_to.expected_product_ids', PRODUCT_LIMITS.collectionProducts) : undefined
  const collectionIds = [input.collectionId, ...(targetId ? [targetId] : [])]
  const collections = await queryAll<{ id: string }>(db, 'SELECT id FROM collections WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?))', [input.organizationId, JSON.stringify(collectionIds)])
  if (collections.length !== collectionIds.length) notFound('Collection not found')
  const members = await queryAll<{ collection_id: string; product_id: string }>(db, `SELECT collection_id, product_id FROM collection_products
    WHERE organization_id = ? AND collection_id IN (SELECT value FROM json_each(?)) ORDER BY collection_id, sort_order, product_id`, [input.organizationId, JSON.stringify(collectionIds)])
  const source = members.filter(row => row.collection_id === input.collectionId).map(row => row.product_id)
  const target = targetId ? members.filter(row => row.collection_id === targetId).map(row => row.product_id) : undefined
  if (expected && JSON.stringify(expected) !== JSON.stringify(source)) collectionProductsChanged(input.collectionId)
  if (targetId && JSON.stringify(targetExpected) !== JSON.stringify(target)) collectionProductsChanged(targetId)
  const removed = source.filter(id => !productIds.includes(id))
  if (move && (productIds.some(id => !source.includes(id)) || !removed.length)) invalid('A move must remove existing source products and cannot add products to the source')
  const targetIds = target ? [...target, ...removed.filter(id => !target.includes(id))] : undefined
  if (targetIds && targetIds.length > PRODUCT_LIMITS.collectionProducts) invalid(`The destination may contain at most ${PRODUCT_LIMITS.collectionProducts} products`)
  const products = await queryAll<{ id: string }>(db, 'SELECT id FROM products WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?))', [input.organizationId, JSON.stringify(productIds)])
  const existing = new Set(products.map(product => product.id))
  const missing = productIds.filter(id => !existing.has(id))
  if (missing.length) throw new HTTPError({ statusCode: 400, message: 'Collection contains products outside this organization or missing products', data: { missing_product_ids: missing } })
  const now = new Date().toISOString()
  const queries = [
    collectionProductsGuard(input.organizationId, input.collectionId, source, input.actor),
    ...(targetId && target ? [collectionProductsGuard(input.organizationId, targetId, target, input.actor)] : []),
    ...collectionProductsWrites(input.organizationId, input.collectionId, productIds, input.actor, now),
    ...(targetId && targetIds ? collectionProductsWrites(input.organizationId, targetId, targetIds, input.actor, now) : []),
    collectionProductsGuard(input.organizationId, input.collectionId, productIds, input.actor),
    ...(targetId && targetIds ? [collectionProductsGuard(input.organizationId, targetId, targetIds, input.actor)] : []),
    publicResourceCacheInvalidationQuery(input.organizationId, 'collection_membership_changed'),
  ]
  return {
    queries,
    failed: (error: unknown) => {
      if (/collection_products_sort_order_check|FOREIGN KEY constraint failed/.test(error instanceof Error ? error.message : String(error))) collectionProductsChanged(input.collectionId, error)
    },
    result: [
      { collection_id: input.collectionId, product_ids: productIds },
      ...(targetId && targetIds ? [{ collection_id: targetId, product_ids: targetIds }] : []),
    ],
  }
}

export async function reorderCollections(db: DbClient, input: {
  organizationId: string; locationId?: string | null; collectionIds: string[]; expectedCollectionIds?: string[]; actor: Actor
}): Promise<void> {
  const plan = await planCollectionOrder(db, input)
  await executeBatch(db, plan.queries, { operation: 'Reorder collections' }).catch((error: unknown) => {
    plan.failed(error)
    throw error
  })
}

/** One collection moved to a place among its scope's collections, the others moving along. */
async function planCollectionPlace(db: DbClient, input: { organizationId: string; collectionId: string; locationId: string | null; place: number; actor: Actor }) {
  if (!Number.isSafeInteger(input.place) || input.place < 0) invalid('sort_order must be a whole number from 0')
  const others = (await listCollections(db, { organizationId: input.organizationId, locationId: input.locationId })).map(collection => collection.id).filter(id => id !== input.collectionId)
  return planCollectionOrder(db, { organizationId: input.organizationId, locationId: input.locationId, actor: input.actor,
    collectionIds: [...others.slice(0, input.place), input.collectionId, ...others.slice(input.place)] })
}

async function planCollectionOrder(db: DbClient, input: {
  organizationId: string; locationId?: string | null; collectionIds: string[]; expectedCollectionIds?: string[]; actor: Actor
}) {
  const collectionIds = collectionProductIds(input.collectionIds, 'collection_ids')
  const expected = input.expectedCollectionIds === undefined ? undefined : collectionProductIds(input.expectedCollectionIds, 'expected_collection_ids')
  const existing = await listCollections(db, { organizationId: input.organizationId, locationId: input.locationId })
  const current = existing.map(collection => collection.id)
  const changed = (cause?: unknown): never => { throw new HTTPError({ statusCode: 409, statusMessage: 'The section order changed while you were editing. Nothing was changed; reload the menu and try again.', data: { code: 'COLLECTION_ORDER_CHANGED', field: 'expected_collection_ids' }, cause }) }
  if (expected && JSON.stringify(expected) !== JSON.stringify(current)) changed()
  const intended = new Set(collectionIds)
  // A partial order would leave the unnamed collections at whatever position
  // they had, which is not an order anyone chose.
  if (intended.size !== existing.length || existing.some(collection => !intended.has(collection.id))) {
    invalid('collection_ids must list every collection in this scope exactly once')
  }
  const now = new Date().toISOString()
  const scope = input.locationId === undefined ? '' : 'AND location_id IS ?'
  return {
    queries: [
      {
        query: `INSERT INTO collections (id, organization_id, name, slug, sort_order, created_by, updated_by)
          SELECT ?, ?, 'Order changed', 'order-changed', -1, ?, ? WHERE
            (SELECT json_group_array(id) FROM (SELECT id FROM collections WHERE organization_id = ? ${scope} ORDER BY sort_order, name, id)) <> ?`,
        params: [crypto.randomUUID(), input.organizationId, input.actor.actorId, input.actor.actorId, input.organizationId, ...(input.locationId === undefined ? [] : [input.locationId]), JSON.stringify(current)],
      },
      {
        query: `UPDATE collections SET sort_order = (SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value = collections.id), updated_at = ?, updated_by = ?
          WHERE organization_id = ? AND id IN (SELECT value FROM json_each(?))`,
        params: [JSON.stringify(collectionIds), now, input.actor.actorId, input.organizationId, JSON.stringify(collectionIds)],
      },
      publicResourceCacheInvalidationQuery(input.organizationId, 'collection_reordered'),
    ] as BatchQuery[],
    failed: (error: unknown) => {
      if (/collections_sort_order_check/.test(error instanceof Error ? error.message : String(error))) changed(error)
    },
  }
}

/** The products a menu update names, loaded and hydrated in one pass. */
async function listProductsByIds(db: DbClient, organizationId: string, ids: string[]): Promise<Product[]> {
  if (ids.length === 0) return []
  return listOrganizationProducts(db, { organizationId, productIds: { query: 'SELECT value FROM json_each(?)', params: [d1JsonArray(ids)] } })
}

/** The dishes one menu update creates or edits, matched by product_id. */
async function planMenuProducts(db: DbClient, input: {
  organizationId: string
  products: Array<MenuSectionInput['items'][number] & { kind: 'dish' }>
  actor: Actor
}): Promise<{ perProduct: BatchQuery[][]; now: string; products: PlannedProduct[]; addedIds: string[]; changedIds: string[] }> {
  // What is the same for every row in one menu update is asked once: the
  // tenant's attribute vocabulary, the site's currency, the organization's
  // slugs, who owns every id the request supplied, and the products the
  // request names.
  const requestedIds = input.products.map(entry => entry.product_id).filter((id): id is string => Boolean(id))
  const [knownSlugs, existingProducts] = await Promise.all([
    loadProductSlugs(db, input.organizationId),
    listProductsByIds(db, input.organizationId, requestedIds),
  ])
  const organization = await organizationProductFacts(db, input.organizationId)
  const idOwners = await loadSuppliedIdOwners(db, input.products.flatMap(entry => (entry.variants ?? []).map(variant => variant.id).filter((id): id is string => Boolean(id))))
  const byId = new Map(existingProducts.map(product => [product.id, product]))

  const taken = new Set<string>()
  const now = new Date().toISOString()
  // Kept per product, not flattened: rewriting a product deletes its prices
  // before restating them, so a batch boundary in the middle of one
  // leaves that product half-rewritten. Whole products are what a batch is
  // filled with.
  const perProduct: BatchQuery[][] = []
  const plannedProducts: PlannedProduct[] = []
  const removals: Array<{ productId: string; keptVariants: string }> = []
  const addedIds: string[] = [], changedIds: string[] = []

  for (const entry of input.products) {
    const { product_id: productId, ...rest } = entry
    const current = productId ? byId.get(productId) : undefined
    if (current) {
      const planned = await planProductUpdate(db, {
        organizationId: input.organizationId, current, patch: rest, actor: input.actor, now,
        organization, takenSlugs: taken, idOwners, knownSlugs,
        // One invalidation per site at the end of the batch, not one per product.
        cacheInvalidations: [],
      })
      plannedProducts.push(planned.product)
      perProduct.push(planned.writes)
      // A menu update puts every item on sale, so one that was not on sale before is news too.
      if (planned.changedFields.some(field => ANNOUNCED_PRODUCT_FIELDS.includes(field)) || !current.publications.some(publication => publication.published)) changedIds.push(current.id)
      removals.push({ productId: current.id, keptVariants: planned.keptVariants })
      continue
    }
    const planned = await planProduct(db, input.organizationId, rest as CreateProductInput, {
      organizationId: input.organizationId, existingId: productId, organization, takenSlugs: taken, idOwners, knownSlugs,
    })
    assertVariantPricesConsistent(planned)
    plannedProducts.push(planned)
    addedIds.push(planned.id)
    const creates = productWrites(input.organizationId, planned, input.actor, now, 'insert')
    // Withheld until the menu update publishes it.
    if (input.organizationId) {
      creates.push({
        query: `INSERT INTO product_publications (organization_id, product_id, published, created_at, updated_at, created_by, updated_by)
                VALUES (?, ?, 0, ?, ?, ?, ?)
                ON CONFLICT (product_id, organization_id) DO NOTHING`,
        params: [input.organizationId, planned.id, now, now, input.actor.actorId, input.actor.actorId],
      })
    }
    perProduct.push(creates)
  }

  // Nothing is written while a booking points at a variant the update would
  // remove: the caller is told, and its whole update is refused.
  const booked = await bookedRemovals(db, input.organizationId, removals)
  if (booked.length > 0) {
    conflict(`${booked.join(', ')} ${booked.length > 1 ? 'have' : 'has'} bookings, so ${booked.length > 1 ? 'they cannot be removed' : 'it cannot be removed'}. Turn ${booked.length > 1 ? 'them' : 'it'} off instead.`)
  }

  // A product whose rewrite alone exceeds what one batch can carry is refused
  // before anything runs: there is no way to apply it atomically, and applying
  // it in pieces is what leaves a product half-written.
  const oversized = perProduct.findIndex(product => product.length > MAX_D1_BATCH_STATEMENTS)
  if (oversized >= 0) {
    invalid(`products[${oversized}] needs ${perProduct[oversized]!.length} statements to rewrite, more than the ${MAX_D1_BATCH_STATEMENTS} one transaction can carry`)
  }
  // One tenant, so one projection to invalidate: this used to ask which sites
  // carried the named products, a question with only one possible answer now.
  perProduct.push([publicResourceCacheInvalidationQuery(input.organizationId, 'products_reconciled')])

  return { perProduct, now, products: plannedProducts, addedIds, changedIds }
}

export interface MenuSectionInput {
  collection_id?: string
  name: string
  items: Array<Omit<UpdateProductInput, 'kind' | 'variants' | 'variants_mode' | 'details' | 'details_mode'> & {
    /** Menu reconciliation supplies a complete detail map when it changes details. */
    details?: CreateProductInput['details']
    product_id?: string
    name: string
    variants?: Array<Omit<ProductVariantPatchInput, 'prices_mode'>>
  }>
}

/** Complete the public menu without exposing publication or block setup to its owner. */
export async function updateMenu(db: DbClient, input: {
  organizationId: string; locationId: string; sections: MenuSectionInput[]; idempotencyKey: string; actor: Actor; env: CloudflareEnv
}): Promise<{ sections: Array<{ collection: Collection; products: Product[] }>; replayed: boolean }> {
  const { organizationId, locationId, actor } = input
  const location = await queryFirst<{ id: string }>(db, "SELECT id FROM business_locations WHERE id = ? AND organization_id = ? AND status = 'active'", [locationId, organizationId])
  if (!location) notFound('Active location not found')
  if (!input.sections.length || input.sections.length > 30 || input.sections.reduce((count, section) => count + section.items.length, 0) > PRODUCT_LIMITS.reconcile) invalid(`A menu update requires 1–30 sections and at most ${PRODUCT_LIMITS.reconcile} items`)
  const names = input.sections.map(section => section.name.trim().toLocaleLowerCase())
  if (names.some(name => !name) || new Set(names).size !== names.length) invalid('Section names must be non-empty and unique')
  const dedupeKey = `menu:${organizationId}:${input.idempotencyKey}`
  const requestHash = await creationRequestHash({ locationId, sections: input.sections })
  const replay = await readCreationRecord(db, dedupeKey)
  if (replay && replay.requestHash !== requestHash) conflict('This idempotency key belongs to a different menu update')
  const read = async (replayed: boolean) => {
    const collections = await listCollections(db, { organizationId, locationId })
    const sections = await Promise.all(collections.map(async collection => ({ collection, products: await listCollectionProducts(db, { organizationId, collectionId: collection.id }) })))
    return { sections, replayed }
  }
  if (replay) return read(true)
  const [collections, existing] = await Promise.all([listCollections(db, { organizationId, locationId }), listLocationProducts(db, { organizationId, locationId })])
  const sections = await Promise.all(input.sections.map(async (section, index) => {
    const collection = section.collection_id ? collections.find(row => row.id === section.collection_id) : collections.find(row => row.name.trim().toLocaleLowerCase() === names[index])
    if (section.collection_id && !collection) notFound('Menu section not found at this location')
    const id = collection?.id ?? `menu-section-${(await creationRequestHash([dedupeKey, index])).slice(0, 32)}`
    const items = await Promise.all(section.items.map(async (item, at) => {
      const matches = item.product_id ? existing.filter(row => row.id === item.product_id) : existing.filter(row => row.kind === 'dish' && row.name.trim().toLocaleLowerCase() === item.name.trim().toLocaleLowerCase())
      if (matches.length > 1) invalid(`More than one menu item is named ${item.name}; supply product_id`)
      if (item.product_id && !matches.length) notFound(`Menu item ${item.product_id} not found at this location`)
      if (matches[0] && matches[0].kind !== 'dish') invalid('A menu section can contain only dishes')
      return { ...item, kind: 'dish' as const, active: item.active ?? matches[0]?.active ?? true, product_id: matches[0]?.id ?? `menu-item-${(await creationRequestHash([dedupeKey, index, at])).slice(0, 32)}` }
    }))
    return { id, collection, name: section.name.trim(), items }
  }))
  const products = sections.flatMap(section => section.items)
  const ids = products.map(product => product.product_id)
  if (new Set(ids).size !== ids.length) invalid('Each menu item must occur in exactly one supplied section')
  const { perProduct, now, products: plannedProducts, addedIds, changedIds } = await planMenuProducts(db, { organizationId, products, actor })
  const currency = await organizationDefaultCurrency(db, organizationId)
  const unpriced = plannedProducts.filter(product => !currency || !product.variants.some(variant => variant.active && selectPrice(variant.prices, { currency, location_id: locationId })) && !product.details[PRICING_NOTE_HANDLE])
  if (unpriced.length) throw new HTTPError({ statusCode: 400, statusMessage: 'These menu items need their prices before the menu can be published', data: { missing_prices: unpriced.map(product => ({ product_id: product.id, name: product.name })) } })
  const writes: BatchQuery[] = perProduct.flat()
  for (const section of sections) {
    const slug = section.collection?.slug ?? await uniqueCollectionSlug(db, organizationId, locationId, section.name)
    writes.push({ query: `INSERT INTO collections(id, organization_id, location_id, name, slug, description, sort_order, created_at, updated_at, created_by, updated_by)
      VALUES (?, ?, ?, ?, ?, NULL, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM collections WHERE organization_id=? AND location_id IS ?), ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,updated_at=excluded.updated_at,updated_by=excluded.updated_by`, params: [section.id, organizationId, locationId, section.name, slug, organizationId, locationId, now, now, actor.actorId, actor.actorId] })
    writes.push({ query: `DELETE FROM collection_products WHERE organization_id=? AND product_id IN (SELECT value FROM json_each(?))
      AND collection_id IN (SELECT id FROM collections WHERE organization_id=? AND location_id=? AND id<>?)`,
    params: [organizationId, d1JsonArray(section.items.map(item => item.product_id)), organizationId, locationId, section.id] })
    section.items.forEach(item => writes.push({ query: `INSERT INTO collection_products(organization_id,collection_id,product_id,sort_order,created_at,updated_at,created_by,updated_by)
      VALUES(?,?,?,(SELECT COALESCE(MAX(sort_order), -1) + 1 FROM collection_products WHERE organization_id=? AND collection_id=?),?,?,?,?)
      ON CONFLICT(collection_id,product_id) DO NOTHING`, params: [organizationId, section.id, item.product_id, organizationId, section.id, now, now, actor.actorId, actor.actorId] }))
  }
  writes.push({ query: `INSERT INTO product_locations(organization_id,product_id,location_id,active,published,created_at,updated_at,created_by,updated_by)
    SELECT ?,value,?,1,1,?,?,?,? FROM json_each(?) WHERE true ON CONFLICT(product_id,location_id) DO UPDATE SET active=1,published=1,updated_at=excluded.updated_at,updated_by=excluded.updated_by`, params: [organizationId, locationId, now, now, actor.actorId, actor.actorId, d1JsonArray(ids)] },
    { query: `UPDATE product_publications SET published=1,updated_at=?,updated_by=? WHERE organization_id=? AND product_id IN (SELECT value FROM json_each(?))`, params: [now, actor.actorId, organizationId, d1JsonArray(ids)] },
    organizationEventQuery({ organizationId, locationId, actorId: actor.actorId, eventType: 'product.updated', entityType: 'menu', entityId: locationId, dedupeKey, metadata: { request_hash: requestHash, product_count: ids.length, section_count: sections.length, added_ids: addedIds, changed_ids: changedIds } }))
  if (writes.length > MAX_D1_BATCH_STATEMENTS) invalid('This menu exceeds one atomic update; submit its sections in separate updates')
  try { await executeBatch(db, writes, { operation: 'Update public menu' }) } catch (error) {
    if (isStayBedAllocationConflict(error)) throw new HTTPError({ statusCode: 409, statusMessage: 'The listing bed total must cover its assigned room beds.', data: { code: 'STAY_BED_ALLOCATION_EXCEEDED', field: 'stay.beds' }, cause: error })
    const stale = /NOT NULL constraint failed: products\.updated_at/.test(error instanceof Error ? error.message : String(error))
    if (stale || isUniqueDedupeConflict(error)) {
      const completed = await readCreationRecord(db, dedupeKey)
      if (completed?.requestHash === requestHash) return read(true)
    }
    if (stale) throw new HTTPError({ statusCode: 409, statusMessage: 'The menu changed while you were editing. Nothing was changed; read its current state and retry.', data: { code: 'PRODUCT_UPDATE_CONFLICT' }, cause: error })
    throw error
  }
  return read(false)
}

import { HTTPError } from 'nitro'
import { isMembershipProduct } from '~/shared/memberships'
import { getSourceLocale } from '~/server/utils/organization-locales'
import type { GoogleReviewMetadata } from '~/shared/google-review'
import type { PublicLocationDisclosure } from '~/types/public-location'
import { projectPublicLocation, type PublicLocationPrivacySource } from '~/shared/location-sharing'
import { projectPublicLocationReview, publicLocationPrivacySql } from '~/server/utils/public-location-privacy'
import { executeBatch, queryAll, queryFirst, type DbClient } from '~/server/db'
import { publicReviewAggregateQuery, readPublicReviewAggregate, type PublicReviewAggregate } from '~/server/utils/public-review-aggregate'
import { readPublicBookingSessions } from '~/server/utils/public-session-booking'
import { hydrateProductMedia, listCollections, listLocationProducts, listOrganizationProducts, publicProduct } from '~/server/utils/product-management'
import { assertProductKind } from '~/shared/product-details'
import type { Collection, ProductBookingConfig, ProductPresentation, ProductSurface, PublicProduct, SiteProductSurface, StaffAssignment } from '~/server/types/products'
import { hasSiteProductPage, presentationForProduct, productSurfaceOf, resolveProductPresentation, presentationForSurface } from '~/utils/product-presentation'
import { isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import {
  loadExactPublicLocalizations,
  projectExactLocalizedCollection,
  projectExactLocalizedResource,
  projectLocalizedMediaAlt,
  resolveLocalizedRouteResourceId,
  type ExactPublicLocalization,
} from '~/server/utils/public-localization'
import { listPublicLocaleRepresentations } from '~/server/utils/public-locale-representations'
import type { PublicLocaleRepresentation } from '~/utils/public-resource-contracts'
import { parsePostalAddress, type PostalAddress } from '~/utils/postal-address'
import { publicTenantVisibilitySql } from '~/server/utils/public-base'
import { selectProductCollectionSiblings, type ProductCollectionSibling } from '~/utils/product-seo'
import { getPublicTenantPageForPath } from '~/server/utils/public-tenant-pages'
import { resolvePublishedTenantPageIdentity } from '~/server/utils/content/pages'
import type { LodgingConfirmationMode } from '~/shared/lodging-booking'
import { readLodgingBookingPolicy } from '~/server/utils/lodging-booking-policy'
import { readStripeCheckoutSetup } from '~/server/utils/stripe-connect'
import type { CloudflareEnv } from '~/server/utils/auth'

interface PublicProductOrganizationRow {
  id: string
  name: string
  vertical: string
  theme_id: string
  default_currency: string
}

export interface PublicProductLocation extends PublicLocationDisclosure {
  id: string
  slug: string
  title: string
  /** The zone this branch states its times in — what turns a session into a wall clock. */
  timezone: string
  /** Ordinary business addresses remain public; homes share public_area instead. */
  address: PostalAddress | null
  phone: string | null
  maps_url: string | null
  latitude: number | null
  longitude: number | null
  /** Where it is on a map: the location's place, coordinates or address. */
  map_embed_url: string | null
  pickup_enabled: boolean
}

type PublicProductLocationRow = Omit<PublicProductLocation, keyof PublicLocationDisclosure | 'pickup_enabled'> & PublicLocationPrivacySource & {
  pickup_enabled: number
  address: string | null
  maps_url: string | null
  latitude: number | null
  longitude: number | null
}

function publicProductLocations(rows: PublicProductLocationRow[], localizations?: readonly ExactPublicLocalization[]): PublicProductLocation[] {
  const sources = new Map(rows.map(row => [row.id, row]))
  const locations = rows.map(({ stay_map_sharing: _sharing, is_stay_location: _protected, ...row }) => ({ ...row, address: parsePostalAddress(row.address), pickup_enabled: row.pickup_enabled === 1 }))
  const localized = localizations ? projectExactLocalizedCollection('business_location', locations, localizations) : locations
  return localized.map(location => {
    const source = sources.get(location.id)
    if (!source) throw new Error('Public product location privacy source is unavailable')
    return projectPublicLocation(location, source)
  })
}

export interface PublicProductCollection {
  organization: PublicProductOrganizationRow
  currency: CurrencyCode
  presentation: ProductPresentation
  locations: PublicProductLocation[]
  products: PublicProduct[]
  /**
   * Site and location collections, in merchandising order. These replace the
   * old per-location category, so a template groups by explicit membership
   * rather than by a column copied onto every product.
   */
  collections: Collection[]
}

/** What the page needs to know about this product's booking capability. */
export type PublicProductBooking = Omit<ProductBookingConfig, StaffAssignment>

/** One occurrence, as the product page and its structured data read it. */
export interface PublicProductSession {
  id: string
  starts_at: string
  ends_at: string
  timezone: string
  remaining: number | null
  is_full: boolean
  /** When this occurrence was scheduled, and so when its seats went on sale. */
  created_at: string | null
}

export interface PublicProductDetail extends PublicProductCollection {
  location: PublicProductLocation | null
  scope_required?: boolean
  online_available?: boolean
  product: PublicProduct
  /**
   * Present exactly when the Product takes bookings.
   *
   * The existence of the config row is the capability — not a non-null
   * duration, not the vertical, not a type discriminator. `null` means this
   * page shows no booking affordance at all, which is different from a
   * bookable Product with nothing scheduled.
   */
  booking: PublicProductBooking | null
  locale_representations: PublicLocaleRepresentation[]
}

export interface PublicProductDetailPayload {
  product: PublicProduct
  location: PublicProductLocation | null
  locations?: PublicProductLocation[]
  scope_required?: boolean
  online_available?: boolean
  currency: CurrencyCode
  vertical: string
  organization_name: string
  reviews: PublicProductReview[]
  reviews_aggregate: PublicReviewAggregate | null
  booking: PublicProductBooking | null
  sessions: PublicProductSession[]
  collection_name: string
  collection_siblings: ProductCollectionSibling[]
  locale_representations: PublicLocaleRepresentation[]
  /** A place to stay is paid for on the site only once the business's Payments setup is complete; until then it takes enquiries. */
  stay_checkout_available: boolean
  stay_confirmation_mode: LodgingConfirmationMode | null
}

export interface PublicProductReview {
  id: string
  author_name: string
  rating: number
  title: string | null
  content: string
  source: string
  original_reference: string | null
  google_review_metadata: GoogleReviewMetadata | null
  original_review_date: string | null
  created_at: string
}

// The site's signed preview authorization also lets the owner read saved
// Products before their site or offering is ready for guests.
async function loadProductOrganization(db: DbClient, organizationId: string, routeKind: ProductSurface, previewAuthorized: boolean) {
  const organization = await queryFirst<PublicProductOrganizationRow>(db, `
    SELECT id, name, vertical, theme_id, default_currency
      FROM organization
     WHERE id = ? AND ${publicTenantVisibilitySql('organization', previewAuthorized)}
       AND name IS NOT NULL AND trim(name) <> ''
     LIMIT 1
  `, [organizationId])
  if (!organization) return null
  // Supported sites can carry dishes, experiences, practice areas and consultations, and homes.
  const verticalPresentation = resolveProductPresentation(organization.vertical)
  if (!verticalPresentation) return null
  const presentation = presentationForSurface(organization.vertical, routeKind)
  if (presentation.locationCollectionSegment !== routeKind) return null
  if (!isCurrencyCode(organization.default_currency)) throw new Error(`Unsupported organization currency: ${organization.default_currency}`)
  return { organization, presentation, currency: organization.default_currency }
}

type CollectionTarget = { slug: string } | { id: string }

async function loadPublicProductCollection(
  db: DbClient,
  organizationId: string,
  routeKind: ProductSurface,
  previewAuthorized: boolean,
  locationSlug?: string | null,
  env?: CloudflareEnv,
  localizations?: readonly ExactPublicLocalization[],
  target?: CollectionTarget,
): Promise<PublicProductCollection | null> {
  const [resolved, locations, scopedProducts] = await Promise.all([
    loadProductOrganization(db, organizationId, routeKind, previewAuthorized),
    queryAll<PublicProductLocationRow>(db, `
      SELECT bl.id, bl.slug, bl.title, bl.timezone, bl.address, bl.phone, bl.maps_url, bl.latitude, bl.longitude, bl.pickup_enabled, ${publicLocationPrivacySql('bl')}
        FROM business_locations bl
       WHERE bl.organization_id = ? AND bl.status = 'active'
         ${locationSlug ? 'AND bl.slug = ?' : ''}
       ORDER BY bl.title, bl.id
    `, [organizationId, ...(locationSlug ? [locationSlug] : [])]).then(rows => publicProductLocations(rows, localizations)),
    target ? queryAll<{ id: string }>(db, `
      WITH selected AS (SELECT id FROM products WHERE organization_id = ? AND ${'id' in target ? 'id' : 'slug'} = ?)
      SELECT id FROM selected UNION
      SELECT sibling.product_id FROM collection_products own
      JOIN collection_products sibling ON sibling.organization_id = own.organization_id AND sibling.collection_id = own.collection_id
      WHERE own.organization_id = ? AND own.product_id IN (SELECT id FROM selected)
    `, [organizationId, 'id' in target ? target.id : target.slug, organizationId]) : undefined,
  ])
  if (!resolved || (locationSlug && locations.length !== 1) || scopedProducts?.length === 0) return null
  const productIds = scopedProducts?.map(row => row.id)
  const kind = routeKind === 'experiences' ? 'experience' : routeKind === 'menu' ? 'dish' : routeKind === 'stays' ? 'stay' : undefined
  let setup: ReturnType<typeof readStripeCheckoutSetup> | undefined
  const paymentSetup = () => {
    if (!env) throw new Error('The organization environment is required to assess paid booking readiness')
    return setup ??= readStripeCheckoutSetup(db, organizationId, env)
  }
  // Guests only see published, ready offerings. A signed site preview reads
  // the same saved catalog before publication and booking setup are complete.
  const [catalogProducts, allCollections, pageProduct] = await Promise.all([
    locationSlug
      ? listLocationProducts(db, { organizationId, locationId: locations[0]!.id, kind, productIds, publishedOnly: !previewAuthorized, env, paymentSetup })
      : listOrganizationProducts(db, { organizationId, kind, productIds, publishedOnly: !previewAuthorized, env, paymentSetup }),
    listCollections(db, { organizationId }),
    // A published page shows its own offering whether or not it can be booked yet; booking appears only where it is offered.
    target && 'id' in target ? listOrganizationProducts(db, { organizationId, kind, productIds: [target.id], publishedOnly: !previewAuthorized, ready: false }) : [],
  ])
  // Hydrated products already include their location publication flags. Reuse
  // that one catalog rather than hydrating and checking it again per branch.
  const perLocation = locationSlug || previewAuthorized ? [catalogProducts] : locations.map(location =>
    catalogProducts.filter(product => product.locations.some(entry => entry.location_id === location.id && entry.published)))
  // Offered with no place: held online, booked elsewhere, or a membership joined from anywhere.
  const onlineProducts = locationSlug ? [] : catalogProducts.filter(product => Boolean(product.booking?.held_online || product.order_url) || (isMembershipProduct(product) && !product.locations.length))
  const seen = new Set<string>()
  const ready = new Set(catalogProducts.map(product => product.id))
  // Collections and detail routes use the same explicit product kind.
  const products = (await hydrateProductMedia(db, organizationId, [...perLocation.flat(), ...onlineProducts, ...pageProduct].filter((product) => {
    if (seen.has(product.id)) return false
    seen.add(product.id)
    return productSurfaceOf(resolved.organization.vertical, product) === routeKind
  // A page's own offering that is not ready to book is shown without its booking; the page's own buttons stand in.
  }))).map(publicProduct).map(product => ready.has(product.id) ? product : { ...product, booking: null })
  const collections = [
    ...allCollections.filter(collection => collection.location_id === null),
    ...locations.flatMap(location => allCollections.filter(collection => collection.location_id === location.id)),
  ]
  return { ...resolved, locations, products, collections }
}

export async function loadPublicProductDetail(
  env: CloudflareEnv,
  db: DbClient,
  organizationId: string,
  routeKind: ProductSurface,
  previewAuthorized: boolean,
  locationSlug: string,
  productSlug: string,
  locale?: string,
): Promise<(PublicProductDetail & { location: PublicProductLocation }) | null> {
  const source = await getSourceLocale(db, organizationId)
  const language = locale ?? source
  const localizations = language === source ? undefined : await loadExactPublicLocalizations(env, db, organizationId, language)
  const localizedLocationId = localizations && resolveLocalizedRouteResourceId(localizations, 'business_location', `/${language}/locations/${locationSlug}`)
  if (localizations && !localizedLocationId) return null
  const sourceLocation = localizedLocationId
    ? await queryFirst<{ slug: string }>(db, "SELECT slug FROM business_locations WHERE organization_id = ? AND id = ? AND status = 'active'", [organizationId, localizedLocationId])
    : { slug: locationSlug }
  if (!sourceLocation) return null
  const collection = await loadPublicProductCollection(db, organizationId, routeKind, previewAuthorized, sourceLocation.slug, env, localizations, { slug: productSlug })
  const location = collection?.locations[0]
  const found = collection?.products.find(product => product.slug === productSlug)
  if (!collection || !location || !found || !found.locations.some(entry => entry.location_id === location.id && (previewAuthorized || entry.published))) return null
  const detail = await projectPublicOffering(env, db, collection, found, sourceLocation.slug, previewAuthorized, localizations, location.id)
  return detail ? { ...detail, location } : null
}

/** One site-wide page, an experience's or a home's; a guest chooses among its actual booking scopes. */
export async function loadPublicSiteProductDetail(
  env: CloudflareEnv,
  db: DbClient,
  organizationId: string,
  routeKind: SiteProductSurface,
  previewAuthorized: boolean,
  productSlug: string,
  locale?: string,
  requestedScope?: string | null,
): Promise<PublicProductDetail | null> {
  const sourceLocale = await getSourceLocale(db, organizationId)
  locale ??= sourceLocale
  const localizations = locale === sourceLocale ? undefined : await loadExactPublicLocalizations(env, db, organizationId, locale)
  const collection = await loadPublicProductCollection(db, organizationId, routeKind, previewAuthorized, undefined, env, localizations, { slug: productSlug })
  if (!collection) return null
  // /products/<slug> is a physical item's own page; a practice area keeps its branch's page.
  const found = collection.products.find(product => product.slug === productSlug && productSurfaceOf(null, product) === routeKind && (routeKind !== 'products' || product.kind === 'item'))
  if (!found) return null
  return projectPublicOffering(env, db, collection, found, '', previewAuthorized, localizations, requestedScope)
}

/** An authored page binds its offer by product ID, independent of the theme. */
export async function loadPublicPageProductDetail(
  env: CloudflareEnv,
  db: DbClient,
  organizationId: string,
  previewAuthorized: boolean,
  pagePath: string,
  locale?: string,
  requestedScope?: string | null,
): Promise<PublicProductDetail | null> {
  const [sourceLocale, page] = await Promise.all([
    getSourceLocale(db, organizationId),
    previewAuthorized
      ? getPublicTenantPageForPath(env, db, organizationId, pagePath, { locale, preview: true })
      : resolvePublishedTenantPageIdentity(db, organizationId, pagePath, locale),
  ])
  locale ??= sourceLocale
  if (!page?.product_id) return null
  // Only the kind selects the public surface; the canonical catalog below
  // hydrates and checks the offering once, including its publication/readiness.
  const product = await queryFirst<{ kind: string }>(db, 'SELECT kind FROM products WHERE organization_id = ? AND id = ?', [organizationId, page.product_id])
  if (!product) throw new HTTPError({ statusCode: 404, statusMessage: 'Product not found' })
  const localizations = locale === sourceLocale ? undefined : await loadExactPublicLocalizations(env, db, organizationId, locale)
  const surface = productSurfaceOf(null, { kind: assertProductKind(product.kind) })
  if (!surface) return null
  const collection = await loadPublicProductCollection(db, organizationId, surface, previewAuthorized, undefined, env, localizations, { id: page.product_id })
  const found = collection?.products.find(product => product.id === page.product_id)
  if (!collection || !found) return null
  return projectPublicOffering(env, db, collection, found, '', previewAuthorized, localizations, requestedScope, found.page?.path ?? pagePath)
}

async function projectPublicOffering(
  env: CloudflareEnv,
  db: DbClient,
  collection: PublicProductCollection,
  found: PublicProduct,
  locationSlug: string,
  previewAuthorized: boolean,
  localizations?: readonly ExactPublicLocalization[],
  requestedScope?: string | null,
  // An item's (like an experience's or a home's) page is the site's own, whatever surface listed it.
  sourcePath = (hasSiteProductPage(found.kind) ? presentationForProduct(found) : collection.presentation).productPath(locationSlug, found.slug),
): Promise<PublicProductDetail | null> {
  const organizationId = collection.organization.id
  const offeredAt = new Set(found.locations.filter(entry => previewAuthorized || (entry.published && (entry.active || Boolean(locationSlug)))).map(entry => entry.location_id))
  const locations = collection.locations.filter(location => offeredAt.has(location.id))
  const online_available = Boolean(found.booking?.held_online)
  let location: PublicProductLocation | null = null
  if (requestedScope && requestedScope !== 'online') {
    location = locations.find(entry => entry.id === requestedScope) ?? null
    if (!location) return null
  } else if (requestedScope === 'online' && !online_available) return null
  else if (!requestedScope && locations.length === 1 && !online_available) location = locations[0]!
  // An item is bought from the page whichever branch sends it (checkout picks the branch), so it never asks for one first.
  const scope_required = found.kind !== 'item' && !requestedScope && locations.length + Number(online_available) > 1
  let product = found
  let organization = collection.organization
  let products = collection.products
  let collections = collection.collections
  if (localizations) {
    const localized = localizations.find(item => item.resourceType === 'product' && item.resourceId === found.id)
    if (!localized) return null
    product = projectExactLocalizedResource('product', found, localized)
    product = { ...product, image: product.image ? projectLocalizedMediaAlt([product.image], localizations)[0] ?? null : null, gallery: projectLocalizedMediaAlt(product.gallery, localizations) }
    products = projectExactLocalizedCollection('product', collection.products, localizations)
    collections = projectExactLocalizedCollection('collection', collection.collections, localizations)
    const translatedOrganization = localizations.find(item => item.resourceType === 'organization' && item.resourceId === organizationId)
    if (translatedOrganization) organization = projectExactLocalizedResource('organization', organization, translatedOrganization)
  }
  const locale_representations = await listPublicLocaleRepresentations(env, db, {
    organizationId, sourcePath, resource: { type: 'product', id: found.id },
  })
  return { ...collection, organization, products, collections, locations, location, product, booking: found.booking, scope_required, online_available, locale_representations }
}

/** One public response for server rendering and API navigation. */
export async function publicProductDetailPayload(db: DbClient, env: CloudflareEnv, detail: PublicProductDetail, previewAuthorized = false): Promise<PublicProductDetailPayload> {
  const memberships = new Set(detail.product.collections.map(entry => entry.collection_id))
  const collection = detail.collections.find(collection => memberships.has(collection.id))
  const [{ reviews, aggregate }, sessions, staySetup, stayPolicy] = await Promise.all([
    loadPublicProductReviews(db, detail),
    loadPublicProductSessions(db, detail, env, previewAuthorized),
    detail.product.kind === 'stay' ? readStripeCheckoutSetup(db, detail.organization.id, env) : null,
    detail.product.kind === 'stay' ? readLodgingBookingPolicy(db, detail.organization.id) : null,
  ])
  return {
    product: detail.product, location: detail.location, locations: detail.locations,
    scope_required: detail.scope_required, online_available: detail.online_available,
    currency: detail.currency, vertical: detail.organization.vertical, organization_name: detail.organization.name,
    reviews, reviews_aggregate: aggregate,
    booking: detail.booking, sessions,
    collection_name: collection?.name ?? '',
    collection_siblings: collection ? selectProductCollectionSiblings(detail.products, detail.product, collection.id, { currency: detail.currency, location_id: detail.location?.id ?? null, at: new Date().toISOString() }) : [],
    locale_representations: detail.locale_representations,
    stay_checkout_available: staySetup !== null && staySetup.missing.length === 0,
    stay_confirmation_mode: stayPolicy?.confirmation_mode ?? null,
  }
}

export async function loadPublicProductApiCollection(
  env: CloudflareEnv,
  db: DbClient,
  organizationId: string,
  previewAuthorized: boolean,
  locationSlug?: string | null,
  locale?: string,
): Promise<PublicProductCollection | null> {
  const organization = await queryFirst<{ vertical: string }>(db, `SELECT vertical FROM organization WHERE id = ? AND ${publicTenantVisibilitySql('organization', previewAuthorized)} LIMIT 1`, [organizationId])
  const presentation = organization ? resolveProductPresentation(organization.vertical) : null
  if (!presentation) return null
  const localizations = !locale || locale === await getSourceLocale(db, organizationId) ? undefined : await loadExactPublicLocalizations(env, db, organizationId, locale)
  const collection = await loadPublicProductCollection(db, organizationId, presentation.locationCollectionSegment, previewAuthorized, locationSlug, env, localizations)
  if (!collection) return null
  if (!localizations) return collection
  return {
    ...collection,
    products: projectExactLocalizedCollection('product', collection.products, localizations),
    collections: projectExactLocalizedCollection('collection', collection.collections, localizations),
  }
}

export async function loadPublicProductApiDetail(
  env: CloudflareEnv,
  db: DbClient,
  organizationId: string,
  previewAuthorized: boolean,
  locationSlug: string,
  productSlug: string,
  locale?: string,
): Promise<(PublicProductDetail & { location: PublicProductLocation }) | null> {
  locale ??= await getSourceLocale(db, organizationId)
  const organization = await queryFirst<{ id: string; vertical: string }>(db, `SELECT id, vertical FROM organization WHERE id = ? AND ${publicTenantVisibilitySql('organization', previewAuthorized)} LIMIT 1`, [organizationId])
  const presentation = organization ? resolveProductPresentation(organization.vertical) : null
  if (!organization || !presentation) return null
  // The surface is the Product's own — an Experience answers here too, so its
  // reviews are read and written through the same location-scoped API as every
  // other Product's.
  const product = await queryFirst<{ kind: string }>(db, 'SELECT kind FROM products WHERE organization_id = ? AND slug = ?', [organizationId, productSlug])
  if (!product) return null
  const surface = productSurfaceOf(organization.vertical, { kind: assertProductKind(product.kind) })
  if (!surface) return null
  return loadPublicProductDetail(env, db, organizationId, surface, previewAuthorized, locationSlug, productSlug, locale)
}

/** Put the first page of the same availability feed in the server-rendered product. */
export async function loadPublicProductSessions(
  db: DbClient,
  detail: PublicProductDetail,
  env: CloudflareEnv,
  previewAuthorized = false,
): Promise<PublicProductSession[]> {
  if (!detail.product.active || !detail.booking || detail.scope_required) return []
  const locationId = detail.location?.id
  const publication = detail.product.publications.some(row => row.organization_id === detail.organization.id && row.published)
  const placement = detail.product.locations.find(row => row.location_id === locationId && row.active)
  if (previewAuthorized && detail.product.kind === 'experience' && locationId && placement && (!publication || !placement.published)) {
    return (await readPublicBookingSessions(db, detail.organization.id, detail.product, env, { location_id: locationId }, true)).sessions
  }
  if (!publication || locationId && !placement?.published) return []
  if (!locationId && !detail.booking.held_online) return []
  return (await readPublicBookingSessions(db, detail.organization.id, detail.product, env, { location_id: locationId ?? 'online' })).sessions.filter(session => !session.is_full)
}

/**
 * Approved reviews of this product at the location the page is for: the ones
 * written about the product (a booking review names its product), and the
 * place's Google reviews for visits. Physical goods only show reviews that
 * name the product; a studio visit is not a review of a bowl bought there.
 * A review of a different product at the same location is not shown. Google
 * reviews carry no title, so a title is optional. Newest written first.
 */
export async function loadPublicProductReviews(
  db: DbClient,
  detail: PublicProductDetail,
): Promise<{ reviews: PublicProductReview[]; aggregate: PublicReviewAggregate | null }> {
  const scope = `organization_id = ? AND location_id IS ?
       AND (product_id = ? OR (? != 'item' AND product_id IS NULL AND source = 'google_places'))
       AND author_name IS NOT NULL AND trim(author_name) <> ''
       AND content IS NOT NULL AND trim(content) <> ''`
  const params = [detail.organization.id, detail.location?.id ?? null, detail.product.id, detail.product.kind]
  const [rows, ratings] = await executeBatch(db, [{ query: `
    SELECT id, author_name, rating, title, content, source, original_reference, google_review_metadata,
           original_review_date, created_at
     FROM reviews
     WHERE status = 'approved' AND ${scope}
     ORDER BY COALESCE(original_review_date, created_at) DESC, id DESC
     LIMIT 50
  `, params }, publicReviewAggregateQuery(scope, params)], { operation: 'Read public product reviews' })
  const protectedLocation = detail.organization.vertical === 'lodging' || (detail.location !== null && detail.location.stay_map_sharing !== null)
  return {
    reviews: (rows!.results as Array<Omit<PublicProductReview, 'google_review_metadata'> & { google_review_metadata: string | null }>)
      .map(row => projectPublicLocationReview(row, protectedLocation)),
    aggregate: readPublicReviewAggregate(ratings!.results as Record<string, unknown>[]),
  }
}

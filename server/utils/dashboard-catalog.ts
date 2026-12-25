import { listingBadge } from './stay-publication-screen'
import { firstMenuSectionSetupPath } from '~/server/utils/dashboard-links'
import { matchesSearch } from '~/shared/search'
import { uploadLimit, MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { integrationsListPane } from '~/server/utils/dashboard-connections'
import { hostawayScreenPane } from '~/server/utils/hostaway-screen'
import { webhooksScreenPane } from '~/server/utils/reservation-webhook-settings'
import { BILLING_LEAVES, billingScreenPane } from '~/server/utils/billing-screen'
import { EARNINGS_LEAVES, earningsScreenPane } from '~/server/utils/earnings-screen'
import { organizationTeamPane, TEAM_LEAVES } from '~/server/utils/organization-team-screen'
import { shippingScreenPane, SHIPPING_LEAVES } from '~/server/utils/shipping-screen'
import { locationsScreenPane } from '~/server/utils/locations-screen'
import { contentScreenPane } from '~/server/utils/content-screens'
import { PAYMENTS_LEAVES, paymentsScreenPane, type PaymentsLeaf } from '~/server/utils/payments-screen'
import { airbnbScreenPane, googleMapsScreenPane, integrationProvider, integrationScreenPane, managedAdsStep, vrboScreenPane } from '~/server/utils/integration-screen'
import { teamConversationPane } from '~/server/utils/team-conversation-screen'
import { readPlatformReportsScreen } from '~/server/utils/platform-reports-screen'
import { readPlatformAccountsScreen } from '~/server/utils/platform-accounts-screen'
import { websiteScreenPane } from '~/server/utils/website-screen'
import { bookingLeafPane, bookingNewPane, stayNewPane } from '~/server/utils/booking-leaf-screen'
import { tasksScreenPane } from '~/server/utils/tasks-screen'
import { purchaseScreenPane } from '~/server/utils/purchase-screen'
import { bookingAgreementPane } from '~/server/utils/booking-agreement-screen'
import type { AgreementScreen } from '~/shared/booking-agreement-screen'
import { bookingDetailPane } from '~/server/utils/booking-detail-screen'
import { productScreenPane, readProductScreen } from '~/server/utils/product-screen-pane'
import { productCreatePane } from '~/server/utils/product-create-screen'
import { readStayHomeSetupScreen } from '~/server/utils/stay-setup-screen'
import { readOfferingSetupScreen } from '~/server/utils/offering-setup-screen'
import { removeUnfinishedListing } from '~/server/utils/stay-home-setup-draft'
import { prepareDashboardCatalogHomes } from '~/server/utils/dashboard-stay-homes'
import { listingGrantSql } from '~/server/domain/listing-access'
import { prepareStayHomeDraftTargets, stayHomeNeeds } from '~/server/domain/stays'
import { presentProductSql, withCte, type BatchQuery } from '~/server/db'
import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { dashboardOrgQueryParam, readDashboardMemberResources, prepareDashboardLocations, readMemberPane, type DashboardOrganizationRow, type MemberPane } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, assignedOfferingCondition, type OfferingReadScope, roleAllows, assertRoleAllows, isOrganizationWideRole } from '~/server/utils/member-access'
import { prepareCatalogMenu, prepareCatalogOfferings, PUBLIC_PRODUCT_SQL } from '~/server/utils/product-management'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { groupProductsByCollection } from '~/utils/product-presentation'
import { formatProductPriceRange, summarizeProductPrices } from '~/utils/product-money'
import { isCurrencyCode } from '~/shared/currencies'
import { PRODUCT_KINDS } from '~/shared/product-kinds'
import { VERTICAL_PRODUCT_KINDS } from '~/config/cms-registry'
import { getVerticalCopy, normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import { PRICING_NOTE_HANDLE, productKindLabels } from '~/shared/product-details'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { CATALOG_NON_PRODUCT_SEGMENTS, catalogFilterLink, catalogMenuLink, listingScreenEndpoint, type CatalogListEdit, type CatalogRow, type DeleteCatalogSection, type CatalogScreen, type CatalogScreenDocument, type CheckedKind, type TeamLeaf, type BillingLeaf, type EarningsLeaf, type ShippingLeaf, isCheckedKind } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { Product } from '~/server/types/products'
import { oncePerRequest } from '~/server/utils/request-scope'
import { cloudflareEnv } from '~/server/utils/api-response'

const kinds = [
  { value: 'menu', label: 'menu', empty: 'no_menu_yet' }, { value: 'experience', label: 'experiences', empty: 'no_experiences_yet' },
  { value: 'service', label: 'practice_areas_and_consultations', empty: 'no_practice_areas_or_consultations_yet' }, { value: 'stay', label: 'places_to_stay', empty: 'no_places_to_stay_yet' },
  { value: 'table', label: 'insights_tables', empty: 'no_tables_yet' }, { value: 'item', label: 'products', empty: 'no_products_yet' },
]

type CatalogData = ReturnType<ReturnType<typeof prepareDashboardCatalog>['read']>
// At 1440 px the grid draws four cards across and opens on two rows.
const CATALOG_CARD_PAGE_SIZE = 8
type CatalogPage = { size: number; search: string; after?: [string, string]; menuAfter?: string }

function catalogPage(query: Record<string, unknown>, isMenu: boolean): CatalogPage | undefined {
  if (query.document !== 'true' || query.pagination !== 'grid' || isMenu) return undefined
  const invalid = () => new HTTPError({ statusCode: 422, message: 'Choose a valid catalog page' })
  if (query.q !== undefined && (typeof query.q !== 'string' || query.q.length > 200)) throw invalid()
  const search = typeof query.q === 'string' ? query.q.trim() : ''
  if (query.cursor === undefined) return { size: CATALOG_CARD_PAGE_SIZE, search }
  if (typeof query.cursor !== 'string' || query.cursor.length > 2000) throw invalid()
  let cursor: unknown
  try { cursor = JSON.parse(query.cursor) } catch { throw invalid() }
  if (!Array.isArray(cursor) || cursor.length !== 3 || !cursor.every(key => typeof key === 'string' && key.length > 0)) throw invalid()
  if (cursor[0] === 'menu') return { size: CATALOG_CARD_PAGE_SIZE, menuAfter: cursor[2], search }
  if (cursor[0] !== 'product') throw invalid()
  return { size: CATALOG_CARD_PAGE_SIZE, after: [cursor[1], cursor[2]], search }
}

export function prepareCatalogDocumentContext(event: H3Event, slug: string, data: CatalogData) {
  event.context.dashboardCatalogData = { slug, data }
}

/** The request as the document it reads names it: its query is the document's, not the page's. */
function documentEvent(event: H3Event, query: Record<string, unknown>): H3Event {
  const url = new URL(event.url)
  url.search = new URLSearchParams(Object.entries(query).flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map(item => [name, String(item)] as [string, string]))).toString()
  return Object.create(event, { url: { value: url } })
}

/** The readers of a document take its values from the request's query, so a document read for a page is read as the request that document names. */
export function readDashboardCatalogDocument(event: H3Event, slug: string, query: Record<string, unknown> = getQuery(event)) {
  const context = event.context.dashboardCatalogData as { slug: string; data: CatalogData } | undefined
  const read = documentEvent(event, query)
  return oncePerRequest(event, `dashboard-catalog-document:${slug}:${JSON.stringify(query)}`, () =>
    loadDashboardCatalog(read, slug, context?.slug === slug ? context.data : undefined, query))
}

/** Resolve signed native deep links through the same projectors used for explicit editor links, finished as every catalog document is. */
export async function readDashboardCatalogPath(event: H3Event, path: string, query: Record<string, unknown>) {
  if (!path.startsWith('/dashboard/')) throw new HTTPError({ statusCode: 404, statusMessage: 'Catalog document path not found' })
  const url = new URL(path, event.url.origin)
  const target = /^\/dashboard\/([a-zA-Z0-9_-]+)\/products\/([a-zA-Z0-9_-]+)(?:\/([a-zA-Z0-9_/-]+))?$/.exec(url.pathname)
  if (url.origin !== event.url.origin || url.hash || !target) throw new HTTPError({ statusCode: 404, statusMessage: 'Catalog document path not found' })
  const [, slug, record, field] = target
  if (query.org !== undefined && query.org !== slug) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'The catalog path and workspace must match' })
  }
  for (const key of ['kind', 'location_id'] as const) {
    const forwarded = query[key]
    if (forwarded === undefined) continue
    if (typeof forwarded !== 'string' || url.searchParams.has(key) && url.searchParams.get(key) !== forwarded) {
      throw new HTTPError({ statusCode: 400, statusMessage: 'The catalog path and requested scope must match' })
    }
    if (!url.searchParams.has(key)) url.searchParams.set(key, forwarded)
  }
  const location = url.searchParams.getAll('location_id')
  if (location.length > 1 || location[0] !== undefined && !/^[a-zA-Z0-9_-]+$/.test(location[0])) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a valid location' })
  }
  if (record === 'menu') {
    const [sectionId, sectionField, extra] = field?.split('/') ?? []
    if (sectionId === '' || sectionField === '' || extra !== undefined || sectionField && !['name', 'description', 'photo'].includes(sectionField)) {
      throw new HTTPError({ statusCode: 404, statusMessage: 'Catalog document path not found' })
    }
    const noun = url.searchParams.get('kind') === 'dish' ? 'section' : 'collection'
    const link = catalogMenuLink(slug!, location[0], sectionId, sectionField, noun)
    const documentQuery = Object.fromEntries(new URL(link.document.endpoint, event.url.origin).searchParams)
    return (await loadDashboardCatalog(event, slug, undefined, documentQuery)).document
  }
  if (CATALOG_NON_PRODUCT_SEGMENTS.some(reserved => reserved === record)) {
    throw new HTTPError({ statusCode: 404, statusMessage: 'Catalog document path not found' })
  }
  return finishCatalogDocument(event, await readProductScreen(event, { slug: slug! }, record!, field ?? (url.searchParams.get('guide') === 'arrival' ? 'arrival' : 'index'), location[0] ?? null))
}

export async function loadDashboardCatalog(event: H3Event, organizationSlug?: string, preloaded?: CatalogData, query: Record<string, unknown> = getQuery(event)) {
  const result = await readDashboardCatalog(event, organizationSlug, preloaded, query)
  const document = 'document' in result ? result.document : undefined
  if (document) finishCatalogDocument(event, document)
  return result
}

/** A catalog document read as a pane, when its screen is one: the dashboard page's batch carries its statements. */
export function catalogDocumentPane(event: H3Event, slug: string, query: Record<string, unknown>, readMode: 'page' | 'standalone' = 'page', timedBookingDetail = false): MemberPane<CatalogScreenDocument> | undefined {
  // A pane's screen reads its values as the document names them, on first paint as when the browser reads it.
  event = documentEvent(event, query)
  const pane = query.view === 'website' && typeof query.screen === 'string' ? websiteScreenPane(event, slug, query.screen)
    : query.view === 'content' && typeof query.leaf === 'string' ? contentScreenPane(event, slug, query.leaf, query)
    : query.view === 'booking' && typeof query.booking === 'string' && typeof query.leaf === 'string' ? query.leaf === 'detail' || query.leaf === 'manage' ? bookingDetailPane(event, slug, query.booking, timedBookingDetail, query.leaf === 'detail' ? 'record' : 'manage') : bookingLeafPane(event, slug, query.booking, query.leaf, readMode)
    : query.view === 'purchase' && typeof query.booking === 'string' && typeof query.leaf === 'string'
      ? purchaseScreenPane(event, slug, query.booking, query.leaf, new URLSearchParams(Object.entries(query).flatMap(([key, value]) => typeof value === 'string' ? [[key, value]] : [])))
    : query.view === 'stay_new' ? stayNewPane(event, slug, query)
    : query.view === 'product_create' ? productCreatePane(event, slug, query)
    : query.view === 'team-conversation' ? teamConversationPane(event, slug, { ...typeof query.booking_id === 'string' ? { booking_id: query.booking_id } : {}, ...typeof query.location_id === 'string' ? { location_id: query.location_id } : {} })
    : query.view === 'booking_new' ? bookingNewPane(event, slug, query)
    : query.view === 'team' && TEAM_LEAVES.some(leaf => leaf === query.leaf) ? organizationTeamPane(event, slug, query.leaf as TeamLeaf, query)
    : query.view === 'locations' && typeof query.leaf === 'string' ? locationsScreenPane(event, slug, query.leaf, query)
    : query.view === 'payments' && PAYMENTS_LEAVES.some(leaf => leaf === query.leaf) ? paymentsScreenPane(event, slug, query.leaf as PaymentsLeaf, query)
    : query.view === 'earnings' && EARNINGS_LEAVES.some(leaf => leaf === query.leaf) ? earningsScreenPane(event, slug, query.leaf as EarningsLeaf)
    : query.view === 'shipping' && SHIPPING_LEAVES.some(leaf => leaf === query.leaf) ? shippingScreenPane(event, slug, query.leaf as ShippingLeaf)
    : query.view === 'tasks' ? tasksScreenPane(event, slug, query)
    : query.view === 'team-conversation' ? teamConversationPane(event, slug, { ...typeof query.booking_id === 'string' ? { booking_id: query.booking_id } : {}, ...typeof query.location_id === 'string' ? { location_id: query.location_id } : {} })
    : query.view === 'integration' && query.provider === 'airbnb' ? airbnbScreenPane(event, slug)
    : query.view === 'integration' && query.provider === 'vrbo' ? vrboScreenPane(event, slug)
    : query.view === 'integration' && query.provider === 'google-maps' ? googleMapsScreenPane(event, slug, typeof query.location === 'string' ? query.location : null, query.search === 'true')
    : query.view === 'integration' && typeof query.provider === 'string' && integrationProvider(query.provider)
      ? integrationScreenPane(event, slug, query.provider, typeof query.account_id === 'string' ? query.account_id : null, managedAdsStep(slug, query))
    : query.view === 'hostaway-migration' ? hostawayScreenPane(event, slug)
    : query.view === 'webhooks' ? webhooksScreenPane(event, slug)
    : query.view === 'integrations' ? integrationsListPane(event, slug, typeof query.category === 'string' ? query.category : 'all')
    : query.view === 'billing' && BILLING_LEAVES.some(leaf => leaf === query.leaf) ? billingScreenPane(event, slug, query.leaf as BillingLeaf)
    : query.view === 'listing' && typeof query.product_id === 'string' && typeof query.screen === 'string' ? productScreenPane(event, slug, query.product_id, query.screen, listingLocation(query)) : undefined
  if (!pane) return undefined
  const done = finished(event, pane)
  // Connections opens its first row, Google Calendar sync: first in the registry, behind no feature, so every business's list starts with it.
  return query.view === 'integrations' ? { ...done, opens: `/dashboard/${encodeURIComponent(slug)}/integrations/google-calendar` } : done
}

/** The place an offering's editor is scoped to, named by its listing address; none is the whole business. */
function listingLocation(query: Record<string, unknown>): string | null {
  if (query.location_id === undefined) return null
  if (typeof query.location_id !== 'string' || !query.location_id.trim()) throw new HTTPError({ statusCode: 400, message: 'Choose a valid location', data: { code: 'INVALID_PRODUCT_SCOPE', field: 'location_id' } })
  return query.location_id
}

const finished = (event: H3Event, pane: MemberPane<CatalogScreenDocument>): MemberPane<CatalogScreenDocument> => {
  const { opens } = pane
  return { ...pane, read: async (resources, at) => finishCatalogDocument(event, await pane.read(resources, at)),
    // The row a screen's rows choose is a catalog document too.
    ...typeof opens === 'function' ? { opens: () => finished(event, opens() as MemberPane<CatalogScreenDocument>) } : {} }
}

/**
 * The words every catalog document's media library and fields use, in the reader's language: what a field says under it when its value cannot be
 * saved. A screen that uses a kind for another unit (a weight or a rate kept as a fixed decimal) names its own words, which are kept.
 */
export function finishCatalogDocument<T extends CatalogScreenDocument | AgreementScreen>(event: H3Event, document: T): T {
  if (!('fields' in document)) return document
  const locale = applicationLocale(event)
  document.media_library = { label: platformText(locale, 'cms.browse_your_media_library'), empty: platformText(locale, 'cms.no_photos_yet_upload_your_first_photo'), failed: platformText(locale, 'cms.failed_to_load_media_library'), close: platformText(locale, 'cms.close') }
  document.required_label = platformText(locale, 'cms.this_field_is_required')
  const invalid = {
    money: platformText(locale, 'cms.enter_a_valid_amount'), url: platformText(locale, 'cms.enter_a_valid_link'), email: platformText(locale, 'cms.please_enter_a_valid_email_address'), number: platformText(locale, 'cms.enter_a_valid_number'),
    date: platformText(locale, 'cms.choose_a_valid_calendar_date'), time: platformText(locale, 'cms.enter_a_valid_time'), datetime: platformText(locale, 'cms.enter_a_valid_time'), records: platformText(locale, 'cms.complete_every_row'),
    navigation: platformText(locale, 'cms.give_every_menu_item_a_link'), palette: platformText(locale, 'cms.enter_every_colour_as_hex'),
  } satisfies Record<CheckedKind, string>
  for (const field of document.fields) {
    if (field.figure?.money) field.invalid_label ??= invalid.money
    else if (isCheckedKind(field.kind)) field.invalid_label ??= invalid[field.kind]
    if (field.text_editor && field.max_length) {
      field.invalid_label ??= platformText(locale, 'cms.text_is_too_long')
      field.text_editor.counter = platformText(locale, 'cms.value_1_value_2_available', { value_1: '{remaining}', value_2: '{limit}' })
      field.text_editor.over_limit = platformText(locale, 'cms.value_1_over_the_limit_of_value_2', { value_1: '{over}', value_2: '{limit}' })
    }
    if (field.max_length || field.max_items || field.accepted_value !== undefined) field.invalid_label ??= platformText(locale, 'cms.check_this_field_value')
    if (field.suffix) field.accessible_label ??= platformText(locale, 'cms.label_with_unit_value_1_value_2', { value_1: field.label, value_2: field.suffix })
  }
  // A field that could stop Save without saying why is a screen built wrong: the request fails naming it, rather than sending a Save left off in silence.
  const unexplained = document.fields.find(field => !field.disabled && (!field.optional && !document.required_label || isCheckedKind(field.kind) && !field.invalid_label))
  if (unexplained) throw new HTTPError({ statusCode: 500, message: `The ${unexplained.kind} field ${unexplained.key} cannot be saved and does not say why` })
  return document
}

async function readDashboardCatalog(event: H3Event, organizationSlug?: string, preloaded?: CatalogData, query: Record<string, unknown> = getQuery(event)) {
  const slug = organizationSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization context is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  // A document that is a pane reads as the page's batch reads it: its statements under the viewer's membership, in one round trip.
  const pane = catalogDocumentPane(event, slug, query, 'standalone')
  if (pane) return { document: await readMemberPane(event, pane) }
  if (query.view === 'website') throw new HTTPError({ statusCode: 400, message: 'Choose a website settings screen' })
  if (query.view === 'booking') throw new HTTPError({ statusCode: 400, message: 'Choose a reservation screen' })
  if (query.view === 'purchase') throw new HTTPError({ statusCode: 400, message: 'Choose a purchase screen' })
  if (query.view === 'agreement') { if (typeof query.booking !== 'string' || typeof query.mode !== 'string') throw new HTTPError({ statusCode: 400, message: 'Choose an agreement screen' }); return { document: await readMemberPane(event, bookingAgreementPane(event, slug, query.booking, query.mode, query.intent)) } }
  if (query.view === 'billing') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'earnings') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'shipping') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'content' || query.view === 'locations') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'payments') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'integration') throw new HTTPError({ statusCode: 404, message: 'Integration not found' })
  if (query.view === 'platform-accounts') {
    const offset = Number(query.offset ?? 0)
    if (!Number.isInteger(offset) || offset < 0) throw new HTTPError({ statusCode: 400, message: 'Choose a valid page of accounts' })
    return { document: await readPlatformAccountsScreen(event, slug, offset, typeof query.user === 'string' ? query.user : null) }
  }
  if (query.view === 'team') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'platform-reports') return { document: await readPlatformReportsScreen(event, slug, typeof query.status === 'string' ? query.status : 'open') }
  if (query.view === 'stay_setup') return { document: await readStayHomeSetupScreen(event) }
  if (query.view === 'offering_setup') return { document: await readOfferingSetupScreen(event, query) }
  if (query.view === 'listing') {
    if (typeof query.screen !== 'string' || typeof query.product_id !== 'string') throw new HTTPError({ statusCode: 400, message: 'Choose a listing screen' })
    throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
  }
  const plan = prepareDashboardCatalog({ organizationId: { sql: BATCH_VIEWER.organization },
    assignedUserId: { user: BATCH_VIEWER.user, unrestricted: roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ products: ['read'] })) } }, query, applicationLocale(event))
  let organization: DashboardOrganizationRow
  let data: ReturnType<typeof plan.read>
  if (preloaded) {
    organization = (await readDashboardMemberResources(event, { slug })).organization
    data = preloaded
  } else {
    const context = await readDashboardMemberResources(event, { slug }, plan.queries)
    organization = context.organization
    data = plan.read(context.rows, organization.id)
  }
  return presentDashboardCatalog(event, slug, query, organization, data)
}

export async function presentDashboardCatalog(event: H3Event, slug: string, query: Record<string, unknown>, organization: DashboardOrganizationRow, data: CatalogData) {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  if (await roleAllows({ ...organization, permissions: { menu: ['read'] } })) {
    if (query.location_id !== undefined && !data.kitchenLocations.some(row => row.location_id === query.location_id)) throw new HTTPError({ statusCode: 404, message: 'Location not found', data: { code: 'LOCATION_NOT_FOUND', field: 'location_id' } })
    const screen: CatalogScreen = { title: t('menu'), fields: [], empty_title: t('no_dishes'),
      rows: data.kitchenDishes.map(dish => ({ id: dish.id, label: dish.name, summary: dish.description || undefined })) }
    const document: CatalogScreenDocument = { ...screen, presentation: dashboardPresentation, empty_illustration: '/images/empty-states/menu.webp', empty_image_size: 112 }
    return { ...screen, screen, document, filters: [], kind: 'menu', can_create: false, has_stays: false, settings: null, layout: 'catalog', listing_context: null }
  }
  const manages = await roleAllows({ ...organization, permissions: { products: ['read'] } })
  if (!manages) await assertRoleAllows({ ...organization, permissions: { products: ['assigned'] } })
  const can_create = await roleAllows({ ...organization, permissions: { products: ['create'] } })
  const kind = query.kind === undefined || query.kind === 'all' ? 'all' : kinds.find(item => item.value === query.kind)?.value
  if (!kind) throw new HTTPError({ statusCode: 400, message: 'Choose a valid catalog kind', data: { code: 'INVALID_CATALOG_FILTER', field: 'kind' } })
  const isMenu = query.view === 'menu' || query.view === 'section'
  const page = catalogPage(query, isMenu)
  const { catalog: { products, collections, scopedProducts, scopedCollections, menu, hasMenu }, locations, offerings } = data
  const env = cloudflareEnv(event)
  const listing = await data.listing?.(env.DB, env, organization.id)
  const statusOf = (product: Product) => {
    const status = listing?.get(product.id)
    if (!status) throw new Error('The offering listing status could not be read')
    return status
  }
  const location = locations.find(item => item.id === query.location_id)
  if (query.location_id !== undefined && !location) throw new HTTPError({ statusCode: 404, message: 'Location not found' })
  const offers = (value: string) => value === 'menu' ? hasMenu : scopedProducts.some(product => product.kind === value)
  const filters = [{ value: 'all', label: t('all') }, ...kinds.filter(item => item.value === kind || offers(item.value)).map(item => ({ value: item.value, label: t(item.label) }))]
  const base = `/dashboard/${encodeURIComponent(organization.slug)}/products`
  const currency = organization.default_currency
  if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
  const item = (product: Product, locationId?: string, internalName?: string | null): CatalogRow => {
    const bindings = product.locations.map(binding => {
      const place = locations.find(row => row.id === binding.location_id)
      if (!place) throw new Error('The offering location could not be loaded')
      return place.title
    })
    const scopes = locationId ? [locationId] : [null, ...locations.map(place => place.id)]
    const price = formatProductPriceRange(summarizeProductPrices(product.variants, scopes.map(location_id => ({ currency, location_id }))))
    const note = product.details[PRICING_NOTE_HANDLE]
    return {
      id: product.id, label: internalName ?? product.stay?.internal_name ?? product.name,
      summary: [price ?? (typeof note === 'string' && note.trim() ? note : t('no_price_set')), product.booking?.held_online ? t('online') : null, ...bindings,
        ...(!bindings.length && !product.booking?.held_online ? [t('no_locations_set')] : [])].filter(Boolean).join(' · '),
      to: `${base}/${product.id}${locationId ? `?location_id=${encodeURIComponent(locationId)}&kind=${product.kind}` : ''}`,
      native: product.kind === 'stay' ? 'stay' : 'offering',
      query: { product_id: product.id, ...(locationId ? { location_id: locationId } : {}) },
      ...(product.kind === 'stay' ? {} : { document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(organization.slug, product.id, 'index', locationId) } }),
    }
  }
  const layout = !isMenu && organization.vertical === 'lodging' && (kind === 'stay' || kind === 'all' && scopedProducts.every(product => product.kind === 'stay')) ? 'listings' : 'catalog'
  // A lodging business's Catalog is Your listings whatever kind it is narrowed to.
  const screen: CatalogScreen = { title: layout === 'listings' || !isMenu && !location && organization.vertical === 'lodging' ? getVerticalCopy('lodging', locale).listingCatalogTitle : location ? t('value_1_catalog', { value_1: location.title }) : t('catalog'), fields: [], rows: [], empty_title: t('no_offerings') }
  const wide = isOrganizationWideRole(organization.role)
  const sectionId = typeof query.section_id === 'string' ? query.section_id : undefined
  const collectionNoun = query.section_kind === 'collection' ? 'collection' : 'section'
  const dishSection = collectionNoun === 'section'
  const newSection = query.view === 'section' && sectionId === 'new'
  const authoredSection = query.view === 'section' && !newSection
    ? collections.find(section => section.id === sectionId && (!location || section.location_id === null || section.location_id === location.id))
    : undefined
  if (query.view === 'section' && !newSection && !authoredSection) throw new HTTPError({ statusCode: 404, message: 'Section not found' })
  const sectionLocation = authoredSection ? authoredSection.location_id : location?.id ?? null
  const editorPath = `/api/editor/organizations/${encodeURIComponent(organization.id)}/collections`
  const queryScope = '?' + new URLSearchParams({ org: slug })
  const sectionLink = (id: string, field?: 'name' | 'description' | 'photo') => catalogMenuLink(slug, sectionLocation, id, field, collectionNoun)
  if (newSection || query.view === 'section' && query.field !== undefined) {
    if (!wide || newSection && !can_create || authoredSection && authoredSection.location_id !== (location?.id ?? null)) {
      throw new HTTPError({ statusCode: 403, message: 'Choose an editable section' })
    }
    const field = query.field
    if (field !== undefined && field !== 'name' && field !== 'description' && field !== 'photo' || newSection && field !== undefined && field !== 'name') {
      throw new HTTPError({ statusCode: 404, message: 'Section field not found' })
    }
    const title = t(field === 'name' ? 'name' : field === 'description' ? 'description' : field === 'photo' ? 'photo' : dishSection ? 'new_section' : 'new_collection')
    const screen: CatalogScreen = { title, rows: [], fields: [] }
    const document: CatalogScreenDocument = { ...screen, presentation: dashboardPresentation }
    if (field === undefined) {
      const name = sectionLink('new', 'name')
      document.rows = [{ id: 'name', label: t('name'), summary: t('not_named_yet'), placeholder: true, ...name }]
      document.create_open = name.to
    } else if (field === 'photo' && authoredSection) {
      document.fields = [{ key: 'asset_id', label: t(dishSection ? 'section_photo' : 'collection_photo'), kind: 'upload', value: authoredSection.image?.asset_id ?? '', display_url: authoredSection.image?.public_url ?? null,
        optional: true, empty_as_null: true, omit_empty: true, submit: { key: 'asset_ids.0', format: 'text' }, upload: { path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/media/upload`, field: 'image', accept: 'image', ...uploadLimit(locale, MAX_IMAGE_BYTES),
          choose_label: t(authoredSection.image ? 'change_photo' : 'choose_photo'), replace_label: t('change_photo'), remove_label: t('remove_photo') } }]
      document.save_label = t('save')
      document.commit = { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/media/placements${queryScope}`, method: 'PUT',
        base: { placement: { owner_type: 'collection', owner_id: authoredSection.id, slot: 'image' }, asset_ids: [] }, return_to: sectionLink(authoredSection.id).to }
    } else if (field === 'name' || field === 'description') {
      document.fields = [{
        key: field, label: title, kind: field === 'name' ? 'text' : 'textarea',
        value: authoredSection?.[field] ?? '', max_length: field === 'name' ? PRODUCT_LIMITS.collectionName : PRODUCT_LIMITS.collectionDescription,
        trim: true, ...(field === 'description' ? { optional: true, empty_as_null: true } : {}), remaining_label: t('available'),
      }]
      document.save_label = t(newSection ? 'create' : 'save')
      document.cancel_label = t('cancel')
      document.close_on_save = !newSection
      const created = sectionLink('new')
      const return_path_template = created.to.replace(/\/menu\/new(?=\?|$)/, '/menu/{record_id}')
      const return_document_template = { ...created.document, endpoint: created.document.endpoint.replace('section_id=new', 'section_id={record_id}') }
      document.commit = {
        kind: 'save_catalog_fields', resource: 'collection', method: newSection ? 'POST' : 'PATCH',
        path: editorPath + (authoredSection ? '/' + encodeURIComponent(authoredSection.id) : '') + queryScope,
        ...(authoredSection ? { record_id: authoredSection.id } : { body: { location_id: sectionLocation }, return_path_template, return_document_template }),
      }
      if (authoredSection && field === 'name') document.localization = {
        ...translationControl(locale, slug),
        organization_id: organization.id, resource_type: 'collection', resource_id: authoredSection.id, resource_label: authoredSection.name,
        fields: [{ key: 'name', label: title, source: authoredSection.name }], settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
      }
    }
    return { screen, document, filters: [], kind, can_create, has_stays: false, settings: null, layout: 'catalog', listing_context: null }
  }
  const offered = VERTICAL_PRODUCT_KINDS[normalizeVertical(organization.vertical) as OrganizationVertical]
  if (!offered) throw new Error(`Unsupported organization vertical: ${organization.vertical}`)
  const newKind = kind === 'menu' ? 'dish' : kind === 'all' && offered.length === 1 ? offered[0]! : kind
  const creationKinds = offered.filter(value => newKind === 'all' ? value !== 'stay' : value === newKind)
  const dishKinds = offered.filter(value => value === 'dish')
  function createOffering(sectionId?: string): CatalogRow {
    const labels = productKindLabels(locale)
    return {
      id: 'create-offering', native: 'create-offering', label: t(sectionId ? 'create_a_dish' : 'add_offering'),
      query: { ...(location ? { location_id: location.id } : {}), ...(sectionId ? { section_id: sectionId } : {}) },
      kind_options: (sectionId ? dishKinds : creationKinds).map(value => ({ value, label: labels[value] })),
    }
  }
  if (query.view === 'menu' || query.view === 'section') {
    const locationId = location?.id
    const sections = menu.filter(section => section.location_id === null || section.location_id === locationId)
    const sectionIds = new Set(sections.map(section => section.id))
    const dishes = products.filter(product => product.kind === 'dish' && (locationId
      ? product.at_location
      : !product.has_location || product.collection_ids.some(id => sectionIds.has(id))))
    screen.title = location ? t('value_1_menu', { value_1: location.title }) : t('menu')
    screen.empty_title = t('no_dishes')
    if (query.view === 'section') {
      const section = authoredSection!
      screen.title = section.name
      const sectionIds = new Set(dishes.filter(dish => dish.collection_ids.includes(section.id)).map(dish => dish.id))
      const sectionProducts = offerings.filter(entry => sectionIds.has(entry.product.id)).map(entry => entry.product)
      screen.rows = (groupProductsByCollection(sectionProducts, [section])[0]?.products ?? []).map(dish => item(dish, locationId))
      if (wide && section.location_id === (locationId ?? null)) {
        const edit = (native: string, label: string, summary?: string): CatalogRow => ({
          id: native, native, label, summary, query: { section_id: section.id },
        })
        screen.rows.unshift(
          edit('section-name', t('name'), section.name),
          { ...edit('section-description', t('description'), section.description?.trim() || t('not_added')), placeholder: !section.description?.trim() },
          { ...edit('section-photo', t('photo'), section.image ? t('section_photo') : t('no_photo_a13be0')), placeholder: !section.image, image: mediaStillUrl(section.image) },
          edit('section-membership', t('choose_dishes')),
          edit('section-move', t('move_a_dish')),
          ...(can_create && dishKinds.length ? [createOffering(section.id)] : []),
          edit('section-items', t('order_items')),
          edit('delete-section', t('delete_section')),
        )
      }
    } else {
      const unsectionedIds = new Set(dishes.filter(dish => !dish.collection_ids.some(id => sectionIds.has(id))).map(dish => dish.id))
      const unsectioned = offerings.filter(entry => unsectionedIds.has(entry.product.id)).map(entry => entry.product)
      screen.rows = [
        ...(wide && can_create ? [{ id: 'add-section', native: 'add-section', label: t('add_section'), query: locationId ? { location_id: locationId } : {} }] : []),
        ...(wide && sections.filter(section => section.location_id === (locationId ?? null)).length > 1
          ? [{ id: 'menu-order', native: 'menu-order', label: t('reorder_sections'), query: locationId ? { location_id: locationId } : {} }] : []),
        ...sections.map(section => ({
          id: section.id, label: section.name, image: mediaStillUrl(section.image), native: 'section',
          query: { section_id: section.id, ...(section.location_id ? { location_id: section.location_id } : {}) },
        })),
        ...unsectioned.map(dish => item(dish, locationId)),
      ]
    }
  } else {
    if (wide && can_create && query.native === '1' && creationKinds.length) screen.rows.push(createOffering())
    if (!page?.after && (kind === 'all' || kind === 'menu') && offers('menu')) {
      const hasSharedMenu = menu.some(section => section.location_id === null)
        || products.some(product => product.kind === 'dish' && !product.has_location)
      const menuLocations = location ? [location] : [...(hasSharedMenu || !locations.length ? [null] : []), ...locations]
      const menus = menuLocations.map((place): CatalogRow => {
        const count = menu.filter(section => section.location_id === null || section.location_id === place?.id).length
        return {
          id: place ? `menu-${place.id}` : 'menu', label: place?.title ?? t(locations.length ? 'shared_menu' : 'menu'),
          eyebrow: place && place.status !== 'active' ? t('menu_value_1', { value_1: place.status }) : t('menu'),
          summary: count === 1 ? t('1_section') : t('value_1_sections', { value_1: count }), image: place?.picture_url ?? null,
          to: `${base}/menu${place ? `?location_id=${encodeURIComponent(place.id)}` : ''}`,
          native: 'menu', query: place ? { location_id: place.id } : {},
        }
      })
      const visibleMenus = page?.search ? menus.filter(menu => matchesSearch(page.search, [menu.label, menu.summary, menu.eyebrow])) : menus
      const menuStart = page?.menuAfter ? visibleMenus.findIndex(menu => menu.id === page.menuAfter) + 1 : 0
      if (page?.menuAfter && menuStart === 0) throw new HTTPError({ statusCode: 422, message: 'Choose a valid catalog page' })
      screen.rows.push(...visibleMenus.slice(menuStart))
    }
    screen.rows.push(...offerings.filter(({ product }) => product.kind !== 'dish' && (kind === 'all' || product.kind === kind)).map(({ product, internalName, image }) => ({
      ...item(product, location?.id, internalName), image: mediaStillUrl(image),
    })))
  }
  if (isMenu) {
    const dishRows = screen.rows.filter(row => row.native === 'offering')
    const images = new Map(offerings.map(entry => [entry.product.id, entry.image]))
    for (const row of dishRows) row.image = mediaStillUrl(images.get(row.id))
  }
  const listing_context = organization.vertical === 'lodging' ? await data.listingContext(organization) : null
  const ships = products.some(product => product.kind === 'item')
  const pickup = products.some(product => product.kind === 'dish')
  const settings = wide && layout !== 'listings' && kind !== 'stay' && (ships || pickup) ? {
    label: t(ships ? 'shipping_and_pickup' : 'local_pickup'),
    to: `/dashboard/${encodeURIComponent(organization.slug)}/shipping${ships ? '' : '/pickup'}`,
  } : null
  const dashboard = `/dashboard/${encodeURIComponent(organization.slug)}`
  const listings = layout === 'listings' ? listing_context : null
  const document: CatalogScreenDocument = {
    title: screen.title, presentation: dashboardPresentation, rows: [], fields: [], toolbar: [],
    ...(!isMenu ? { filters: filters.map(filter => ({ ...filter, ...catalogFilterLink(slug, filter.value, location?.id) })), active_filter: kind, filter_label: t('kind') } : {}),
    image_size: 48, card_image_size: 72,
  }
  const newOffering = createOffering()
  const newQuery = new URLSearchParams()
  if (newKind !== 'all') newQuery.set('kind', newKind)
  const specific = kind === 'experience' || kind === 'item' ? kind : undefined
  const add = { ...newOffering, id: 'add', label: t(specific === 'experience' ? 'add_experience' : specific === 'item' ? 'add_product' : 'add'), icon: 'i-lucide-plus', symbol: 'plus', to: base + '/new' + (newQuery.size ? '?' + newQuery : '') }
  const addHome: CatalogRow = { id: 'add-home', label: t('add_home'), native: 'add-home', icon: 'i-lucide-house-plus', symbol: 'house', to: base + '/new?kind=stay&setup=guided' }
  if (!isMenu) {
    // One Add in the header: a business that adds homes and other offerings chooses between them there.
    const homes = can_create && (kind === 'all' || kind === 'stay') && listing_context?.manage
    const others = can_create && (kind !== 'stay' || !listing_context?.manage) && (kind !== 'all' || offered.length)
    document.header_actions = [
      ...(homes && others ? [{ id: 'add', label: t('add'), icon: 'i-lucide-plus', menu: [
        { id: 'home', label: t('add_home'), icon: 'i-lucide-house-plus', to: addHome.to }, { id: 'offering', label: t('add_offering'), icon: 'i-lucide-plus', to: add.to }] }] : homes ? [{ ...addHome, icon: 'i-lucide-plus' }] : others ? [add] : []),
      ...(settings ? [{ ...settings, id: 'settings', icon: 'i-lucide-settings', symbol: 'gearshape', native: 'shipping-pickup' }] : []),
    ]
  }
  // A draft that cannot be published yet names its first missing step, as Airbnb's listings say Action required.
  const requirement = (home: NonNullable<typeof listing_context>['homes'][number]) => {
    // A home still arriving from Airbnb has its price and host on the way; nothing is asked of the host until the import ends.
    if (home.published || home.listing_status.channels.some(channel => channel.status === 'in_progress')) return null
    const listing = `${base}/${encodeURIComponent(home.product_id)}`
    const [need] = stayHomeNeeds(home, locale)
    return need ? { label: need.label, ...{
      price: { icon: 'i-lucide-tag', to: `${listing}/price/nightly` },
      photos: { icon: 'i-lucide-image', to: `${listing}/photo` },
      host: { icon: 'i-lucide-user-round', to: home.assigned_member_id ? `${dashboard}/team/${encodeURIComponent(home.assigned_member_id)}/profile` : `${listing}/team` },
    }[need.id] } : null
  }
  const required = location || page?.search ? [] : (listing_context?.homes ?? []).flatMap(home => {
    const step = requirement(home)
    return step ? [{ id: `required-${home.product_id}`, label: step.label, summary: `${t('required_to_publish')} · ${home.internal_name}`, icon: step.icon, to: step.to }] : []
  })
  const setup = location || page?.search ? undefined : listing_context?.first_home_setup
  const resume = listings?.resume_home_setup
  const resumeRow = resume && { ...addHome, label: resume.label, summary: resume.detail, to: resume.to,
    menu_label: t('more_options'), menu: [{ id: 'remove-listing', label: t('remove_listing'), icon: 'i-lucide-trash-2', action: removeUnfinishedListing(locale, slug) }] }
  if (listings && setup) {
    document.intro = { title: setup.title, rows: [
      resumeRow || { ...addHome, label: setup.manual.label, summary: setup.manual.detail, to: setup.manual.to },
      { id: 'airbnb', label: setup.airbnb.label, summary: setup.airbnb.detail, icon: 'i-simple-icons-airbnb', symbol: 'house',
        to: setup.airbnb.can_connect ? setup.airbnb.to : dashboard + '/billing', native: setup.airbnb.can_connect ? 'airbnb-connections' : 'plan-billing', query: { mode: 'onboarding' } },
    ] }
  } else if (!location && resumeRow) {
    document.intro = { rows: [...required.slice(0, 1), resumeRow] }
  } else if (required.length) document.intro = { rows: required.slice(0, 1) }
  if (!isMenu) {
    document.card_layout = { image_ratio: 20 / 19, missing_image_label: t('add_a_photo') }
    const images: Record<string, string> = { stay: 'homes', service: 'practice-areas', menu: 'menu', dish: 'menu', table: 'menu', experience: 'calendar', class: 'calendar', membership: 'memberships' }
    // An empty catalog is named for what the business offers, as its filter is, and its one action goes where Add does; a restaurant
    // with no menu is led to create one, since a dish is saved into a menu.
    const named = kind === 'all' ? offered.includes('dish') ? 'menu' : offered[0] : kind
    const menuFirst = offered.includes('dish') && (kind === 'all' || kind === 'menu') && !hasMenu
    document.empty_title = t(listings ? 'no_listings_yet' : kinds.find(entry => entry.value === named)?.empty ?? 'no_offerings_yet')
    if (menuFirst) document.empty_detail = t('add_your_menu_to_start_taking_orders')
    if (can_create && (menuFirst || offered.length)) document.empty_action = menuFirst
      ? { label: t('create_menu'), to: location ? firstMenuSectionSetupPath(slug, location.id) : `${base}/first-menu` } : { label: add.label, to: add.to }
    document.empty_illustration = `/images/empty-states/${images[listings ? 'stay' : kind] ?? 'collections'}.webp`
    document.empty_image_size = 112
    // A home's tile is Airbnb's: its status over the cover and its place under its name.
    const homeCard = (home: NonNullable<typeof listing_context>['homes'][number]): CatalogRow => {
      const label = home.internal_name
      const place = [home.address?.city, home.address?.country].filter(Boolean).join(', ')
      const status = home.listing_status
      // The address keeps the list's own filter, so the list behind an open home, and the one Back returns to, is the list it was opened from.
      const listing = `${base}/${encodeURIComponent(home.product_id)}`, filter = kind === 'stay' ? '?kind=stay' : ''
      return { id: home.product_id, label, summary: place || t('address_not_set'), search_text: [label, home.name, home.address?.address, place].filter(Boolean).join(' '),
        image: home.photos[0]?.url ?? null, image_fit: 'cover', to: listing + filter, native: 'stay', query: { product_id: home.product_id },
        badge: listingBadge(t(status.status), status.tone) }
    }
    const homes = new Map(listing_context?.homes.map(home => [home.product_id, home]))
    document.cards = screen.rows.filter(row => row.to).map(row => {
      const home = row.native === 'stay' ? homes.get(row.id) : undefined
      if (home) return homeCard(home)
      const product = offerings.find(entry => entry.product.id === row.id)?.product
      const status = product && statusOf(product)
      return { ...row, ...(row.native === 'menu' ? catalogMenuLink(slug, row.query?.location_id) : {}), ...(row.image ? { image_fit: 'cover' as const } : {}),
        ...(status ? { badge: listingBadge(t(status.status), status.tone) } : {}) }
    })
    if (listings) {
      const ids = location ? new Set(scopedProducts.map(product => product.id)) : null
      document.cards = listings.homes.filter(home => !ids || ids.has(home.product_id)).map(homeCard)
      const drafts = page ? data.drafts : listings.homes.filter(home => !home.live && (!ids || ids.has(home.product_id)))
        .map(home => {
          if (!('airbnb_listings' in home)) throw new Error('The full listings read is missing its activation targets')
          return { product_id: home.product_id, label: home.internal_name, airbnb_listing_ids: home.airbnb_listings.map(listing => listing.listing_id) }
        })
      if (listings.manage && drafts.length > 1) {
        const label = t('turn_on_value_1_drafts', { value_1: drafts.length })
        document.toolbar!.push({ id: 'activate-drafts', label, action: { kind: 'review_home_activation', label,
          quote_path: `/api/organizations/${encodeURIComponent(organization.id)}/billing/homes?adding=${drafts.length}&view=activation`,
          submit_path: '/api/dashboard/stay-homes/activate?' + new URLSearchParams({ org: slug }), billing_to: dashboard + '/billing', airbnb_to: dashboard + '/integrations/airbnb',
          targets: drafts } })
      }
    }
    const close_label = t('close_search')
    if (layout === 'listings') {
      document.search = { label: t('search_listings'), empty_label: t('no_listings_match_your_search'), close_label }
    }
    if (page) {
      document.search ??= { close_label, ...organization.vertical === 'service'
        ? { label: t('search_practice_areas'), empty_label: t('no_practice_areas_or_consultations_match_your_search') }
        : { label: t(specific === 'experience' ? 'search_experiences' : specific === 'item' ? 'search_products' : 'search_offerings'),
          empty_label: t('no_value_1_match_your_search', { value_1: t(specific === 'experience' ? 'experiences' : specific === 'item' ? 'products' : 'offerings') }) } }
      const more = document.cards.length > page.size
      document.cards = document.cards.slice(0, page.size)
      const last = document.cards.at(-1)
      const next = last && [last.native === 'menu' ? 'menu' : 'product', last.label, last.id]
      const params = new URLSearchParams({ org: slug, document: 'true', pagination: 'grid', kind })
      if (typeof query.location_id === 'string') params.set('location_id', query.location_id)
      const endpoint = '/api/dashboard/catalog?'
      const first = endpoint + params
      if (page.search) params.set('q', page.search)
      if (more && next) params.set('cursor', JSON.stringify(next))
      document.card_page = { first, next: more && next ? endpoint + params : null, counts: data.counts,
        failed_label: t('value_1_could_not_be_loaded', { value_1: screen.title }), retry_label: t('try_again'), loading_label: t('loading') }
    }
    // Search opens its box from the header under every pill, as Airbnb's listings do.
    if (document.search) {
      const { to } = catalogFilterLink(slug, kind, location?.id)
      document.header_actions!.splice(settings ? -1 : 1, 0, { id: 'search', label: document.search.label, icon: 'i-lucide-search', to: `${to}${to!.includes('?') ? '&' : '?'}search=1` })
    }
  } else {
    const collectionMembers = new Map(collections.map(section => [section.id, products.flatMap(product => {
      const membership = product.memberships.find(candidate => candidate.id === section.id)
      return membership ? [{ id: product.id, position: membership.position }] : []
    }).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)).map(entry => entry.id)]))
    const catalogOffered = new Map(offerings.map(entry => [entry.product.id, entry]))
    const sectionList = (id: string) => collectionMembers.get(id)!
    const sectionRows = (rows: CatalogRow[], group: string) => rows.map(row => ({ ...row, group }))
    const groupList = (id: string, label: string, empty_title: string, actions: Partial<NonNullable<NonNullable<CatalogScreenDocument['groups']>[number]['list']>> = {}) => ({
      id, label, list: { empty_title, empty_illustration: '/images/empty-states/menu.webp', edit_label: t('edit'), done_label: t('done'), ...actions },
    })
    const listAction = (id: string, mode: CatalogListEdit['mode'], resource: CatalogListEdit['resource'], label: string,
      path: string, expected_ids: string[], choices: CatalogListEdit['choices'], overrides: Partial<CatalogListEdit> = {}): CatalogRow => ({
      id, label, native: id, action: {
        kind: 'catalog_list_edit', mode, resource, label, title: label, save_label: t(mode === 'move' ? 'move' : mode === 'add' ? 'add' : 'save'),
        cancel_label: t('cancel'), path, expected_ids, choices,
        ...(resource === 'items' && typeof query.section_id === 'string' ? { collection_id: query.section_id } : {}), labels: {
          select: t('select_items_to_move_them'), select_target: t('choose_a_section'), search: t('search_dishes'),
          empty: t('nothing_to_choose'), up: t('move_up'), down: t('move_down'), use_current: t('use_current_items'),
        }, ...overrides,
      },
    })
    const sectionDelete = (section: typeof collections[number], destination?: ReturnType<typeof catalogMenuLink>): DeleteCatalogSection => {
      const count = sectionList(section.id).length
      return { kind: 'delete_catalog_section', label: t(dishSection ? 'delete_section' : 'delete_collection'), title: t('delete_value_1', { value_1: section.name }),
        detail: count === 1 ? t('its_item_stays_in_your_catalog') : count ? t('its_value_1_items_stay_in_your_catalog', { value_1: count }) : t(dishSection ? 'the_section_is_empty' : 'the_collection_is_empty'),
        cancel_label: t(dishSection ? 'keep_section' : 'keep_collection'), path: `${editorPath}/${encodeURIComponent(section.id)}${queryScope}`, collection_id: section.id,
        ...(destination ? { return_to: destination.to, return_document: destination.document } : {}),
      }
    }
    const sectionItem = (id: string): CatalogRow => {
      const entry = catalogOffered.get(id)
      if (!entry) throw new Error('A collection item could not be read')
      const inScope = location && entry.product.locations.some(binding => binding.location_id === location.id) ? location.id : undefined
      const row = item(entry.product, inScope)
      const status = statusOf(entry.product)
      if (entry.product.kind === 'stay') return { ...row, badge: listingBadge(t(status.status), status.tone), image: mediaStillUrl(entry.image), image_fit: 'cover' }
      const unavailable = !entry.product.active && (entry.product.kind !== 'service' || entry.product.booking)
      return { ...row, summary: [unavailable ? t('unavailable') : null, t(status.status), row.summary].filter(Boolean).join(' · '),
        image: mediaStillUrl(entry.image), image_fit: 'cover' }
    }
    if (query.view === 'menu') {
      const scopeRows = location ? [location, ...(menu.some(section => section.location_id === null) ? [null] : [])] : [null, ...locations]
      if (location && location.status !== 'active') document.lead = t('inactive_location')
      document.groups = []
      for (const place of scopeRows) {
        const scope = place?.id ?? null
        const id = scope ?? 'shared'
        const label = place ? (place.status === 'active' ? place.title : t('value_1_inactive', { value_1: place.title })) : t('shared_by_every_location')
        const all = collections.filter(section => section.location_id === scope)
        const sections = menu.filter(section => section.location_id === scope)
        const canEdit = wide && scope === (location?.id ?? null)
        // A section is recognised by its photo, or until it has one by the first of its items that has one, as Airbnb's inventory leads with pictures.
        const thumbnail = (section: typeof sections[number]) => mediaStillUrl(section.image)
          ?? sectionList(section.id).map(item => mediaStillUrl(catalogOffered.get(item)?.image)).find(Boolean) ?? null
        const rows = sections.map(section => ({
          id: section.id, label: section.name, native: 'section', group: id, image: thumbnail(section), image_fit: 'cover' as const,
          summary: [sectionList(section.id).length === 1 ? t('1_item') : t('value_1_items', { value_1: sectionList(section.id).length }), section.description].filter(Boolean).join(' · '),
          query: { section_id: section.id, ...(scope ? { location_id: scope } : {}) },
          ...catalogMenuLink(slug, location?.id ?? scope, section.id), ...(canEdit ? { remove_action: sectionDelete(section) } : {}),
        }))
        const orderId = `menu-order-${id}`
        const addId = `add-section-${id}`
        document.groups.push(groupList(id, label, t('no_sections_yet'), {
          ...(canEdit && can_create ? { add_id: addId } : {}), ...(canEdit && rows.length > 1 ? { order_id: orderId } : {}),
        }))
        document.rows.push(...rows)
        if (canEdit && rows.length > 1) document.rows.push(...sectionRows([listAction(orderId, 'order', 'sections', t('reorder_sections'),
          editorPath + '/order' + queryScope, all.map(section => section.id), rows, { location_id: scope })], id))
        if (canEdit && can_create) document.rows.push({ id: addId, label: t('add_section'), native: 'add-section', group: id,
          ...catalogMenuLink(slug, scope, 'new'), query: scope ? { location_id: scope } : {} })
        if (!canEdit && wide) document.rows.push({ id: `edit-menu-${id}`, label: t('edit_this_menu'), group: id, native: 'menu',
          query: scope ? { location_id: scope } : {}, ...catalogMenuLink(slug, scope) })
      }
      const dishes = screen.rows.filter(row => row.native === 'offering')
      if (dishes.length) {
        document.groups.push({ id: 'unsectioned', label: t('not_in_a_section') })
        document.rows.push(...sectionRows(dishes, 'unsectioned'))
      }
    } else {
      const source = authoredSection!
      const selectedScope = location?.id ?? null
      const canEdit = wide && source.location_id === selectedScope
      const expected = sectionList(source.id)
      const rows = (location && !canEdit ? expected.filter(id => products.some(product => product.id === id && product.at_location)) : expected).map(sectionItem)
      const itemPath = `${editorPath}/${encodeURIComponent(source.id)}/products${queryScope}`
      const pickTarget = (dishSection ? menu : scopedCollections).filter(section => section.id !== source.id).map(section => ({
        id: section.id, label: section.name, summary: section.location_id ? locations.find(place => place.id === section.location_id)?.title : t('shared_by_every_location'),
        expected_ids: sectionList(section.id),
      }))
      const choices = offerings.filter(entry => (!dishSection || entry.product.kind === 'dish') && !expected.includes(entry.product.id)).map(entry => sectionItem(entry.product.id))
      const creationQuery = { ...(dishSection ? { kind: 'dish' } : {}), collection_id: source.id, ...(source.location_id ? { location_id: source.location_id } : {}) }
      const add = listAction('choose-items', 'add', 'items', t(dishSection ? 'add_dishes' : 'add_items'), itemPath, expected, choices, {
        ...(can_create ? { create: { label: t(dishSection ? 'create_a_new_dish' : 'create_a_new_item'), native: 'create-offering', query: creationQuery, to: base + '/new?' + new URLSearchParams(creationQuery) } } : {}),
        labels: { search: t(dishSection ? 'search_dishes' : 'search_items'), empty: t(dishSection ? 'every_existing_dish_is_already_in_this_section' : 'every_existing_item_is_already_in_this_collection'), use_current: t('use_current_items') },
      })
      document.groups = [{ id: 'details', label: t(dishSection ? 'section_details' : 'collection_details') }, groupList('items', t('items'), t(dishSection ? 'no_items_in_this_section_yet' : 'no_items_in_this_collection_yet'), canEdit ? {
        add_id: 'choose-items', order_id: 'section-items', move_id: 'section-move', remove_id: 'section-remove',
      } : {})]
      const details: CatalogRow[] = screen.rows.filter(row => ['section-name', 'section-description', 'section-photo'].includes(row.native ?? '')).map(row => ({
        ...row, ...sectionLink(source.id, row.native!.slice('section-'.length) as 'name' | 'description' | 'photo'),
      }))
      if (canEdit) {
        const action = sectionDelete(source, catalogMenuLink(slug, source.location_id))
        details.push({ id: 'delete-section', label: action.label, native: 'delete-section', query: { section_id: source.id }, action })
      }
      document.rows = [...sectionRows(details, 'details'), ...sectionRows(rows, 'items')]
      if (canEdit) document.rows.push(...sectionRows([
        add,
        listAction('section-items', 'order', 'items', t('order_items'), itemPath, expected, rows),
        listAction('section-move', 'move', 'items', t('move'), itemPath, expected, rows, { title: t('move_item'), targets: pickTarget }),
        listAction('section-remove', 'remove', 'items', t(dishSection ? 'remove_from_section' : 'remove_from_collection'), itemPath, expected, rows, { title: t('remove_from_section') }),
      ], 'items'))
      if (!canEdit && wide) document.rows.push({ id: 'edit-shared-section', label: t(dishSection ? 'edit_this_section' : 'edit_this_collection'), group: 'details',
        ...sectionLink(source.id) })
    }
  }

  return { screen, document, filters, kind, can_create, has_stays: offers('stay'), settings, layout, listing_context }
}

export function prepareDashboardCatalog(scope: { organizationId: string | { sql: string }; assignedUserId?: OfferingReadScope }, query: Record<string, unknown>, locale: string) {
  const kind = query.kind === undefined || query.kind === 'all' ? 'all' : kinds.find(item => item.value === query.kind)?.value
  if (!kind) throw new HTTPError({ statusCode: 400, message: 'Choose a valid catalog kind', data: { code: 'INVALID_CATALOG_FILTER', field: 'kind' } })
  const isMenu = query.view === 'menu' || query.view === 'section'
  const page = catalogPage(query, isMenu)
  const assignment = scope.assignedUserId ? assignedOfferingCondition(scope.assignedUserId) : null
  const org = typeof scope.organizationId === 'string' ? '?' : scope.organizationId.sql
  const orgParams = typeof scope.organizationId === 'string' ? [scope.organizationId] : []
  const productsInScope = `p.organization_id = ${org} AND ${presentProductSql('p')}${assignment ? ` AND (${assignment.unrestricted} OR (${assignment.sql}))` : ''}`
  const scopeParams = [...orgParams, ...assignment?.params ?? []]
  const otherKinds = PRODUCT_KINDS.filter(value => value !== 'stay').map(value => `'${value}'`).join(', ')
  // The lodging document replaces the standard offering cards with listing cards.
  const offeringGate = query.document === 'true' && !isMenu && (kind === 'all' || kind === 'stay') ? {
    query: `SELECT ${org} AS organization_id WHERE (SELECT vertical FROM organization WHERE id = ${org}) IS NOT 'lodging'
      ${kind === 'all' ? `OR EXISTS (SELECT 1 FROM products p WHERE ${productsInScope} AND p.kind IN (${otherKinds}))` : ''}`,
    params: [...orgParams, ...orgParams, ...kind === 'all' ? scopeParams : []],
  } : null
  const offeringRead = isMenu || kind !== 'menu' ? prepareCatalogOfferings({
    ...scope, organizationId: offeringGate ? { sql: '(SELECT organization_id FROM offering_cards_visible)' } : scope.organizationId,
    kind: isMenu || kind === 'all' ? undefined : kind as Product['kind'], includeDishes: isMenu,
    locationId: !isMenu && typeof query.location_id === 'string' ? query.location_id : undefined,
    page,
  }) : null
  const offeringQueries = offeringRead?.queries.map(statement => offeringGate
    ? withCte('offering_cards_visible', offeringGate, statement, true) : statement) ?? []
  const menuRead = prepareCatalogMenu(scope, typeof query.location_id === 'string' ? query.location_id : null)
  const locationGate = query.location_id === undefined ? offeringGate : null
  const locationRead = prepareDashboardLocations(locationGate ? { sql: '(SELECT organization_id FROM offering_cards_visible)' } : scope.organizationId, scope.assignedUserId, true)
  const locationQueries = locationRead.queries.map(statement => locationGate
    ? withCte('offering_cards_visible', locationGate, statement, true) : statement)
  const selected = typeof query.location_id === 'string' ? query.location_id : undefined
  const homes = prepareDashboardCatalogHomes(query.document === 'true', locale, page && { ...page, locationId: selected }, query.cursor === undefined && !page?.search && (!page || !selected))
  const firstPage = page && query.cursor === undefined
  const counts = page ? {
    query: `SELECT p.kind, count(*) AS total FROM products p WHERE ${productsInScope}
      ${selected ? 'AND EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id AND pl.location_id = ?)' : ''}
      GROUP BY p.kind`, params: [...scopeParams, ...selected ? [selected] : []],
  } : null
  const drafts = firstPage && !page.search && (kind === 'all' || kind === 'stay') ? prepareStayHomeDraftTargets(selected) : null
  const kitchenOrganization = `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ menu: ['read'] }))} THEN ${BATCH_VIEWER.organization} END`
  const kitchenPlaces = `SELECT DISTINCT pl.location_id FROM product_locations pl JOIN products p ON p.organization_id = pl.organization_id AND p.id = pl.product_id
    WHERE pl.organization_id = ${kitchenOrganization} AND p.kind = 'table' AND ${listingGrantSql('pl.organization_id', 'pl.product_id', BATCH_VIEWER.member, 'task')}`
  const queries: BatchQuery[] = [
    { query: kitchenPlaces, params: [] },
    { query: `SELECT p.id, p.name, p.description FROM products p JOIN product_publications pub ON pub.product_id = p.id AND pub.organization_id = p.organization_id
      WHERE p.organization_id = ${kitchenOrganization} AND p.kind = 'dish' AND ${PUBLIC_PRODUCT_SQL}
        AND EXISTS (SELECT 1 FROM (${kitchenPlaces}) place WHERE (? IS NULL OR place.location_id = ?)
          AND (NOT EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id)
            OR EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id AND pl.location_id = place.location_id)))
      ORDER BY p.name, p.id`, params: [selected ?? null, selected ?? null] },
    ...menuRead.queries,
    ...locationQueries,
    ...offeringQueries,
    ...homes.queries,
    ...(drafts ? [drafts] : []),
    ...(counts ? [counts] : []),
  ]
  return { queries, read }

  function read([kitchenLocationRows, kitchenDishRows, ...catalogRows]: D1Result[], organizationId: string) {
    const catalog = menuRead.read(catalogRows.slice(0, menuRead.queries.length))
    const offeringStart = menuRead.queries.length + locationRead.queries.length
    const { locations } = locationRead.read(catalogRows.slice(menuRead.queries.length, offeringStart), organizationId)
    const { offerings, listing } = offeringRead?.read(catalogRows.slice(offeringStart, offeringStart + offeringRead.queries.length)) ?? { offerings: [], listing: undefined }
    const homeStart = offeringStart + (offeringRead?.queries.length ?? 0)
    const draftRows = drafts ? catalogRows[homeStart + homes.queries.length]!.results as Array<{ product_id: string; label: string; airbnb_listing_ids: string }> : []
    return { catalog, locations, offerings, listing,
      drafts: draftRows.map(draft => ({ ...draft, airbnb_listing_ids: JSON.parse(draft.airbnb_listing_ids) as string[] })),
      counts: counts ? Object.fromEntries((catalogRows.at(-1)!.results as Array<{ kind: string; total: number }>).map(row => [row.kind, row.total])) : undefined,
      listingContext: (organization: DashboardOrganizationRow) => homes.read(catalogRows.slice(homeStart, homeStart + homes.queries.length), organization),
      kitchenLocations: kitchenLocationRows!.results as Array<{ location_id: string }>,
      kitchenDishes: kitchenDishRows!.results as Array<{ id: string; name: string; description: string }> }
  }
}

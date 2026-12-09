import { applicationLocale, translationControl } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { integrationsListPane } from '~/server/utils/dashboard-connections'
import { readHostawayScreen } from '~/server/utils/hostaway-screen'
import { BILLING_LEAVES, billingScreenPane } from '~/server/utils/billing-screen'
import { EARNINGS_LEAVES, earningsScreenPane, readEarningsScreen } from '~/server/utils/earnings-screen'
import { organizationTeamPane, TEAM_LEAVES } from '~/server/utils/organization-team-screen'
import { shippingScreenPane, SHIPPING_LEAVES } from '~/server/utils/shipping-screen'
import { locationsScreenPane } from '~/server/utils/locations-screen'
import { contentScreenPane } from '~/server/utils/content-screens'
import { PAYMENTS_LEAVES, paymentsScreenPane, type PaymentsLeaf } from '~/server/utils/payments-screen'
import { documentedIntegration, readAirbnbScreen, readGoogleMapsScreen, readIntegrationScreen, readVrboScreen } from '~/server/utils/integration-screen'
import { teamConversationPane } from '~/server/utils/team-conversation-screen'
import { readPlatformReportsScreen } from '~/server/utils/platform-reports-screen'
import { readPlatformAccountsScreen } from '~/server/utils/platform-accounts-screen'
import { websiteScreenPane } from '~/server/utils/website-screen'
import { bookingLeafPane, bookingNewPane, stayNewPane } from '~/server/utils/booking-leaf-screen'
import { tasksScreenPane } from '~/server/utils/tasks-screen'
import { purchaseScreenPane } from '~/server/utils/purchase-screen'
import { bookingAgreementPane } from '~/server/utils/booking-agreement-screen'
import { bookingDetailPane } from '~/server/utils/booking-detail-screen'
import { productScreenPane, readProductScreen } from '~/server/utils/product-screen-pane'
import { readProductCreateScreen } from '~/server/utils/product-create-screen'
import { readStayHomeSetupScreen } from '~/server/utils/stay-setup-screen'
import { readOfferingSetupScreen } from '~/server/utils/offering-setup-screen'
import { prepareDashboardStayHomes } from '~/server/utils/dashboard-stay-homes'
import { listingGrantSql } from '~/server/domain/listing-access'
import type { BatchQuery } from '~/server/db'
import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { dashboardOrgQueryParam, readDashboardMemberResources, prepareDashboardLocations, readMemberPane, type DashboardOrganizationRow, type MemberPane } from '~/server/utils/dashboard-context'
import { calendarSettingsPane } from '~/server/utils/dashboard-calendar-settings'
import { readCalendarDocument } from '~/server/utils/business-calendar'
import { CALENDAR_SETTINGS_ENDPOINT } from '~/shared/calendar-settings'
import { BATCH_VIEWER, assignedOfferingCondition, type OfferingReadScope, roleAllows, assertRoleAllows, isOrganizationWideRole } from '~/server/utils/member-access'
import { prepareCatalogOfferings, prepareCollectionList, PUBLIC_PRODUCT_SQL } from '~/server/utils/product-management'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { groupProductsByCollection } from '~/utils/product-presentation'
import { formatProductMoney, formatProductPriceRange, summarizeProductPrices } from '~/utils/product-money'
import { isCurrencyCode } from '~/shared/currencies'
import { PRODUCT_KINDS } from '~/shared/product-kinds'
import { PRICING_NOTE_HANDLE, productKindLabels } from '~/shared/product-details'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { CATALOG_NON_PRODUCT_SEGMENTS, catalogFilterLink, catalogMenuLink, listingScreenEndpoint, type CatalogListEdit, type CatalogRow, type DeleteCatalogSection, type CatalogScreen, type CatalogScreenDocument, type CheckedKind, type TeamLeaf, type BillingLeaf, type EarningsLeaf, type ShippingLeaf, isCheckedKind } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { Product } from '~/server/types/products'
import { oncePerRequest } from '~/server/utils/request-scope'

const kinds = [
  { value: 'menu', label: 'Menu' }, { value: 'experience', label: 'Experiences' },
  { value: 'service', label: 'Services' }, { value: 'stay', label: 'Places to stay' },
  { value: 'table', label: 'Tables' }, { value: 'item', label: 'Products' },
]

type CatalogData = ReturnType<ReturnType<typeof prepareDashboardCatalog>['read']>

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
  const document = (result as { document?: CatalogScreenDocument }).document
  if (document) finishCatalogDocument(event, document)
  return result
}

/** A catalog document read as a pane, when its screen is one: the dashboard page's batch carries its statements. */
export function catalogDocumentPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> | undefined {
  // A pane's screen reads its values as the document names them, on first paint as when the browser reads it.
  event = documentEvent(event, query)
  const pane = query.view === 'website' && typeof query.screen === 'string' ? websiteScreenPane(event, slug, query.screen)
    : query.view === 'content' && typeof query.leaf === 'string' ? contentScreenPane(event, slug, query.leaf, query)
    : query.view === 'booking' && typeof query.booking === 'string' && typeof query.leaf === 'string' ? query.leaf === 'detail' ? bookingDetailPane(event, slug, query.booking) : bookingLeafPane(event, slug, query.booking, query.leaf)
    : query.view === 'purchase' && typeof query.booking === 'string' && typeof query.leaf === 'string'
      ? purchaseScreenPane(event, slug, query.booking, query.leaf, new URLSearchParams(Object.entries(query).flatMap(([key, value]) => typeof value === 'string' ? [[key, value]] : [])))
    : query.view === 'stay_new' ? stayNewPane(event, slug, query)
    : query.view === 'team-conversation' ? teamConversationPane(event, slug, { ...typeof query.booking_id === 'string' ? { booking_id: query.booking_id } : {}, ...typeof query.location_id === 'string' ? { location_id: query.location_id } : {} })
    : query.view === 'booking_new' ? bookingNewPane(event, slug, query)
    : query.view === 'team' && TEAM_LEAVES.some(leaf => leaf === query.leaf) ? organizationTeamPane(event, slug, query.leaf as TeamLeaf, query)
    : query.view === 'locations' && typeof query.leaf === 'string' ? locationsScreenPane(event, slug, query.leaf, query)
    : query.view === 'payments' && PAYMENTS_LEAVES.some(leaf => leaf === query.leaf) ? paymentsScreenPane(event, slug, query.leaf as PaymentsLeaf)
    : query.view === 'earnings' && EARNINGS_LEAVES.some(leaf => leaf === query.leaf) ? earningsScreenPane(event, slug, query.leaf as EarningsLeaf)
    : query.view === 'shipping' && SHIPPING_LEAVES.some(leaf => leaf === query.leaf) ? shippingScreenPane(event, slug, query.leaf as ShippingLeaf)
    : query.view === 'tasks' ? tasksScreenPane(event, slug, query)
    : query.view === 'integrations' ? integrationsListPane(event, slug, typeof query.plan === 'string' ? query.plan : 'all')
    : query.view === 'billing' && BILLING_LEAVES.some(leaf => leaf === query.leaf) ? billingScreenPane(event, slug, query.leaf as BillingLeaf)
    : query.view === 'listing' && typeof query.product_id === 'string' && typeof query.screen === 'string' ? productScreenPane(event, slug, query.product_id, query.screen, listingLocation(query)) : undefined
  if (!pane) return undefined
  const done = finished(event, pane)
  return query.view === 'integrations' ? { ...done, opens: () => openedConnectionPane(event, slug) } : done
}

/**
 * The connection Connections opens beside it, its first row: Google Calendar's settings are read in the page's batch, as the first row is for most
 * businesses; any other connection is read on its own.
 */
function openedConnectionPane(event: H3Event, slug: string): MemberPane<unknown> {
  const calendar = calendarSettingsPane(event, `/dashboard/${encodeURIComponent(slug)}/integrations/google-calendar`)
  return { slug, statements: calendar.statements, read: async (resources, at) => {
    const target = new URL(at!, 'https://dashboard.local')
    if (target.pathname === CALENDAR_SETTINGS_ENDPOINT) return target.searchParams.get('path') === `/dashboard/${encodeURIComponent(slug)}/integrations/google-calendar`
      ? calendar.read(resources, at) : readCalendarDocument(event, Object.fromEntries(target.searchParams))
    return (await readDashboardCatalogDocument(event, slug, Object.fromEntries(target.searchParams))).document
  } }
}

/** The place an offering's editor is scoped to, named by its listing address; none is the whole business. */
function listingLocation(query: Record<string, unknown>): string | null {
  if (query.location_id === undefined) return null
  if (typeof query.location_id !== 'string' || !query.location_id.trim()) throw new HTTPError({ statusCode: 400, message: 'Choose a valid location', data: { code: 'INVALID_PRODUCT_SCOPE', field: 'location_id' } })
  return query.location_id
}

/** A reservation's catalog document as a pane: the booking is an id, or the SQL that reads it in the page's batch. */
export const bookingCatalogPane = (event: H3Event, slug: string, booking: string | BatchQuery) => finished(event, bookingDetailPane(event, slug, booking))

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
export function finishCatalogDocument(event: H3Event, document: CatalogScreenDocument) {
  const locale = applicationLocale(event)
  document.media_library = { label: platformText(locale, 'cms.browse_your_media_library'), empty: platformText(locale, 'cms.no_photos_yet_upload_your_first_photo'), failed: platformText(locale, 'cms.failed_to_load_media_library'), close: platformText(locale, 'cms.close') }
  document.required_label = platformText(locale, 'cms.this_field_is_required')
  const invalid = {
    money: platformText(locale, 'cms.enter_a_valid_amount'), url: platformText(locale, 'cms.enter_a_valid_link'), number: platformText(locale, 'cms.enter_a_valid_number'),
    time: platformText(locale, 'cms.enter_a_valid_time'), datetime: platformText(locale, 'cms.enter_a_valid_time'), records: platformText(locale, 'cms.complete_every_row'),
    navigation: platformText(locale, 'cms.give_every_menu_item_a_link'), palette: platformText(locale, 'cms.enter_every_colour_as_hex'),
  } satisfies Record<CheckedKind, string>
  for (const field of document.fields) {
    if (isCheckedKind(field.kind)) field.invalid_label ??= invalid[field.kind]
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
  const pane = catalogDocumentPane(event, slug, query)
  if (pane) return { document: await readMemberPane(event, pane) }
  if (query.view === 'website') throw new HTTPError({ statusCode: 400, message: 'Choose a website settings screen' })
  if (query.view === 'booking') throw new HTTPError({ statusCode: 400, message: 'Choose a reservation screen' })
  if (query.view === 'purchase') throw new HTTPError({ statusCode: 400, message: 'Choose a purchase screen' })
  if (query.view === 'agreement') { if (typeof query.booking !== 'string' || typeof query.mode !== 'string') throw new HTTPError({ statusCode: 400, message: 'Choose an agreement screen' }); return { document: await readMemberPane(event, bookingAgreementPane(event, slug, query.booking, query.mode, query.intent)) } }
  if (query.view === 'hostaway-migration') return { document: await readHostawayScreen(event, slug) }
  if (query.view === 'billing') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'earnings') {
    const leaf = EARNINGS_LEAVES.find(entry => entry === query.leaf)
    if (!leaf) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
    return { document: await readEarningsScreen(event, slug, leaf) }
  }
  if (query.view === 'shipping') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'content' || query.view === 'locations') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'payments') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'integration') {
    if (typeof query.provider !== 'string' || !documentedIntegration(query.provider)) throw new HTTPError({ statusCode: 404, message: 'Integration not found' })
    if (query.provider === 'google-maps') return { document: await readGoogleMapsScreen(event, slug, typeof query.location === 'string' ? query.location : null, query.search === 'true') }
    if (query.provider === 'airbnb') return { document: await readAirbnbScreen(event, slug) }
    if (query.provider === 'vrbo') return { document: await readVrboScreen(event, slug) }
    return { document: await readIntegrationScreen(event, slug, query.provider, typeof query.account_id === 'string' ? query.account_id : null, query.service === 'managed-ads') }
  }
  if (query.view === 'platform-accounts') {
    const offset = Number(query.offset ?? 0)
    if (!Number.isInteger(offset) || offset < 0) throw new HTTPError({ statusCode: 400, message: 'Choose a valid page of accounts' })
    return { document: await readPlatformAccountsScreen(event, slug, offset, typeof query.user === 'string' ? query.user : null) }
  }
  if (query.view === 'team') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
  if (query.view === 'platform-reports') return { document: await readPlatformReportsScreen(event, slug, typeof query.status === 'string' ? query.status : 'open') }
  if (query.view === 'stay_setup') return { document: await readStayHomeSetupScreen(event) }
  if (query.view === 'offering_setup') return { document: await readOfferingSetupScreen(event, query) }
  if (query.view === 'product_create') return { document: await readProductCreateScreen(event, slug, query) }
  if (query.view === 'listing') {
    if (typeof query.screen !== 'string' || typeof query.product_id !== 'string') throw new HTTPError({ statusCode: 400, message: 'Choose a listing screen' })
    throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
  }
  const plan = prepareDashboardCatalog({ organizationId: { sql: BATCH_VIEWER.organization },
    assignedUserId: { user: BATCH_VIEWER.user, unrestricted: roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ products: ['read'] })) } }, query)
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
  if (await roleAllows({ ...organization, permissions: { menu: ['read'] } })) {
    if (query.location_id !== undefined && !data.kitchenLocations.some(row => row.location_id === query.location_id)) throw new HTTPError({ statusCode: 404, message: 'Location not found', data: { code: 'LOCATION_NOT_FOUND', field: 'location_id' } })
    const screen: CatalogScreen = { title: 'Menu', fields: [], empty_title: 'No dishes',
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
  const { identities, collections, locations, offerings } = data
  const location = locations.find(item => item.id === query.location_id)
  if (query.location_id !== undefined && !location) throw new HTTPError({ statusCode: 404, message: 'Location not found' })
  const products = identities.map(product => {
    const memberships = JSON.parse(product.memberships) as { id: string; position: number }[]
    return { ...product, memberships, collection_ids: memberships.map(membership => membership.id) }
  })
  const scopedProducts = location ? products.filter(product => product.at_location) : products
  const scopedCollections = location ? collections.filter(section => section.location_id === null || section.location_id === location.id) : collections
  const occupiedSections = new Set(products.flatMap(product => product.collection_ids))
  const dishSections = new Set(products.filter(product => product.kind === 'dish').flatMap(product => product.collection_ids))
  const menu = scopedCollections.filter(section => !occupiedSections.has(section.id) || dishSections.has(section.id))
  const offers = (value: string) => value === 'menu'
    ? menu.length > 0 || scopedProducts.some(product => product.kind === 'dish')
    : scopedProducts.some(product => product.kind === value)
  const filters = [{ value: 'all', label: platformText(applicationLocale(event), 'cms.all') }, ...kinds.filter(item => item.value === kind || offers(item.value))]
  const base = `/dashboard/${encodeURIComponent(organization.slug)}/products`
  const currency = organization.default_currency
  if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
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
  const screen: CatalogScreen = { title: location ? `${location.title} catalog` : 'Catalog', fields: [], rows: [], empty_title: 'No offerings' }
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
    const title = field === 'name' ? 'Name' : field === 'description' ? 'Description' : field === 'photo' ? 'Photo' : `New ${collectionNoun}`
    const screen: CatalogScreen = { title, rows: [], fields: [] }
    const document: CatalogScreenDocument = { ...screen, presentation: dashboardPresentation }
    if (field === undefined) {
      const name = sectionLink('new', 'name')
      document.rows = [{ id: 'name', label: 'Name', summary: 'Not named yet', placeholder: true, ...name }]
      document.create_open = name.to
    } else if (field === 'photo' && authoredSection) {
      document.fields = [{ key: 'asset_id', label: collectionNoun === 'section' ? 'Section photo' : 'Collection photo', kind: 'upload', value: authoredSection.image?.asset_id ?? '', display_url: authoredSection.image?.public_url ?? null,
        optional: true, empty_as_null: true, upload: { path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/media/upload`, field: 'image', accept: 'image', max_bytes: 20 * 1024 * 1024,
          choose_label: authoredSection.image ? 'Change photo' : 'Choose photo', replace_label: 'Change photo', remove_label: 'Remove photo' } }]
      document.save_label = 'Save'
      document.commit = { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/media/placements${queryScope}`, method: 'PUT',
        base: { placement: { owner_type: 'collection', owner_id: authoredSection.id, slot: 'image' } }, return_to: sectionLink(authoredSection.id).to }
    } else if (field === 'name' || field === 'description') {
      document.fields = [{
        key: field, label: title, kind: field === 'name' ? 'text' : 'textarea',
        value: authoredSection?.[field] ?? '', max_length: field === 'name' ? PRODUCT_LIMITS.collectionName : PRODUCT_LIMITS.collectionDescription,
        trim: true, ...(field === 'description' ? { optional: true, empty_as_null: true } : {}), remaining_label: 'available',
      }]
      document.save_label = newSection ? 'Create' : 'Save'
      document.cancel_label = 'Cancel'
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
        ...translationControl(applicationLocale(event), slug),
        organization_id: organization.id, resource_type: 'collection', resource_id: authoredSection.id, resource_label: authoredSection.name,
        fields: [{ key: 'name', label: title, source: authoredSection.name }], settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
      }
    }
    return { screen, document, filters: [], kind, can_create, has_stays: false, settings: null, layout: 'catalog', listing_context: null }
  }
  function createOffering(sectionId?: string): CatalogRow {
    // All offers the generic product form. A filtered catalog opens its chosen type,
    // including the dedicated Add home form for the stay filter.
    const selectedKind = sectionId !== undefined || kind === 'menu' ? 'dish' : kind
    const kinds = PRODUCT_KINDS.filter(value => selectedKind === 'all' ? value !== 'stay' : value === selectedKind)
    return {
      id: 'create-offering', native: 'create-offering', label: sectionId ? 'Create a dish' : 'Add offering',
      query: { ...(location ? { location_id: location.id } : {}), ...(sectionId ? { section_id: sectionId } : {}) },
      kind_options: kinds.map(value => ({ value, label: productKindLabels()[value] })),
    }
  }
  if (query.view === 'menu' || query.view === 'section') {
    const locationId = location?.id
    const sections = menu.filter(section => section.location_id === null || section.location_id === locationId)
    const sectionIds = new Set(sections.map(section => section.id))
    const dishes = products.filter(product => product.kind === 'dish' && (locationId
      ? product.at_location
      : !product.has_location || product.collection_ids.some(id => sectionIds.has(id))))
    screen.title = location ? `${location.title} menu` : 'Menu'
    screen.empty_title = 'No dishes'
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
          edit('section-name', 'Name', section.name),
          { ...edit('section-description', 'Description', section.description?.trim() || t('not_added')), placeholder: !section.description?.trim() },
          { ...edit('section-photo', 'Photo', section.image ? t('section_photo') : t('no_photo_a13be0')), placeholder: !section.image, image: mediaStillUrl(section.image) },
          edit('section-membership', 'Choose dishes'),
          edit('section-move', 'Move a dish'),
          ...(can_create ? [createOffering(section.id)] : []),
          edit('section-items', 'Order items'),
          edit('delete-section', 'Delete section'),
        )
      }
    } else {
      const unsectionedIds = new Set(dishes.filter(dish => !dish.collection_ids.some(id => sectionIds.has(id))).map(dish => dish.id))
      const unsectioned = offerings.filter(entry => unsectionedIds.has(entry.product.id)).map(entry => entry.product)
      screen.rows = [
        ...(wide && can_create ? [{ id: 'add-section', native: 'add-section', label: 'Add section', query: locationId ? { location_id: locationId } : {} }] : []),
        ...(wide && sections.filter(section => section.location_id === (locationId ?? null)).length > 1
          ? [{ id: 'menu-order', native: 'menu-order', label: 'Reorder sections', query: locationId ? { location_id: locationId } : {} }] : []),
        ...sections.map(section => ({
          id: section.id, label: section.name, image: mediaStillUrl(section.image), native: 'section',
          query: { section_id: section.id, ...(section.location_id ? { location_id: section.location_id } : {}) },
        })),
        ...unsectioned.map(dish => item(dish, locationId)),
      ]
    }
  } else {
    if (wide && can_create && query.native === '1') screen.rows.push(createOffering())
    if ((kind === 'all' || kind === 'menu') && offers('menu')) {
      const hasSharedMenu = menu.some(section => section.location_id === null)
        || products.some(product => product.kind === 'dish' && !product.has_location)
      const menuLocations = location ? [location] : [...(hasSharedMenu || !locations.length ? [null] : []), ...locations]
      screen.rows.push(...menuLocations.map((place): CatalogRow => {
        const count = menu.filter(section => section.location_id === null || section.location_id === place?.id).length
        return {
          id: place ? `menu-${place.id}` : 'menu', label: place?.title ?? (locations.length ? 'Shared menu' : 'Menu'),
          eyebrow: place && place.status !== 'active' ? `Menu (${place.status})` : 'Menu',
          summary: `${count} ${count === 1 ? 'section' : 'sections'}`, image: place?.picture_url ?? null,
          to: `${base}/menu${place ? `?location_id=${encodeURIComponent(place.id)}` : ''}`,
          native: 'menu', query: place ? { location_id: place.id } : {},
        }
      }))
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
  const layout = !isMenu && organization.vertical === 'lodging' && (kind === 'stay' || kind === 'all' && products.every(product => product.kind === 'stay')) ? 'listings' : 'catalog'
  const listing_context = organization.vertical === 'lodging' ? await data.listingContext(organization) : null
  const ships = products.some(product => product.kind === 'item')
  const pickup = products.some(product => product.kind === 'dish')
  const settings = wide && (ships || pickup) ? {
    label: ships ? 'Shipping and pickup' : 'Local pickup',
    to: `/dashboard/${encodeURIComponent(organization.slug)}/shipping${ships ? '' : '/pickup'}`,
  } : null
  const dashboard = `/dashboard/${encodeURIComponent(organization.slug)}`
  const listings = layout === 'listings' ? listing_context : null
  const document: CatalogScreenDocument = {
    title: screen.title, presentation: dashboardPresentation, rows: [], fields: [], toolbar: [],
    ...(!isMenu ? { filters: filters.map(filter => ({ ...filter, ...catalogFilterLink(slug, filter.value) })), active_filter: kind, filter_label: 'Kind' } : {}),
    image_size: 48, card_image_size: 72,
  }
  const newOffering = createOffering()
  const newKind = kind === 'menu' ? 'dish' : kind
  const newQuery = new URLSearchParams()
  if (newKind !== 'all') newQuery.set('kind', newKind)
  const add = { ...newOffering, id: 'add', label: 'Add', icon: 'i-lucide-plus', symbol: 'plus', to: base + '/new' + (newQuery.size ? '?' + newQuery : '') }
  const addHome: CatalogRow = { id: 'add-home', label: 'Add home', native: 'add-home', icon: 'i-lucide-house-plus', symbol: 'house', to: base + '/new?kind=stay&setup=guided' }
  if (can_create && !isMenu) {
    if (listings?.manage) document.toolbar!.push(addHome)
    if (kind !== 'stay' || !listings?.manage) document.toolbar!.push(add)
  }
  if (settings && !isMenu) document.toolbar!.push({ ...settings, id: 'settings', icon: 'i-lucide-settings', symbol: 'gearshape', native: 'shipping-pickup' })
  const setup = listing_context?.first_home_setup
  if (listings && setup) {
    document.intro = { title: setup.title, rows: [
      { ...addHome, label: setup.manual.label, summary: setup.manual.detail, to: setup.manual.to },
      { id: 'airbnb', label: setup.airbnb.label, summary: setup.airbnb.detail, icon: 'i-simple-icons-airbnb', symbol: 'house',
        to: setup.airbnb.can_connect ? setup.airbnb.to : dashboard + '/billing', native: setup.airbnb.can_connect ? 'airbnb-connections' : 'plan-billing', query: { mode: 'onboarding' } },
    ] }
  } else if (listings?.resume_home_setup) {
    const resume = listings.resume_home_setup
    document.intro = { rows: [{ ...addHome, label: resume.label, summary: resume.detail, to: resume.to }] }
  }
  if (!isMenu) {
    document.card_layout = { image_ratio: 20 / 19, missing_image_label: 'No photo', missing_image_hint: 'Add one in this item’s photo editor.' }
    const images: Record<string, string> = { stay: 'homes', service: 'practice-areas', menu: 'menu', dish: 'menu', table: 'menu', experience: 'calendar', class: 'calendar', membership: 'memberships' }
    const filterLabel = filters.find(filter => filter.value === kind)?.label
    document.empty_title = listings ? 'No listings yet' : kind === 'all' ? 'No offerings yet' : `No ${filterLabel?.toLowerCase() ?? 'offerings'} yet`
    document.empty_illustration = `/images/empty-states/${images[listings ? 'stay' : kind] ?? 'collections'}.webp`
    document.empty_image_size = 112
    document.cards = screen.rows.filter(row => row.to).map(row => {
      const to = row.native === 'stay' && row.to && !row.to.includes('?') ? row.to + '?kind=stay' : row.to
      return { ...row, to, ...(row.native === 'menu' ? catalogMenuLink(slug, row.query?.location_id) : {}), ...(row.image ? { image_fit: 'cover' as const } : {}) }
    })
    if (listings) {
      document.cards = listings.homes.map(home => {
        const label = home.internal_name
        const address = [home.address?.address, home.address?.city, home.address?.country].filter(Boolean).join(', ')
        const price = home.base_price_minor === null ? t('no_price_set') : formatProductMoney({ unit_amount: home.base_price_minor, currency: home.currency }, locale)
        const summary = [price, address].filter(Boolean).join(' · ')
        const status = !home.live ? 'Draft' : home.published ? 'Published' : home.channel?.status ?? 'Hidden'
        return { id: home.product_id, label, summary, search_text: [label, home.name, address].join(' '),
          image: home.photos[0]?.url ?? null, image_fit: 'cover', to: `${base}/${encodeURIComponent(home.product_id)}?kind=stay`, native: 'stay', query: { product_id: home.product_id },
          badge: { label: status, tone: home.live ? 'success' : 'neutral' } }
      })
      if (document.cards.length > 1) document.search = { label: 'Search listings', empty_label: 'No listings match your search.' }
      const drafts = listings.homes.filter(home => !home.live)
      if (listings.manage && drafts.length > 1) {
        const label = `Turn on ${drafts.length} drafts`
        document.toolbar!.push({ id: 'activate-drafts', label, action: { kind: 'review_home_activation', label,
          quote_path: `/api/organizations/${encodeURIComponent(organization.id)}/billing/homes?adding=${drafts.length}&view=activation`,
          submit_path: '/api/dashboard/stay-homes/activate?' + new URLSearchParams({ org: slug }), billing_to: dashboard + '/billing', airbnb_to: dashboard + '/integrations/airbnb',
          targets: drafts.map(home => ({ product_id: home.product_id, label: home.internal_name, airbnb_listing_ids: home.airbnb_listings.map(listing => listing.listing_id) })) } })
      }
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
      id, label, list: { empty_title, empty_illustration: '/images/empty-states/menu.webp', edit_label: 'Edit', done_label: 'Done', ...actions },
    })
    const listAction = (id: string, mode: CatalogListEdit['mode'], resource: CatalogListEdit['resource'], label: string,
      path: string, expected_ids: string[], choices: CatalogListEdit['choices'], overrides: Partial<CatalogListEdit> = {}): CatalogRow => ({
      id, label, native: id, action: {
        kind: 'catalog_list_edit', mode, resource, label, title: label, save_label: mode === 'move' ? 'Move' : mode === 'add' ? 'Add' : 'Save',
        cancel_label: 'Cancel', path, expected_ids, choices,
        ...(resource === 'items' && typeof query.section_id === 'string' ? { collection_id: query.section_id } : {}), labels: {
          select: 'Select items to move them', select_target: 'Choose a section', search: 'Search dishes',
          empty: 'Nothing to choose', up: 'Move up', down: 'Move down', use_current: 'Use current items',
        }, ...overrides,
      },
    })
    const sectionDelete = (section: typeof collections[number], destination?: ReturnType<typeof catalogMenuLink>): DeleteCatalogSection => {
      const count = sectionList(section.id).length
      return { kind: 'delete_catalog_section', label: `Delete ${collectionNoun}`, title: `Delete ${section.name}`,
        detail: count ? `Its ${count === 1 ? 'item stays' : `${count} items stay`} in your catalog.` : `The ${collectionNoun} is empty.`,
        cancel_label: `Keep ${collectionNoun}`, path: `${editorPath}/${encodeURIComponent(section.id)}${queryScope}`, collection_id: section.id,
        ...(destination ? { return_to: destination.to, return_document: destination.document } : {}),
      }
    }
    const sectionItem = (id: string): CatalogRow => {
      const entry = catalogOffered.get(id)
      if (!entry) throw new Error('A collection item could not be read')
      const inScope = location && entry.product.locations.some(binding => binding.location_id === location.id) ? location.id : undefined
      const row = item(entry.product, inScope)
      const listed = entry.product.publications.some(publication => publication.organization_id === organization.id && publication.published)
      const unavailable = !entry.product.active && (entry.product.kind !== 'service' || entry.product.booking)
      return { ...row, summary: [unavailable ? t('unavailable') : null, listed ? t('listed') : t('unlisted'), row.summary].filter(Boolean).join(' · '),
        image: mediaStillUrl(entry.image), image_fit: 'cover' }
    }
    if (query.view === 'menu') {
      const scopeRows = location ? [location, ...(menu.some(section => section.location_id === null) ? [null] : [])] : [null, ...locations]
      if (location && location.status !== 'active') document.lead = t('inactive_location')
      document.groups = []
      for (const place of scopeRows) {
        const scope = place?.id ?? null
        const id = scope ?? 'shared'
        const label = place ? (place.status === 'active' ? place.title : `${place.title} (Inactive)`) : 'Shared by every location'
        const all = collections.filter(section => section.location_id === scope)
        const sections = menu.filter(section => section.location_id === scope)
        const canEdit = wide && scope === (location?.id ?? null)
        const rows = sections.map(section => ({
          id: section.id, label: section.name, native: 'section', group: id, image: mediaStillUrl(section.image), image_fit: 'cover' as const,
          summary: [`${sectionList(section.id).length} ${sectionList(section.id).length === 1 ? 'item' : 'items'}`,
            section.image ? null : 'No section photo', section.description].filter(Boolean).join(' · '),
          query: { section_id: section.id, ...(scope ? { location_id: scope } : {}) },
          ...catalogMenuLink(slug, location?.id ?? scope, section.id), ...(canEdit ? { remove_action: sectionDelete(section) } : {}),
        }))
        const orderId = `menu-order-${id}`
        const addId = `add-section-${id}`
        document.groups.push(groupList(id, label, 'No sections yet', {
          ...(canEdit && can_create ? { add_id: addId } : {}), ...(canEdit && rows.length > 1 ? { order_id: orderId } : {}),
        }))
        document.rows.push(...rows)
        if (canEdit && rows.length > 1) document.rows.push(...sectionRows([listAction(orderId, 'order', 'sections', 'Reorder sections',
          editorPath + '/order' + queryScope, all.map(section => section.id), rows, { location_id: scope })], id))
        if (canEdit && can_create) document.rows.push({ id: addId, label: 'Add section', native: 'add-section', group: id,
          ...catalogMenuLink(slug, scope, 'new'), query: scope ? { location_id: scope } : {} })
        if (!canEdit && wide) document.rows.push({ id: `edit-menu-${id}`, label: 'Edit this menu', group: id, native: 'menu',
          query: scope ? { location_id: scope } : {}, ...catalogMenuLink(slug, scope) })
      }
      const dishes = screen.rows.filter(row => row.native === 'offering')
      if (dishes.length) {
        document.groups.push({ id: 'unsectioned', label: 'Not in a section' })
        document.rows.push(...sectionRows(dishes, 'unsectioned'))
      }
    } else {
      const source = authoredSection!
      const selectedScope = location?.id ?? null
      const canEdit = wide && source.location_id === selectedScope
      const expected = sectionList(source.id)
      const rows = expected.map(sectionItem)
      const itemPath = `${editorPath}/${encodeURIComponent(source.id)}/products${queryScope}`
      const pickTarget = (dishSection ? menu : scopedCollections).filter(section => section.id !== source.id).map(section => ({
        id: section.id, label: section.name, summary: section.location_id ? locations.find(place => place.id === section.location_id)?.title : 'Shared by every location',
        expected_ids: sectionList(section.id),
      }))
      const choices = offerings.filter(entry => (!dishSection || entry.product.kind === 'dish') && !expected.includes(entry.product.id)).map(entry => sectionItem(entry.product.id))
      const { native, kind_options } = dishSection ? createOffering(source.id) : createOffering()
      const creationQuery = { ...(dishSection ? { kind: 'dish' } : {}), collection_id: source.id, ...(source.location_id ? { location_id: source.location_id } : {}) }
      const itemNoun = dishSection ? 'dish' : 'item'
      const add = listAction('choose-items', 'add', 'items', dishSection ? 'Add dishes' : 'Add items', itemPath, expected, choices, {
        ...(can_create ? { create: { label: `Create a new ${itemNoun}`, native, query: creationQuery, kind_options, to: base + '/new?' + new URLSearchParams(creationQuery) } } : {}),
        labels: { search: dishSection ? 'Search dishes' : 'Search items', empty: `Every existing ${itemNoun} is already in this ${collectionNoun}.`, use_current: 'Use current items' },
      })
      document.groups = [{ id: 'details', label: dishSection ? 'Section details' : 'Collection details' }, groupList('items', 'Items', `No items in this ${collectionNoun} yet`, canEdit ? {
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
        listAction('section-items', 'order', 'items', 'Order items', itemPath, expected, rows),
        listAction('section-move', 'move', 'items', 'Move', itemPath, expected, rows, { title: 'Move item', targets: pickTarget }),
        listAction('section-remove', 'remove', 'items', `Remove from ${collectionNoun}`, itemPath, expected, rows, { title: 'Remove from section' }),
      ], 'items'))
      if (!canEdit && wide) document.rows.push({ id: 'edit-shared-section', label: `Edit this ${collectionNoun}`, group: 'details',
        ...sectionLink(source.id) })
    }
  }

  return { screen, document, filters, kind, can_create, has_stays: offers('stay'), settings, layout, listing_context }
}

export function prepareDashboardCatalog(scope: { organizationId: string | { sql: string }; assignedUserId?: OfferingReadScope }, query: Record<string, unknown>) {
  const kind = query.kind === undefined || query.kind === 'all' ? 'all' : kinds.find(item => item.value === query.kind)?.value
  if (!kind) throw new HTTPError({ statusCode: 400, message: 'Choose a valid catalog kind', data: { code: 'INVALID_CATALOG_FILTER', field: 'kind' } })
  const isMenu = query.view === 'menu' || query.view === 'section'
  const offeringRead = isMenu || kind !== 'menu' ? prepareCatalogOfferings({
    ...scope, kind: isMenu || kind === 'all' ? undefined : kind as Product['kind'], includeDishes: isMenu,
    locationId: !isMenu && typeof query.location_id === 'string' ? query.location_id : undefined,
  }) : null
  const collectionRead = prepareCollectionList(scope)
  const locationRead = prepareDashboardLocations(scope.organizationId, scope.assignedUserId, true)
  const assignment = scope.assignedUserId ? assignedOfferingCondition(scope.assignedUserId) : null
  const org = typeof scope.organizationId === 'string' ? '?' : scope.organizationId.sql
  const homes = prepareDashboardStayHomes()
  const kitchenOrganization = `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ menu: ['read'] }))} THEN ${BATCH_VIEWER.organization} END`
  const kitchenPlaces = `SELECT DISTINCT pl.location_id FROM product_locations pl JOIN products p ON p.organization_id = pl.organization_id AND p.id = pl.product_id
    WHERE pl.organization_id = ${kitchenOrganization} AND p.kind = 'table' AND ${listingGrantSql('pl.organization_id', 'pl.product_id', BATCH_VIEWER.member, 'task')}`
  const selected = typeof query.location_id === 'string' ? query.location_id : null
  const queries: BatchQuery[] = [
    { query: kitchenPlaces, params: [] },
    { query: `SELECT p.id, p.name, p.description FROM products p JOIN product_publications pub ON pub.product_id = p.id AND pub.organization_id = p.organization_id
      WHERE p.organization_id = ${kitchenOrganization} AND p.kind = 'dish' AND ${PUBLIC_PRODUCT_SQL}
        AND EXISTS (SELECT 1 FROM (${kitchenPlaces}) place WHERE (? IS NULL OR place.location_id = ?)
          AND (NOT EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id)
            OR EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id AND pl.location_id = place.location_id)))
      ORDER BY p.name, p.id`, params: [selected, selected] },
    { query: `
      SELECT p.id, p.kind,
        EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id) AS has_location,
        EXISTS (SELECT 1 FROM product_locations pl WHERE pl.organization_id = p.organization_id AND pl.product_id = p.id AND pl.location_id = ?) AS at_location,
        (SELECT json_group_array(json_object('id', cp.collection_id, 'position', cp.sort_order)) FROM collection_products cp WHERE cp.organization_id = p.organization_id AND cp.product_id = p.id) AS memberships
      FROM products p WHERE p.organization_id = ${org}${assignment ? ` AND (${assignment.unrestricted} OR (${assignment.sql}))` : ''}`,
    params: [typeof query.location_id === 'string' ? query.location_id : null, ...(typeof scope.organizationId === 'string' ? [scope.organizationId] : []), ...assignment?.params ?? []] },
    ...collectionRead.queries,
    ...locationRead.queries,
    ...offeringRead?.queries ?? [],
    ...homes.queries,
  ]
  return { queries, read }

  function read([kitchenLocationRows, kitchenDishRows, identityRows, ...catalogRows]: D1Result[], organizationId: string) {
    const identities = identityRows!.results as { id: string; kind: Product['kind']; has_location: number; at_location: number; memberships: string }[]
    const collections = collectionRead.read(catalogRows.slice(0, collectionRead.queries.length))
    const offeringStart = collectionRead.queries.length + locationRead.queries.length
    const { locations } = locationRead.read(catalogRows.slice(collectionRead.queries.length, offeringStart), organizationId)
    const offerings = offeringRead?.read(catalogRows.slice(offeringStart, offeringStart + offeringRead.queries.length)) ?? []
    return { identities, collections, locations, offerings,
      listingContext: (organization: DashboardOrganizationRow) => homes.read(catalogRows.slice(offeringStart + (offeringRead?.queries.length ?? 0)), organization),
      kitchenLocations: kitchenLocationRows!.results as Array<{ location_id: string }>,
      kitchenDishes: kitchenDishRows!.results as Array<{ id: string; name: string; description: string }> }
  }
}

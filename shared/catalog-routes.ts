import type { AgreementScreen } from './booking-agreement-screen'
import type { DashboardDocumentLink } from './dashboard-presentation'

/** The listing fields Airbnb takes only on its own site: a save of one is finished there, by the host or their assistant. */
export const AIRBNB_LISTING_ONLY_FIELD_KEYS = ['name', 'description', 'photos', 'amenities', 'max_guests', 'bedrooms', 'bathrooms', 'beds', 'check_in_method', 'wifi', 'directions', 'house_manual', 'confirmation_mode'] as const
export const AIRBNB_ONLY_FIELD_KEYS = [...AIRBNB_LISTING_ONLY_FIELD_KEYS, 'date_cancellation_policy'] as const
export type AirbnbOnlyField = typeof AIRBNB_ONLY_FIELD_KEYS[number]

/** The blocks a writer can put at the cursor of a text block, as the Vue editor offered them. */
export const SPLIT_BLOCK_TYPES = ['image', 'faq', 'how_to', 'subscribe'] as const
export type SplitBlockType = typeof SPLIT_BLOCK_TYPES[number]

/** The kinds whose typed value the form checks beyond its being filled in; each such field names what it says under itself when the check fails. */
export const CHECKED_KINDS = ['money', 'url', 'email', 'number', 'date', 'time', 'datetime', 'records', 'navigation', 'palette'] as const
export type CheckedKind = typeof CHECKED_KINDS[number]
export const isCheckedKind = (kind: string): kind is CheckedKind => (CHECKED_KINDS as readonly string[]).includes(kind)

/** A catalog filter selected from the workspace tab, guided setup, or the filter control. */
export function catalogFilterLink(slug: string, kind = 'all', locationId?: string | null): DashboardDocumentLink {
  const base = `/dashboard/${encodeURIComponent(slug)}/products`
  const filter = new URLSearchParams({ ...kind !== 'all' && { kind }, ...locationId && { location_id: locationId } })
  const query = new URLSearchParams({ org: slug, document: 'true', ...Object.fromEntries(filter) })
  return { to: base + (filter.size ? '?' + filter : ''), document: { kind: 'catalog_screen', endpoint: '/api/dashboard/catalog?' + query } }
}

export function catalogMenuLink(slug: string, locationId?: string | null, sectionId?: string, field?: string, noun: 'section' | 'collection' = 'section'): DashboardDocumentLink {
  const base = `/dashboard/${encodeURIComponent(slug)}/products/menu`
  const web = new URLSearchParams()
  if (sectionId && noun === 'section') web.set('kind', 'dish')
  if (locationId) web.set('location_id', locationId)
  const query = new URLSearchParams({ org: slug, document: 'true', view: sectionId ? 'section' : 'menu' })
  if (locationId) query.set('location_id', locationId)
  if (sectionId) query.set('section_id', sectionId)
  if (sectionId && noun === 'collection') query.set('section_kind', 'collection')
  if (field) query.set('field', field)
  const path = sectionId ? `/${encodeURIComponent(sectionId)}` : ''
  return { to: base + path + (field ? '/' + field : '') + (web.size ? '?' + web : ''),
    document: { kind: 'catalog_screen', endpoint: '/api/dashboard/catalog?' + query },
  }
}

/** One screen of a stay listing's editor: the list or leaf under its product, read as a catalog document. */
export function listingScreenEndpoint(slug: string, productId: string, screen: string, locationId?: string | null, from?: string) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'listing', product_id: productId, screen, ...(locationId ? { location_id: locationId } : {}), ...(from ? { from } : {}) })
}

/**
 * A small form of one reservation: its dates, guest, private note, a payment recorded or a refund sent; a change form's window starts at `from`,
 * and an extension's question names the nights `from` to `to` that the dates save of `version` added.
 */
export function bookingScreenEndpoint(slug: string, bookingId: string, leaf: string, query: Record<string, unknown> = {}) {
  const scope: Record<string, string> = Object.fromEntries(['payment', 'back', 'from', 'to', 'version', 'period_start', 'rent_action', 'review'].flatMap(key => typeof query[key] === 'string' ? [[key, query[key] as string]] : []))
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'booking', booking: bookingId, leaf, ...scope })
}

/** One reservation's agreement screen; `back` is the reservation it was opened from, where it closes and its deposit opens. */
export function agreementScreenEndpoint(slug: string, bookingId: string, mode: AgreementScreen['mode'], back: string, intent?: unknown, phase?: unknown, review?: unknown) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'agreement', booking: bookingId, mode, back, ...(intent === 'store' ? { intent } : {}),
    ...(phase === 'document' || phase === 'fields' ? { phase } : {}), ...(review === 'true' ? { review } : {}) })
}

/** A purchase the business received (a payment's page): its detail, or one of its small forms. */
export function purchaseScreenEndpoint(slug: string, paymentId: string, leaf: string, query: Record<string, string> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'purchase', booking: paymentId, leaf, ...query })
}

/** The form that creates a product, for the kind, location and collection the catalog named. */
export function productCreateEndpoint(slug: string, query: Record<string, string | undefined>) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'product_create', ...Object.fromEntries(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

/** The guided setup of a first home, one form in steps. */
export function stayHomeSetupEndpoint(slug: string) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'stay_setup' })
}

/** A website settings screen: the list or leaf under Website, read as a catalog document. */
export function websiteScreenEndpoint(slug: string, screen: string) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'website', screen })
}

export type LocationLeaf = 'index' | 'new' | 'overview' | 'settings' | 'status' | 'name' | 'description' | 'contact' | 'address' | 'photos' | 'hours' | 'exceptions' | 'exception' | `hours/${string}`
export function locationsScreenEndpoint(slug: string, leaf: LocationLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'locations', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

export type ContentLeaf = 'qa' | 'qa-record' | 'reviews' | 'review' | 'careers' | 'career' | 'categories' | 'category' | 'posts' | 'post' | 'blog' | 'article' | 'newsletter' | 'questions' | 'question' | 'questions-copy' | 'pages' | 'page' | 'section' | 'record'
export function contentScreenEndpoint(slug: string, leaf: ContentLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'content', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

/** A product editor's document, or one of its fields', addressed by its business's slug at `locationId`'s scope. */
export function catalogProductDocument(slug: string, productId: string, locationId?: string | null, field?: string): DashboardDocumentLink['document'] {
  return { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, field ?? 'index', locationId) }
}

export const CATALOG_NON_PRODUCT_SEGMENTS = ['new', 'menu', 'first-menu', 'first-experience'] as const

export function catalogScreenPatterns(slug: string, includesProductEditor: boolean) {
  const root = `/dashboard/${encodeURIComponent(slug)}/products`
  const menu = root + '/menu'
  const section = menu + '/{collection_id}'
  const product = root + '/{product_id}'
  const pattern = (path_template: string) => ({ path_template, path_parameter: 'path', query_parameters: ['kind', 'location_id'],
    document: { kind: 'catalog_screen' as const, endpoint: '/api/dashboard/catalog' } })
  const sections = [menu, section, ...['name', 'description', 'photo'].map(field => `${section}/${field}`)]
  const products = [product, ...['name', 'description', 'kind', 'order-url', 'attributes/{definition_id}', 'collections', 'locations', 'locations/{location_id}', 'publication', 'publication/visibility', 'publication/availability'].map(field => `${product}/${field}`)]
  return [...sections.map(pattern), ...(includesProductEditor ? products.map(path => ({
    ...pattern(path), excluded_values: { product_id: CATALOG_NON_PRODUCT_SEGMENTS }, excluded_query_values: { kind: ['stay'] },
  })) : [])]
}

/** The creation screen and its selected location's address editor share the same draft scope. */
export function productCreatePath(slug: string, query: Record<string, unknown>, address?: string) {
  const params = new URLSearchParams()
  for (const key of ['kind', 'location_id', 'collection_id']) {
    const value = query[key]
    if (typeof value === 'string' && value) params.set(key, value)
  }
  return `/dashboard/${encodeURIComponent(slug)}/products/new${address ? '/address/' + encodeURIComponent(address) : ''}${params.size ? '?' + params : ''}`
}

/** The platform accounts screen: every account, a page at a time, optionally with the one an onboarding link names. */
export function platformAccountsEndpoint(slug: string, offset = 0, user?: string | null, organization?: string | null) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'platform-accounts', offset: String(offset), ...user ? { user } : {}, ...organization ? { organization } : {} })
}

/** The form that starts a conversation with teammates. */
export function teamConversationEndpoint(slug: string) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'team-conversation' })
}

/** The platform reports screen: the reports of one status. */
export function platformReportsEndpoint(slug: string, status: string) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'platform-reports', status })
}

/** Google Maps: the list of locations, or one location's leaf (`search` offers a different place). */
export function googleMapsScreenEndpoint(slug: string, location?: string | null, search?: boolean) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'integration', provider: 'google-maps', ...location ? { location } : {}, ...search ? { search: 'true' } : {} })
}

/** The Connections list, filtered to one category (`all` shows every row). */
export function integrationsListEndpoint(slug: string, category = 'all') {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'integrations', category })
}

export function paymentsScreenEndpoint(slug: string, leaf: 'index' | 'payout-method' | 'surcharge' | 'unpaid') {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'payments', leaf })
}

export type TeamLeaf = 'index' | 'member' | 'role'
export function teamScreenEndpoint(slug: string, leaf: TeamLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'team', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

export type EarningsLeaf = 'index' | 'performance' | 'booking-value' | 'refunds' | 'refund-approval' | 'transactions'
export function earningsScreenEndpoint(slug: string, leaf: EarningsLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'earnings', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

export type ShippingLeaf = 'index' | 'pickup' | 'zone'
export function shippingScreenEndpoint(slug: string, leaf: ShippingLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'shipping', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

export type BillingLeaf = 'index' | 'upgrade' | 'change' | 'payments' | 'strategy' | 'managed-ads'
export function billingScreenEndpoint(slug: string, leaf: BillingLeaf, params: Record<string, string | undefined> = {}) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'billing', leaf, ...Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
}

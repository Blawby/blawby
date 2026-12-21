import type { AgreementScreen } from './booking-agreement-screen'
import type { DashboardDocumentLink } from './dashboard-presentation'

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
export function listingScreenEndpoint(slug: string, productId: string, screen: string, locationId?: string | null) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'listing', product_id: productId, screen, ...(locationId ? { location_id: locationId } : {}) })
}

/**
 * A small form of one reservation: its dates, guest, private note, a payment recorded or a refund sent; a change form's window starts at `from`,
 * and an extension's question names the nights `from` to `to` that the dates save of `version` added.
 */
export function bookingScreenEndpoint(slug: string, bookingId: string, leaf: string, query: Record<string, unknown> = {}) {
  const scope: Record<string, string> = Object.fromEntries(['payment', 'back', 'from', 'to', 'version', 'period_start', 'rent_action'].flatMap(key => typeof query[key] === 'string' ? [[key, query[key] as string]] : []))
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'booking', booking: bookingId, leaf, ...scope })
}

export function agreementScreenEndpoint(slug: string, bookingId: string, mode: AgreementScreen['mode'], intent?: unknown) {
  return '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'agreement', booking: bookingId, mode, ...(intent === 'store' ? { intent } : {}) })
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

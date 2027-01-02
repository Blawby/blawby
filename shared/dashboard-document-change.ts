import { listingScreenEndpoint } from './catalog-routes'
import { businessCalendarLink, parseCalendarEditorHomeIds } from './business-calendar'
import { resolveDashboardLevels, type DashboardLevel } from './dashboard-route'
import { INSIGHTS_PAGES } from './insights-pages'
import { taskCollectionPath } from './task-form'

/** A write names the documents it changes. The writer takes its response or reloads its own document. */
export interface DocumentChange {
  documents: readonly string[]
  writer?: symbol
  kind?: 'order' | 'stay-nights'
  assignmentOrg?: string
  assignmentOrganizationId?: string
  access?: { slug: string | null; organizationId: string | null }
}

const base = 'https://dashboard.local'
const calendarEndpoint = '/api/dashboard/bookings/calendar'

function identity(path: string): string {
  const url = new URL(path, base)
  const query = url.searchParams
  if (url.pathname === '/api/dashboard/catalog' && ['booking', 'purchase', 'tasks'].includes(query.get('view') ?? '')) {
    return JSON.stringify([url.pathname, query.get('org'), query.get('view'), query.get('booking'), query.get('task_id')])
  }
  const view = query.get('view')
  const leaf = query.get('leaf')
  if (url.pathname === '/api/dashboard/catalog' && (view === 'earnings' && leaf !== 'refund-approval'
    || view === 'locations' && leaf === 'index' || view === 'content' && leaf === 'reviews' || view === 'menu')) {
    return JSON.stringify([url.pathname, query.get('org'), view, leaf])
  }
  // An article and each of its settings are one record.
  if (url.pathname === '/api/dashboard/catalog' && view === 'content' && leaf === 'article') {
    return JSON.stringify([url.pathname, query.get('org'), view, leaf, query.get('post_id')])
  }
  if (url.pathname.startsWith('/api/dashboard/insights/')) {
    return JSON.stringify([url.pathname, query.get('org')])
  }
  if (url.pathname === '/api/dashboard/catalog' && view === 'listing') {
    return JSON.stringify([url.pathname, query.get('org'), query.get('product_id'), query.get('screen')])
  }
  if (url.pathname === '/api/dashboard/stay-homes/nights') {
    // The summary and both price modes read the same selection as its other settings.
    query.delete('concern')
    query.delete('mode')
    query.sort()
    return url.pathname + '?' + query
  }
  if (url.pathname === calendarEndpoint && view === 'settings' && query.has('path')) {
    const route = new URL(query.get('path')!, base)
    const settings = route.pathname.match(/^\/dashboard\/[^/]+\/calendar\/settings\/stay(?:\/|$)/)?.[0].replace(/\/$/, '')
    return JSON.stringify([url.pathname, view, settings ?? route.pathname, route.searchParams.get('product_id')])
  }
  if (url.pathname.startsWith('/api/dashboard/message-templates/')) return JSON.stringify([url.pathname, query.get('org')])
  if (url.pathname === '/api/dashboard/message-templates' || url.pathname === '/api/dashboard/scheduled-guest-messages') {
    const page = query.get('path')
    if (page) {
      const route = new URL(page, base).pathname
      // Every list of a workspace's quick replies is one: under Messaging settings, and the picker and Manage list under each conversation.
      const quick = /^\/dashboard\/([^/]+)\/messages\/(?:settings|[^/]+)\/quick-replies(?:\/manage)?$/.exec(route)
      return JSON.stringify([url.pathname, quick ? `quick-replies:${quick[1]}` : route])
    }
  }
  if (url.pathname === '/api/dashboard/catalog' && !query.has('view')) {
    return JSON.stringify([url.pathname, query.get('org')])
  }
  if (url.pathname === '/api/messages' || /^\/api\/messages\/[^/]+\/screen$/.test(url.pathname)
    || url.pathname === '/api/dashboard/today' || url.pathname === '/api/account/today') {
    return JSON.stringify([url.pathname, query.get('org'), query.get('scope')])
  }
  return path
}

export function affectedDocument(scope: DocumentChange, path: string): boolean {
  const target = new URL(path, base)
  const view = target.searchParams.get('view')
  if (scope.access) {
    const { slug, organizationId } = scope.access
    const route = target.searchParams.get('path')
    const routeScope = route ? new URL(route, base).pathname.split('/')[2] : undefined
    if (slug) return target.searchParams.get('org') === slug || routeScope === encodeURIComponent(slug)
      || Boolean(organizationId && ['/api/organizations/', '/api/editor/organizations/']
        .some(prefix => target.pathname.startsWith(prefix + encodeURIComponent(organizationId) + '/')))
    return target.pathname.startsWith('/api/account/') || target.searchParams.get('scope') === 'account'
  }
  if (scope.assignmentOrganizationId && target.pathname === taskCollectionPath(scope.assignmentOrganizationId) + '/form') return true
  if (scope.assignmentOrg && target.searchParams.get('org') === scope.assignmentOrg &&
    (target.pathname === '/api/dashboard/catalog' && (view === 'team' || view === 'team-conversation' || view === 'tasks' || view === 'product_create' || view === 'stay_setup'
      || view === 'listing' && /^(index|team|host|booking|availability|setup)(\/|$)/.test(target.searchParams.get('screen') ?? ''))
      || target.pathname === '/api/dashboard/today' && view === 'tasks' || target.pathname === '/api/dashboard/sessions/form')) return true
  if (target.pathname === '/api/dashboard/catalog' && view === 'listing' && target.searchParams.get('screen') === 'index' &&
    scope.documents.some(document => {
      const location = new URL(document, base)
      return location.pathname === '/api/dashboard/catalog' && location.searchParams.get('view') === 'locations'
        && location.searchParams.get('org') === target.searchParams.get('org')
    })) return true
  if (target.pathname === calendarEndpoint && target.searchParams.get('view') === 'screen' && target.searchParams.has('path')) {
    const calendar = new URL(target.searchParams.get('path')!, base)
    const workspace = calendar.pathname.split('/')[2]
    // All Homes uses product_id to scroll to a home, and its document reads the full grid.
    const mode = calendar.searchParams.get('view')
    const product = mode === 'homes' || mode === 'all_homes' ? null : calendar.searchParams.get('product_id')
    if (scope.assignmentOrg && workspace === encodeURIComponent(scope.assignmentOrg)) return true
    return scope.documents.some(document => {
      const url = new URL(document, base)
      if (url.pathname !== calendarEndpoint || url.searchParams.get('view') !== 'screen' || !url.searchParams.has('path')) return false
      const affected = new URL(url.searchParams.get('path')!, base)
      const edited = affected.searchParams.get('product_id')
      return affected.pathname.split('/')[2] === workspace && (!edited || !product || product === edited)
    })
  }
  const key = identity(path)
  return scope.documents.some(document => identity(document) === key)
}

/** Documents drawn from the same record, and its indexes in the workspace. */
export function writeDocuments(level: DashboardLevel, parents: readonly DashboardLevel[], organizationId: string | null | undefined, change?: DocumentChange): DocumentChange {
  const paths = [...[level, ...parents].map(pane => pane.documentPath), ...(change?.documents ?? [])]
  const root = level.path.split('/').slice(0, 3).join('/')
  const target = new URL(level.documentPath, 'https://dashboard.local')
  const view = target.searchParams.get('view')
  const leaf = target.searchParams.get('leaf')
  const route = new URL(target.searchParams.get('path') ?? level.path, base)
  const settings = route.pathname.startsWith(root + '/calendar/settings/stay')
  const nights = level.id === 'stay-nights' || level.id === 'stay-night-setting'
  const listing = view === 'listing' || target.searchParams.get('owner') === 'booking'
  const productId = listing ? target.searchParams.get('product_id') : settings ? route.searchParams.get('product_id') : null
  const productIds = productId ? [productId] : nights ? parseCalendarEditorHomeIds(target.searchParams.get('product_ids')) ?? [] : []
  const products = listing || settings || view === 'product_create' || view === 'stay_setup'
  const team = level.org && (view === 'team' || target.pathname === '/api/dashboard/members/invitations')
  const location = view === 'locations'
  const template = target.pathname.startsWith('/api/dashboard/message-templates/')
  const website = view === 'website' || level.path.startsWith(root + '/website/')
  const review = view === 'content' && target.searchParams.get('leaf') === 'review'
  const booking = ['booking', 'booking_new', 'stay_new', 'purchase'].includes(view ?? '') || level.path.includes('/calendar/sessions/')
  const payment = view === 'purchase' || view === 'payments' || leaf === 'refund-approval' || change?.kind === 'order'
    || booking && !['guest', 'person', 'private-note', 'guest-review'].includes(leaf ?? '')
  const related = booking ? ['', '/calendar', '/messages']
    : view === 'tasks' ? ['', '/tasks'] : change?.kind === 'order' ? ['', '/messages']
      : target.pathname.startsWith('/api/messages') ? ['/messages'] : products ? ['/products', '/products/menu', '/locations'] : team ? ['/team', ''] : []
  if (view === 'product_create' || view === 'stay_setup') related.push('/calendar')
  if (location) related.push('/locations', '/calendar', '/products', '/products/menu', '/website')
  if (website) related.push('/website')
  // Today's website card says whether the site is private and offers to publish it.
  if (level.path === root + '/website' || level.path === root + '/website/preferences/status')
    related.push('', '/website/preferences', '/website/preferences/status')
  if (review) related.push('/website/reviews')
  // A service turned on or off changes what the Menu offers next and the badge in Plan and billing.
  if (view === 'billing') related.push('/menu', '/billing')
  if (template) related.push('/messages/settings/quick-replies', '/messages/scheduled')
  if (payment) related.push('', '/menu', '/earnings', '/earnings/transactions', '/earnings/refunds', '/earnings/performance', '/earnings/booking-value', '/payments', '/payments/unpaid')
  if (booking || payment) {
    related.push('/insights')
    const pages = INSIGHTS_PAGES.filter(page => booking
      ? page.section === 'rates' || ['conversion/booking-conversion', 'conversion/lead-time', 'conversion/returning'].includes(page.id)
      : ['rates/orders', 'rates/income-by-channel'].includes(page.id))
    related.push(...pages.map(page => '/insights/' + page.id))
  }
  if (level.org && template) related.push('/messages')
  if (level.org && (template || target.pathname.startsWith('/api/messages'))) paths.push('/api/messages?view=unread')
  for (const suffix of related) {
    const index = resolveDashboardLevels(root + suffix).at(-1)
    if (index) paths.push(index.documentPath)
  }
  const screen = target.searchParams.get('screen') ?? ''
  const area = screen.split('/')[0]
  if (level.org) for (const id of productIds) {
    paths.push(businessCalendarLink(level.org, { product_id: id }).document.endpoint)
    if (!nights) paths.push(listingScreenEndpoint(level.org, id, 'index'))
    if (settings) for (const family of ['price', 'availability']) paths.push(listingScreenEndpoint(level.org, id, family))
    if (area === 'price' || area === 'availability') {
      const settings = resolveDashboardLevels(root + '/calendar/settings/stay?' + new URLSearchParams({ product_id: id })).at(-1)
      if (settings) paths.push(settings.documentPath)
    }
    if (area === 'agreement') {
      for (const family of ['agreement', 'agreement/template', 'agreement/pdf']) paths.push(listingScreenEndpoint(level.org, id, family))
      if (organizationId) paths.push(`/api/editor/organizations/${encodeURIComponent(organizationId)}/products/${encodeURIComponent(id)}/agreement-template`)
    }
  }
  // Night edits change inventory and its delivery receipts. Today work, listing status and workspace access have their own writes.
  return { documents: [...new Set(paths)],
    ...(nights && !change && target.searchParams.get('concern') !== 'dates' ? { kind: 'stay-nights' as const } : {}),
    ...(team ? { assignmentOrg: level.org!, assignmentOrganizationId: organizationId ?? undefined } : {}) }
}

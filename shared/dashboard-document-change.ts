import { businessCalendarLink } from './business-calendar'
import { resolveDashboardLevels, type DashboardLevel } from './dashboard-route'
import { taskCollectionPath } from './task-form'

/** A write names the documents it changes. The writer takes its response or reloads its own document. */
export interface DocumentChange {
  documents: readonly string[]
  writer?: symbol
  kind?: 'order'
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
  if (url.pathname.startsWith('/api/dashboard/message-templates/')) return JSON.stringify([url.pathname, query.get('org')])
  if (url.pathname === '/api/dashboard/message-templates' || url.pathname === '/api/dashboard/scheduled-guest-messages') {
    const page = query.get('path')
    if (page) return JSON.stringify([url.pathname, new URL(page, base).pathname])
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
      || Boolean(organizationId && target.pathname.startsWith(`/api/organizations/${encodeURIComponent(organizationId)}/`))
    return target.pathname.startsWith('/api/account/') || target.searchParams.get('scope') === 'account'
  }
  if (scope.assignmentOrganizationId && target.pathname === taskCollectionPath(scope.assignmentOrganizationId) + '/form') return true
  if (scope.assignmentOrg && target.searchParams.get('org') === scope.assignmentOrg &&
    (target.pathname === '/api/dashboard/catalog' && (view === 'team' || view === 'team-conversation' || view === 'tasks' || view === 'product_create' || view === 'stay_setup'
      || view === 'listing' && /^(team|host|booking|availability|setup)(\/|$)/.test(target.searchParams.get('screen') ?? ''))
      || target.pathname === '/api/dashboard/sessions/form')) return true
  if (target.pathname === calendarEndpoint && target.searchParams.get('view') === 'screen' && target.searchParams.has('path')) {
    const calendar = new URL(target.searchParams.get('path')!, base)
    const workspace = calendar.pathname.split('/')[2]
    const product = calendar.searchParams.get('product_id')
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
  const productId = view === 'listing' ? target.searchParams.get('product_id') : null
  const products = view === 'listing' || view === 'product_create' || view === 'stay_setup' || target.searchParams.get('owner') === 'booking'
  const team = level.org && (view === 'team' || target.pathname === '/api/dashboard/members/invitations')
  const location = view === 'locations'
  const template = target.pathname.startsWith('/api/dashboard/message-templates/')
  const website = view === 'website' || level.path.startsWith(root + '/website/')
  const review = view === 'content' && target.searchParams.get('leaf') === 'review'
  const payment = view === 'purchase' || view === 'payments' || target.searchParams.get('leaf') === 'refund-approval'
    || view === 'booking' && level.path.endsWith('/payment')
  const related = view === 'booking' || view === 'purchase' || level.path.includes('/calendar/sessions/') ? ['', '/calendar', '/messages']
    : view === 'tasks' ? ['', '/tasks'] : change?.kind === 'order' ? ['', '/messages']
      : target.pathname.startsWith('/api/messages') ? ['/messages'] : products ? ['/products', '/products/menu'] : team ? ['/team', ''] : []
  if (location) related.push('/locations', '/calendar', '/products', '/products/menu', '/website')
  if (website) related.push('/website')
  if (level.path === root + '/website' || level.path === root + '/website/preferences/status')
    related.push('/website/preferences', '/website/preferences/status')
  if (review) related.push('/website/reviews')
  if (template) {
    if (target.searchParams.get('kind') === 'quick_reply') related.push('/messages/quick-replies')
    else related.push('/messages/automatic', '/messages/scheduled')
  }
  if (payment) related.push('', '/earnings', '/earnings/transactions', '/earnings/refunds', '/earnings/performance', '/earnings/booking-value', '/payments')
  for (const suffix of related) {
    const index = resolveDashboardLevels(root + suffix).at(-1)
    if (index) paths.push(index.documentPath)
  }
  if (level.org && productId) paths.push(businessCalendarLink(level.org, { product_id: productId }).document.endpoint)
  // A nights panel refreshes only its selected dates in the grid.
  return { documents: [...new Set(level.aside ? paths.filter(path => !path.startsWith('/api/dashboard/bookings/calendar?')) : paths)],
    ...(team ? { assignmentOrg: level.org!, assignmentOrganizationId: organizationId ?? undefined } : {}) }
}

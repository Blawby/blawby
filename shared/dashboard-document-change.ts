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

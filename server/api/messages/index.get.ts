import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse, cloudflareEnv } from '~/server/utils/api-response'
import { getAuthSession, dashboardSessionUserQuery, type DashboardAuthRead } from '~/server/utils/auth'
import { BATCH_VIEWER, withViewer } from '~/server/utils/member-access'
import { executeBatch, type BatchQuery } from '~/server/db'
import { prepareUnreadMailboxes, prepareWorkspaceUnreadRead } from '~/server/domain/guest-threads/repository'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'

export default defineHandler(async event => {
  const { organization_id: organizationId, ...filters } = getQuery(event)
  if (filters.view === 'screen') {
    if (organizationId !== undefined) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose the workspace by its published screen link' })
    const { readInboxScreen } = await import('~/server/utils/inbox-screen')
    return jsonResponse(finalizeRequestMetrics(event, 'messages-screen', await readInboxScreen(event, filters)), { headers: { 'cache-control': 'private, no-store' } })
  }
  if (organizationId !== undefined && (typeof organizationId !== 'string' || !organizationId.trim())) {
    throw new HTTPError({ statusCode: 400, message: 'Invalid workspace', data: { code: 'INVALID_ORGANIZATION', field: 'organization_id' } })
  }
  if (filters.view === 'unread') {
    if (Object.keys(filters).some(key => key !== 'view')) throw new HTTPError({ statusCode: 400, message: 'Remove the extra filters to see unread badges', data: { code: 'INVALID_QUERY', field: 'view' } })
    const env = cloudflareEnv(event)
    const plan = organizationId === undefined
      ? prepareUnreadMailboxes()
      : prepareWorkspaceUnreadRead(organizationId, { sql: BATCH_VIEWER.user })
    const queries = (user: BatchQuery) => plan.queries.map(query => withViewer({ query: `SELECT (${user.query}) AS user_id`, params: user.params }, query))
    const document: DashboardAuthRead = { queries: token => queries(dashboardSessionUserQuery(token)) }
    const session = await getAuthSession(event, env, { document, authoritative: organizationId !== undefined })
    if (!session?.user.id) throw new HTTPError({ statusCode: 401, message: 'Sign in to read unread badges', data: { code: 'UNAUTHORIZED', field: 'session' } })
    const rows = document.results ?? await executeBatch(env.DB, queries({ query: '?', params: [session.user.id] }), { operation: 'Read unread mailboxes' })
    return jsonResponse(finalizeRequestMetrics(event, 'unread-mailboxes', plan.read(rows)), { headers: { 'cache-control': 'private, no-store' } })
  }
  const { loadConversationList, parseGuestThreadListQuery } = await import('~/server/utils/dashboard-guest-threads')
  const query = parseGuestThreadListQuery(filters)
  if (organizationId === undefined && query.locationId) throw new HTTPError({ statusCode: 400, message: 'A location filter requires a workspace', data: { code: 'INVALID_GUEST_THREAD_FILTER', field: 'location_id' } })
  const payload = await loadConversationList(event, organizationId ?? null, query)
  return jsonResponse(finalizeRequestMetrics(event, 'messages-list', payload))
})

import { listingAccessGrantsQuery, listingAccessGrantsFromRows } from '~/server/domain/listing-access'
import { HTTPError, type H3Event } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { resolveConversationAccess } from '~/server/domain/conversations'
import { dashboardSessionUserQuery, type CloudflareEnv, type DashboardAuthRead } from '~/server/utils/auth'
import { BATCH_VIEWER, withViewer } from '~/server/utils/member-access'
import { cloudflareEnv } from './api-response'
import { getDashboardSession } from './dashboard-context'
import { organizationSession, requireOrganizationPrincipal } from './location-access'
import { executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'

/** The reader of a conversation, from the request's one session read: a dashboard page reads it once for every document it draws. */
export async function messageSession(event: H3Event, document?: DashboardAuthRead) {
  const env = cloudflareEnv(event)
  const session = await getDashboardSession(event, env, document)
  if (!session) throw new HTTPError({ statusCode: 401, message: 'Sign in to use Messages', data: { code: 'UNAUTHORIZED', field: 'session' } })
  return { env, db: env.DB, user: session.user }
}

type MessageRead<T> = { queries: BatchQuery[]; read(db: DbClient, env: CloudflareEnv, rows: D1Result[], userId: string): T }

/** Read Messages beside Better Auth's session lookup, or by the authenticated user when the session is already available. */
export async function messageBatch<T>(event: H3Event, operation: string, prepare: (viewer: string) => MessageRead<T>, workspace = false) {
  const queries = (plan: MessageRead<T>, user: BatchQuery) => plan.queries.map(statement =>
    withViewer({ query: `SELECT ${user.query} AS user_id`, params: user.params }, statement))
  let plan: MessageRead<T> | undefined
  let refused: { error: unknown } | undefined
  const document: DashboardAuthRead = {
    queries(token) {
      try {
        plan = prepare(BATCH_VIEWER.user)
      } catch (error) {
        // Report request errors after sign-in, outside Better Auth's session lookup.
        refused = { error }
        return []
      }
      return queries(plan, dashboardSessionUserQuery(token))
    },
  }
  const reader = workspace ? await organizationSession(event, document) : await messageSession(event, document)
  const { db, env } = reader
  const user = 'session' in reader ? reader.session.user : reader.user
  return async () => {
    if (refused) throw refused.error
    plan ??= prepare(BATCH_VIEWER.user)
    const rows = document.results ?? await executeBatch(db, queries(plan, { query: '?', params: [user.id] }), { operation })
    return plan.read(db, env, rows, user.id)
  }
}

export async function conversationRequest(event: H3Event) {
  const request = await messageSession(event)
  return { ...request, ...await resolveConversationAccess(request.db, request.user.id, conversationIdParam(event)) }
}

export function conversationIdParam(event: H3Event): string {
  // h3 hands route params over still percent-encoded; an id such as "v27-stay-conversation:<uuid>" arrives as "%3A".
  const id = getRouterParam(event, 'conversation_id', { decode: true })
  if (!id) throw new HTTPError({ statusCode: 400, message: 'A conversation is required', data: { code: 'VALIDATION_ERROR', field: 'conversation_id' } })
  return id
}

export async function listingAccessContext(event: H3Event) {
  const organizationId = getQuery(event).organization_id
  const listingId = getRouterParam(event, 'listing_id', { decode: true })
  if (typeof organizationId !== 'string' || !organizationId || !listingId) {
    throw new HTTPError({ statusCode: 400, message: 'A listing and workspace are required', data: { code: 'INVALID_LISTING', field: 'listing_id' } })
  }
  const context = await requireOrganizationPrincipal(event, organizationId)
  if (!context.principal.role.split(',').includes('owner')) {
    throw new HTTPError({ statusCode: 403, message: 'Only a workspace owner can manage listing access', data: { code: 'FORBIDDEN', field: 'listing_id' } })
  }
  if (!await queryFirst(context.db, "SELECT 1 FROM products WHERE organization_id = ? AND id = ? AND kind IN ('stay', 'table', 'service', 'experience')", [organizationId, listingId])) {
    throw new HTTPError({ statusCode: 404, message: 'Listing not found', data: { code: 'LISTING_NOT_FOUND', field: 'listing_id' } })
  }
  const query = listingAccessGrantsQuery(organizationId, listingId)
  const grants = async () => listingAccessGrantsFromRows(await queryAll(context.db, query.query, query.params))
  return { ...context, listingId, grants }
}

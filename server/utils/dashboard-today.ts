import { applicationLocale } from '~/server/utils/localization'
import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { cloudflareEnv } from '~/server/utils/api-response'
import { staffAccessWritesEnabled } from '~/server/domain/listing-access'
import { parseTaskListQuery } from '~/server/domain/tasks'
import { prepareToday, prepareTodayTaskDocument } from '~/server/domain/today'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'
import { dashboardOrgQueryParam, getDashboardSession } from '~/server/utils/dashboard-context'
import { oncePerRequest } from '~/server/utils/request-scope'
import { executeBatch, type BatchQuery } from '~/server/db'
import { membershipBySlugQuery } from '~/server/utils/member-access'
import { dashboardSessionUserQuery, type DashboardAuthRead } from '~/server/utils/auth'
import { TODAY_CATEGORY_LABELS, type TodayCategory } from '~/shared/dashboard-today'
import { platformText } from '~/shared/platform-locales'
import type { TodayScreenResponse } from '~/shared/today-screen'

type TodayDocumentRead = { document: TodayScreenResponse | null }

function sessionDocument(document: TodayDocumentRead['document'], session_id: string) {
  return document && { ...document, session_id }
}

export function readDashboardTodayDocument(event: H3Event, orgSlug: string, preloaded?: { session_id: string; read: () => Promise<TodayDocumentRead> }) {
  return oncePerRequest(event, `dashboard-today:${orgSlug}:${applicationLocale(event)}`, async () => {
    const document = preloaded
      ? sessionDocument((await preloaded.read()).document, preloaded.session_id)
      : (await readDashboardToday(event, orgSlug, true)).document
    if (!document) throw new Error('The Today page has no screen document')
    return finalizeRequestMetrics(event, 'dashboard-today', document)
  })
}

export function prepareDashboardToday(
  slug: string,
  presentation: NonNullable<Parameters<typeof prepareToday>[0]['presentation']>, document: boolean,
) {
  const { env, event } = presentation
  const query = getQuery(event)
  const locale = applicationLocale(event)
  const range = query.range ?? 'today'
  const invalid = (field: string, label = 'cms.today'): never => {
    throw new HTTPError({ statusCode: 400, message: platformText(locale, 'cms.could_not_load_value_1', { value_1: platformText(locale, label) }),
      data: { code: 'INVALID_TODAY_QUERY', field } })
  }
  const now = new Date()
  const native = /^Bearer\s/i.test(event.req.headers.get('authorization') ?? '')
  const { category: requestedCategory, task_id: taskId, view } = query
  const tasksView = document && view === 'tasks'
  const tasksLabel = 'cms_metadata.notifications.tasks'
  let category: TodayCategory | undefined
  if (document) {
    const label = tasksView ? tasksLabel : range === 'upcoming' ? 'cms.upcoming' : 'cms.today'
    if (requestedCategory !== undefined) {
      if (typeof requestedCategory !== 'string' || !Object.hasOwn(TODAY_CATEGORY_LABELS, requestedCategory)) invalid('category', label)
      category = requestedCategory as TodayCategory
    }
    if (view !== undefined && !tasksView) invalid('view', label)
    if (taskId !== undefined && (typeof taskId !== 'string' || !taskId.trim())) invalid('task_id', tasksLabel)
  }
  if (tasksView) {
    if (range !== 'today' && range !== 'upcoming' && range !== 'history') return invalid('range', tasksLabel)
    for (const field of ['kind', 'q', 'location_id', 'status', 'assignee', 'after']) {
      if (query[field] !== undefined && typeof query[field] !== 'string') invalid(field, tasksLabel)
    }
    const list = parseTaskListQuery(query)
    return (membership: BatchQuery) => prepareTodayTaskDocument({ now, locale, env, event, native, membership },
      typeof taskId === 'string' ? { list, taskId } : { list })
  }
  if (range !== 'today' && range !== 'upcoming') {
    if (document) return invalid('range')
    throw new HTTPError({ statusCode: 400, message: 'range must be today or upcoming', data: { code: 'INVALID_TODAY_QUERY', field: 'range' } })
  }
  const base = { range, now, locale } as const
  if (document && typeof taskId === 'string') {
    return (membership: BatchQuery) => prepareTodayTaskDocument({ now, locale, env, event, native, membership }, { taskId, range, category })
  }
  // Installed TodayWork clients still use the bearer-authenticated legacy feed.
  const legacy = !document && native ? { env, event, query: parseTaskListQuery(query, { range }) } : undefined
  return (membership: BatchQuery) => prepareToday({ ...base, slug, category, presentation, document, membership,
    staffAccessWrites: staffAccessWritesEnabled(env), native: legacy })
}

/**
 * Today and Upcoming for the person looking, one list (server/domain/today.ts).
 * Read the membership by the route's slug and the rows for the cards in one batch.
 */
export async function readDashboardToday(event: H3Event, orgSlug?: string, renderPage = false) {
  const env = cloudflareEnv(event)
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization context is required. Use /dashboard/{orgSlug} routes.', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const query = getQuery(event)
  const document = renderPage || query.document === 'true'
  const presentation = { env, event, notificationOffers: true }
  const prepareRead = prepareDashboardToday(slug, presentation, document)
  const prepare = (user: string | BatchQuery) => prepareRead(membershipBySlugQuery(slug, user))
  let plan: ReturnType<typeof prepare> | undefined
  const auth: DashboardAuthRead = { queries(token) { plan = prepare(dashboardSessionUserQuery(token)); return plan.queries } }
  const session = await getDashboardSession(event, env, auth)
  if (!session?.user?.id) throw new HTTPError({ statusCode: 401, message: 'Authentication required', data: { code: 'UNAUTHORIZED', field: 'session' } })
  plan ??= prepare(session.user.id)
  presentation.notificationOffers = !session.session.impersonatedBy
  const today = await plan.read(auth.results ?? await executeBatch(env.DB, plan.queries, { operation: 'Read Today' }))
  return finalizeRequestMetrics(event, 'dashboard-today', { ...today, document: sessionDocument(today.document, session.session.id) })
}

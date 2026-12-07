import type { H3Event } from 'nitro/h3'
import { setHeader } from 'nitro/h3'
import { accountScreenView } from '~/shared/account-screen'
import { dashboardRedirect, resolveDashboardLevels, type DashboardLevel } from '~/shared/dashboard-route'
import type { DashboardFirstPaint } from '~/shared/dashboard-first-paint'
import { authorizePayments } from '~/server/domain/payments'
import { paymentTransactionDestination } from '~/server/domain/payments/earnings'
import { readAccountScreen, readAccountScreens } from '~/server/utils/account-screen'
import { readCalendarDocument } from '~/server/utils/business-calendar'
import { readAccountCalendar } from '~/server/utils/account-calendar'
import { readOrganizationListScreen } from '~/server/utils/organization-list-screen'
import { readInvitationScreen } from '~/server/utils/invitation-screen'
import { readDashboardMenu } from '~/server/utils/dashboard-menu'
import { readDashboardCatalogDocument } from '~/server/utils/dashboard-catalog'
import { getDashboardContext, readDashboardAccount, readDashboardSession } from '~/server/utils/dashboard-context'
import { loadDashboardContext } from '~/server/utils/dashboard-context-service'
import { readDashboardTodayDocument } from '~/server/utils/dashboard-today'
import { readInboxScreen } from '~/server/utils/inbox-screen'
import { applicationLocale } from '~/server/utils/localization'
import { finalizeRequestMetrics, timeRequestPhase } from '~/server/utils/request-metrics'
import { readThreadScreen } from '~/server/utils/thread-screen'
import { isRecord } from '~/server/utils/type-guards'
import { personalWorkspace } from '~/server/utils/workspace-description'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'

type DashboardContext = Awaited<ReturnType<typeof loadDashboardContext>>

/** How the server answers a dashboard URL: another address, no screen, or the first paint with the business's context. */
export type DashboardAnswer =
  | { redirect: string }
  | { notFound: true; context: DashboardContext | null }
  | { paint: DashboardFirstPaint; context: DashboardContext | null }

/**
 * A dashboard URL as the server answers it, in the request that serves its page: the business's context, the screen the address is answered by, and
 * the document of every pane the server reads (the account screens, Today, the inbox and its conversations, the catalog documents and the calendar
 * with its homes grid), followed through the rows its screens open on arrival. Every other document is read by the browser.
 */
export async function readDashboardAnswer(event: H3Event): Promise<DashboardAnswer> {
  const url = event.url.pathname + event.url.search
  const slug = dashboardOrganizationSlug(event.url.pathname)
  setHeader(event, 'cache-control', 'private, no-store')
  if (slug) {
    const redirect = dashboardRedirect(url)
    if (redirect) return { redirect }
    // A transaction is a record the business already has a screen for: the visit it paid for, or the purchase itself.
    const payment = /^\/dashboard\/[^/]+\/earnings\/transactions\/([^/]+)\/?$/.exec(event.url.pathname)
    if (payment) {
      const { db, organization, userId } = await getDashboardContext(event, { organizationSlug: slug })
      await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'read')
      return { redirect: (await paymentTransactionDestination(db, organization.id, organization.slug, decodeURIComponent(payment[1]!))).to }
    }
  }
  const context = slug ? await loadDashboardContext(event, { orgSlug: slug }) : null
  const resolve = (at: string) => resolveDashboardLevels(at, context?.organization.id)
  const levels = resolve(url)
  if (!levels.length) return { notFound: true, context }

  const segments = event.url.pathname.split('/')
  const accountViews = segments.flatMap((_, index) => {
    const view = accountScreenView(segments.slice(0, index + 1).join('/'))
    return view ? [view] : []
  })
  let accountScreens: ReturnType<typeof readAccountScreens> | undefined
  async function readLevel(level: DashboardLevel): Promise<unknown> {
    if (level.screen !== 'today' && level.screen !== 'layout' && level.screen !== 'catalog' && level.screen !== 'business_calendar') return undefined
    const target = new URL(level.documentPath, event.url.origin)
    const query = Object.fromEntries(target.searchParams)
    const conversation = /^\/api\/messages\/([^/]+)\/screen$/.exec(target.pathname)
    if (target.pathname === '/api/account/screen') {
      const view = Object.keys(query).every(key => key === 'path') ? accountScreenView(query.path!) : undefined
      if (!view) return undefined
      if (!accountViews.includes(view)) return readAccountScreen(event, view)
      accountScreens ??= readAccountScreens(event, accountViews)
      const document = (await accountScreens).get(view)!
      if (document.status === 'rejected') throw document.reason
      return document.value
    }
    if (target.pathname === '/api/messages' && query.view === 'screen') return readInboxScreen(event, query)
    if (target.pathname === '/api/account/agenda' && query.path !== undefined) return readAccountCalendar(event, query.path)
    if (target.pathname === '/api/account/organization-list') return readOrganizationListScreen(event)
    if (target.pathname === '/api/account/invitation' && query.id) return readInvitationScreen(event, query.id)
    if (conversation) return readThreadScreen(event, decodeURIComponent(conversation[1]!), new URLSearchParams(query))
    if (level.org === null) return undefined
    if (target.pathname === '/api/dashboard/menu' && query.view === 'screen') return (await readDashboardMenu(event, level.org, query.native === '1')).screen
    if (target.pathname === '/api/dashboard/today') return readDashboardTodayDocument(event, level.org)
    if (target.pathname === '/api/dashboard/catalog') return (await readDashboardCatalogDocument(event, level.org, query)).document
    if (target.pathname === '/api/dashboard/bookings/calendar') return readCalendarDocument(event, query)
    return undefined
  }

  const documents: Record<string, unknown> = {}
  const read = async (panes: DashboardLevel[]) => {
    const fresh = panes.filter(level => level.screen !== 'form' && !(level.documentPath in documents))
    // Each document's read is a phase of the request's timing, named by its endpoint.
    const values = await Promise.all(fresh.map(level => timeRequestPhase(event, `paint${new URL(level.documentPath, event.url.origin).pathname.replace(/^\/api|\/(screen)$/g, '').replace(/\W+/g, '_')}`, () => readLevel(level))))
    fresh.forEach((level, at) => { if (values[at] !== undefined) documents[level.documentPath] = values[at] })
  }
  const [session, account] = await Promise.all([readDashboardSession(event), readDashboardAccount(event), read(levels)])
  // Each screen that opens a row on arrival is followed, so the panes it opens are drawn from this read too: a record being made at every width,
  // an index's first row beside it on a desktop.
  const desktop = event.req.headers.get('sec-ch-ua-mobile') !== '?1'
  const opened: string[] = []
  let at = url
  let panes = levels.filter(level => level.screen !== 'form')
  for (let hop = 0; hop < 3 && panes.length; hop++) {
    const deepest = panes.at(-1)!
    const next = openedFrom(deepest, documents[deepest.documentPath], at, desktop)
    if (!next) break
    panes = resolve(next).filter(level => level.screen !== 'form')
    await read(panes)
    opened.push(next)
    at = next
  }
  const paint: DashboardFirstPaint = {
    url, opened, session, account: { name: account.name || account.email, image: account.image }, personal_workspace: personalWorkspace(applicationLocale(event)),
    documents,
  }
  return { paint: finalizeRequestMetrics(event, 'dashboard-first-paint', paint), context }
}

/** The row a screen opens on arrival, as the shell's panes open it. */
function openedFrom(level: DashboardLevel, document: unknown, at: string, desktop: boolean): string | undefined {
  if (!isRecord(document)) return undefined
  const head = level.screen === 'layout' && isRecord(document.screen) ? document.screen : document
  const query = new URL(at, 'https://dashboard.local').searchParams
  const chosen = query.has('editMode') || level.screen === 'layout' && (query.has('settings') || query.has('search'))
  const target = typeof head.create_open === 'string' ? head.create_open : desktop && !chosen && typeof head.auto_open === 'string' ? head.auto_open : undefined
  return target && target.split('?')[0] !== level.path ? target : undefined
}

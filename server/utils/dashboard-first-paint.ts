import type { H3Event } from 'nitro/h3'
import { setHeader } from 'nitro/h3'
import { accountScreenView } from '~/shared/account-screen'
import { dashboardRedirect, resolveDashboardLevels, type DashboardLevel } from '~/shared/dashboard-route'
import type { DashboardFirstPaint } from '~/shared/dashboard-first-paint'
import { authorizePayments } from '~/server/domain/payments'
import { paymentTransactionDestination } from '~/server/domain/payments/earnings'
import { readAccountScreen, readAccountScreens } from '~/server/utils/account-screen'
import { businessCalendarPane, readCalendarDocument } from '~/server/utils/business-calendar'
import { readAccountCalendar } from '~/server/utils/account-calendar'
import { readOrganizationListScreen } from '~/server/utils/organization-list-screen'
import { readInvitationScreen } from '~/server/utils/invitation-screen'
import { readDashboardMenu } from '~/server/utils/dashboard-menu'
import { catalogDocumentPane, readDashboardCatalogDocument } from '~/server/utils/dashboard-catalog'
import { getDashboardContext, readDashboardAccount, readDashboardSession, readMemberPane, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { loadDashboardContext } from '~/server/utils/dashboard-context-service'
import { readDashboardTodayDocument } from '~/server/utils/dashboard-today'
import { inboxScreenPane, readInboxScreen } from '~/server/utils/inbox-screen'
import { sessionScreenPane } from '~/server/utils/session-form-screen'
import { applicationLocale } from '~/server/utils/localization'
import { finalizeRequestMetrics, timeRequestPhase } from '~/server/utils/request-metrics'
import { readThreadScreen, threadScreenPane } from '~/server/utils/thread-screen'
import { isRecord } from '~/server/utils/type-guards'
import { personalWorkspace } from '~/server/utils/workspace-description'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'
import { executeBatch } from '~/server/db'
import { cloudflareEnv } from '~/server/utils/api-response'
import { prepareAccountWorkspaces } from '~/server/utils/account-workspaces'
import { withViewer } from '~/server/utils/member-access'
import { prepareUnreadMailboxes } from '~/server/domain/guest-threads/repository'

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
    const painted = paintedPanes(event)
    const kept = painted.get(level.documentPath)
    if (kept) {
      painted.delete(level.documentPath)
      return kept()
    }
    const pane = memberPaneOf(event, level)
    if (pane) return readMemberPane(event, pane, level.documentPath)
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
  const [session, account, , accountShell] = await Promise.all([readDashboardSession(event), readDashboardAccount(event), read(levels),
    slug ? undefined : readDashboardSession(event).then(reader => readAccountShell(event, reader.user.id))])
  // Each screen that opens a row on arrival is followed, so the panes it opens are drawn from this read too: a record being made at every width,
  // an index's first row beside it on a desktop.
  const desktop = desktopRequest(event)
  const opened: string[] = []
  const preload: string[] = []
  let at = url
  let panes = levels.filter(level => level.screen !== 'form')
  for (let hop = 0; hop < 3 && panes.length; hop++) {
    const deepest = panes.at(-1)!
    const next = openedFrom(deepest, documents[deepest.documentPath], at, desktop)
    if (!next) break
    panes = resolve(next).filter(level => level.screen !== 'form')
    // A pane whose opened row the batch left out has the browser read that row, which starts from the page's preload. The row is still one
    // the page arrives at, so the documents read for the panes beside it stay theirs.
    if (preloaded(event).has(deepest.documentPath)) {
      preload.push(...panes.filter(level => !(level.documentPath in documents)).map(level => level.documentPath))
      opened.push(next)
      break
    }
    await read(panes)
    opened.push(next)
    at = next
  }
  const paint: DashboardFirstPaint = {
    url, opened, session, account: { name: account.name || account.email, image: account.image }, personal_workspace: personalWorkspace(applicationLocale(event)),
    documents, ...preload.length && { preload }, ...accountShell && { account_shell: accountShell },
  }
  return { paint: finalizeRequestMetrics(event, 'dashboard-first-paint', paint), context }
}

/** Whether the request is from a wide screen, as the panes open rows beside them. */
const desktopRequest = (event: H3Event) => event.req.headers.get('sec-ch-ua-mobile') !== '?1'

/** A workspace pane whose statements the dashboard page's batch can carry: the inbox, the calendar, website settings and a scheduled time's form. */
function memberPaneOf(event: H3Event, level: DashboardLevel): MemberPane | undefined {
  if (level.org === null) return undefined
  const target = new URL(level.documentPath, event.url.origin)
  const query = Object.fromEntries(target.searchParams)
  if (target.pathname === '/api/messages' && query.view === 'screen') return inboxScreenPane(event, query)
  const conversation = /^\/api\/messages\/([^/]+)\/screen$/.exec(target.pathname)
  if (conversation) return threadScreenPane(event, level.org, decodeURIComponent(conversation[1]!), target.searchParams)
  if (target.pathname === '/api/dashboard/bookings/calendar' && query.view === 'screen') return businessCalendarPane(event, query.path, query.org)
  if (target.pathname === '/api/dashboard/catalog') return catalogDocumentPane(event, level.org, query)
  if (target.pathname === '/api/dashboard/sessions/form') return sessionScreenPane(event, query)
  return undefined
}

const PAINTED_PANES = '__dashboardPaintedPanes'
const paintedPanes = (event: H3Event) => (event.context[PAINTED_PANES] ??= new Map<string, () => Promise<unknown>>()) as Map<string, () => Promise<unknown>>
const PRELOADED = '__dashboardPreloaded'
/** The painted panes whose opened row the page preloads instead of reading (`MemberPane.preloadsOpened`), by document path. */
const preloaded = (event: H3Event) => (event.context[PRELOADED] ??= new Set<string>()) as Set<string>

/**
 * The panes of a dashboard URL whose statements the page's batch carries, and how each keeps its rows: first paint draws the pane from them
 * instead of reading it again.
 */
export function prepareDashboardPanes(event: H3Event, slug: string, url: string) {
  const panesAt = (at: string) => resolveDashboardLevels(at, null).flatMap(level => {
    const pane = level.screen === 'form' ? undefined : memberPaneOf(event, level)
    return pane && pane.slug === slug ? [{ level, pane }] : []
  })
  const panes = panesAt(url)
  // What a screen opens beside it on a wide screen is read with it, as first paint follows it: the row's own panes when its path is known, else
  // the panes of the rows the screen's rows choose.
  const opens = desktopRequest(event) && !new URL(url, 'https://dashboard.local').searchParams.has('editMode') ? panes.at(-1)?.pane.opens : undefined
  if (typeof opens === 'string') panes.push(...panesAt(opens).filter(opened => !panes.some(pane => pane.level.documentPath === opened.level.documentPath)))
  const chosen: MemberPane[] = []
  for (let next = typeof opens === 'function' ? opens() : undefined; next; next = typeof next.opens === 'function' ? next.opens() : undefined) chosen.push(next)
  return {
    statements: [...panes.map(({ pane }) => pane), ...chosen].flatMap(pane => pane.statements),
    keep(resources: Omit<MemberResources, 'rows'>, rows: D1Result[]) {
      let at = 0
      const read = (pane: MemberPane) => {
        const own = rows.slice(at, at += pane.statements.length)
        return { pane, document: (path: string) => pane.read({ ...resources, rows: own }, path) }
      }
      type Kept = ReturnType<typeof read>
      const drawn = panes.map(({ level, pane }) => ({ level, kept: read(pane) }))
      const following = chosen.map(read)
      // A chosen pane is drawn at the level its screen's document opens, once that document is read.
      const draw = (level: DashboardLevel, { pane, document }: Kept, at: string, next: Kept[]) => {
        if (pane.preloadsOpened) preloaded(event).add(level.documentPath)
        paintedPanes(event).set(level.documentPath, async () => {
          const value = await document(level.documentPath)
          const target = next.length ? openedFrom(level, value, at, true) : undefined
          const opened = target ? resolveDashboardLevels(target, null).at(-1) : undefined
          if (target && opened && opened.documentPath !== level.documentPath && opened.screen !== 'form') draw(opened, next[0]!, target, next.slice(1))
          return value
        })
      }
      drawn.forEach(({ level, kept }, index) => draw(level, kept, url, index === drawn.length - 1 ? following : []))
    },
  }
}

/**
 * What an account page's shell reads beside its documents, which a business's context carries for its own pages: the reader's workspaces and
 * which mailboxes have something unread. One batch, by the plans `/api/account/organizations` and `/api/messages?view=unread` read.
 */
async function readAccountShell(event: H3Event, userId: string): Promise<NonNullable<DashboardFirstPaint['account_shell']>> {
  const workspaces = prepareAccountWorkspaces(event, userId, { activeOnly: false, actions: false })
  const unread = prepareUnreadMailboxes()
  const unreadQueries = unread.queries.map(query => withViewer({ query: 'SELECT (?) AS user_id', params: [userId] }, query))
  const rows = await executeBatch(cloudflareEnv(event).DB, [...workspaces.queries, ...unreadQueries], { operation: 'Read the account shell' })
  const { organizations } = await workspaces.read(rows.slice(0, workspaces.queries.length))
  return { user_id: userId, workspaces: organizations.map(({ id, name, slug, image_url, workspace }) => ({ id, name, slug, image_url, workspace })),
    unread: unread.read(rows.slice(workspaces.queries.length)) }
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

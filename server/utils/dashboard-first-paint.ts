import type { H3Event } from 'nitro/h3'
import { setHeader } from 'nitro/h3'
import { accountScreenView } from '~/shared/account-screen'
import { selectedNightsEntryAddress } from '~/shared/business-calendar'
import { ACCOUNT_CONVERSATION_LEVEL_ID, CONVERSATION_LEVEL_ID, dashboardAutoOpens, dashboardRedirect, paintedLevels, resolveDashboardLevels, type DashboardLevel } from '~/shared/dashboard-route'
import { dashboardRefusalDetails, type DashboardFirstPaint, type DashboardNotFound, type DashboardRefusalDetails } from '~/shared/dashboard-first-paint'
import { authorizePayments } from '~/server/domain/payments'
import { paymentTransactionDestination } from '~/server/domain/payments/earnings'
import { accountScreenPane } from '~/server/utils/account-screen'
import { businessCalendarPane, readCalendarDocument } from '~/server/utils/business-calendar'
import { calendarSettingsPane } from '~/server/utils/dashboard-calendar-settings'
import { accountCalendarPane } from '~/server/utils/account-calendar'
import { accountTodayPane } from '~/server/utils/dashboard-agenda'
import { readInvitationScreen } from '~/server/utils/invitation-screen'
import { dashboardMenuPane } from '~/server/utils/dashboard-menu'
import { websiteCatalogPane } from '~/server/utils/content-screens'
import { catalogDocumentPane, readDashboardCatalogDocument } from '~/server/utils/dashboard-catalog'
import { desktopDashboardRequest, getDashboardContext, readAccountPane, readDashboardAccount, readDashboardSession, readMemberPane, type AccountPane, type AccountSession, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { loadDashboardContext } from '~/server/utils/dashboard-context-service'
import { readDashboardTodayDocument } from '~/server/utils/dashboard-today'
import { inboxScreenPane, readInboxScreen } from '~/server/utils/inbox-screen'
import { sessionScreenPane } from '~/server/utils/session-form-screen'
import { tasksListPane } from '~/server/utils/tasks-screen'
import { stayNightsPane } from '~/server/utils/stay-nights-screen'
import { placeDatesPane } from '~/server/utils/place-dates-screen'
import { applicationLocale } from '~/server/utils/localization'
import { cloudflareEnv } from '~/server/utils/api-response'
import { insightsPane } from '~/server/domain/insights'
import { finalizeRequestMetrics, timeRequestPhase } from '~/server/utils/request-metrics'
import { readThreadScreen, threadScreenPane } from '~/server/utils/thread-screen'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'
import { isRecord } from '~/server/utils/type-guards'
import { personalWorkspace } from '~/server/utils/workspace-description'
import { dashboardOrganizationSlug } from '~/utils/dashboard-path'
import type { BatchQuery } from '~/server/db'
import { HTTPError } from 'nitro'
import { buildLoginUrl } from '~/shared/auth/return-target'
import { bookingAccessPane } from '~/server/utils/dashboard-bookings'
import { prepareAccountWorkspaces } from '~/server/utils/account-workspaces'
import { withViewer } from '~/server/utils/member-access'
import { prepareUnreadMailboxes } from '~/server/domain/guest-threads/repository'
import { viewerTimeZone } from '~/server/utils/request-scope'

type DashboardContext = Awaited<ReturnType<typeof loadDashboardContext>>

/** How the server answers a dashboard URL: another address, no screen, or the first paint with the business's context. */
export type DashboardAnswer =
  | { redirect: string }
  | ({ notFound: DashboardNotFound; context: DashboardContext | null } & DashboardRefusalDetails)
  | { paint: DashboardFirstPaint; levels: readonly DashboardLevel[]; context: DashboardContext | null }

/** How many rows first paint follows a screen opening on arrival. */
const OPENING_HOPS = 3

/**
 * A dashboard URL as the server answers it, in the request that serves its page: the business's context, the screen the address is answered by, and
 * the document of every pane the server reads (the account screens, Today, the inbox and its conversations, the catalog documents and the calendar
 * with its homes grid), followed through the rows its screens open on arrival. Every other document is read by the browser.
 */
export async function readDashboardAnswer(event: H3Event): Promise<DashboardAnswer> {
  const url = selectedNightsEntryAddress(event.url.pathname + event.url.search)
  const slug = dashboardOrganizationSlug(event.url.pathname)
  setHeader(event, 'cache-control', 'private, no-store')
  let context: DashboardContext | null = null
  try {
    if (slug) {
      const redirect = dashboardRedirect(url)
      if (redirect) {
        await getDashboardContext(event, { organizationSlug: slug })
        return { redirect }
      }
      // A transaction is a record the business already has a screen for: the visit it paid for, or the purchase itself.
      const payment = /^\/dashboard\/[^/]+\/earnings\/transactions\/([^/]+)\/?$/.exec(event.url.pathname)
      if (payment) {
        const { db, organization, userId } = await getDashboardContext(event, { organizationSlug: slug })
        await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'read')
        return { redirect: (await paymentTransactionDestination(db, organization.id, organization.slug, decodeURIComponent(payment[1]!))).to }
      }
    }
    context = slug ? await loadDashboardContext(event, { orgSlug: slug }) : null
    const resolve = resolveDashboardLevels
    const levels = resolve(url)
    if (!levels.length) {
      await readDashboardSession(event)
      return { notFound: 'page', context }
    }

    async function readLevel(level: DashboardLevel): Promise<unknown> {
      const painted = paintedPanes(event)
      const kept = painted.get(level.documentPath)
      if (kept) {
        painted.delete(level.documentPath)
        return kept()
      }
      const pane = memberPaneOf(event, level)
      if (pane) return readMemberPane(event, pane, level.documentPath)
      const account = accountPaneOf(event, level)
      if (account) return readAccountPane(event, account)
      const target = new URL(level.documentPath, event.url.origin)
      const query = Object.fromEntries(target.searchParams)
      const conversation = /^\/api\/messages\/([^/]+)\/screen$/.exec(target.pathname)
      if (target.pathname === '/api/messages' && query.view === 'screen') return readInboxScreen(event, query)
      if (target.pathname === '/api/account/invitation' && query.id) return readInvitationScreen(event, query.id)
      if (conversation) return readThreadScreen(event, decodeURIComponent(conversation[1]!), new URLSearchParams(query))
      if (level.org === null) return undefined
      if (target.pathname === '/api/dashboard/today') return readDashboardTodayDocument(event, level.org)
      if (target.pathname === '/api/dashboard/catalog') return (await readDashboardCatalogDocument(event, level.org, query)).document
      if (target.pathname === '/api/dashboard/bookings/calendar') return readCalendarDocument(event, query)
      return undefined
    }

    const documents: Record<string, unknown> = {}
    const read = async (panes: DashboardLevel[]) => {
      const fresh = panes.filter(level => readsOnArrival(level) && !(level.documentPath in documents))
      // Each document's read is a phase of the request's timing, named by its endpoint.
      const values = await readTogether(fresh.map(level => timeRequestPhase(event, `paint${new URL(level.documentPath, event.url.origin).pathname.replace(/^\/api|\/(screen)$/g, '').replace(/\W+/g, '_')}`, () => readLevel(level))))
      fresh.forEach((level, at) => { if (values[at] !== undefined) documents[level.documentPath] = values[at] })
    }
    // Only the levels on screen at this width are drawn; a level stepped aside reads its own document once the shell mounts it.
    const desktop = desktopDashboardRequest(event)
    let panes = arrivalLevels(levels, desktop)
    const [session, account, , accountShell] = await Promise.all([readDashboardSession(event), readDashboardAccount(event), read(panes),
      slug ? undefined : readAccountShell(event)])
    const reservation = panes.findLast(level => level.org !== null && level.thirdPane)
    if (reservation) await readLevel(reservation)
    // Each screen that opens a row on arrival is followed, so the panes it opens are drawn from this read too: a record being made at every width,
    // an index's first row beside it on a desktop.
    const opened: string[] = []
    let at = url
    const lists = new Map<string, string>()
    for (let hop = 0; hop < OPENING_HOPS && panes.length; hop++) {
      const deepest = panes.at(-1)!
      const document = documents[deepest.documentPath]
      const direct = hop === 0 ? directConversationReservation(deepest, document, at) : undefined
      const next = direct ?? openedFrom(deepest, document, at, desktop)
      if (!next) break
      opened.push(next)
      // The request's mobile hint sizes the batch. The browser's viewport decides whether to open the reservation.
      if (direct && !desktop) break
      const thread = resolve(next).findLast(level => /\/api\/messages\/[^/]+\/screen/.test(level.documentPath))
      if (thread?.path !== deepest.path) lists.set(thread?.path ?? next.split('?')[0]!, deepest.documentPath)
      panes = paintedLevels(resolve(next, lists), desktop)
      await read(panes)
      at = next
    }
    const paint: DashboardFirstPaint = {
      url, opened, session, account: { name: account.name || account.email, image: account.image }, personal_workspace: personalWorkspace(applicationLocale(event)),
      documents, ...accountShell && { account_shell: accountShell },
    }
    return { paint: finalizeRequestMetrics(event, 'dashboard-first-paint', paint), levels, context }
  } catch (error) {
    if (!HTTPError.isError(error)) throw error
    if (error.status === 401) return { redirect: buildLoginUrl({ redirect: url }) }
    if (error.status !== 403 && error.status !== 404) throw error
    const data = isRecord(error.data) ? error.data : undefined
    return { notFound: data?.code === 'ORGANIZATION_NOT_FOUND' || slug && !context ? 'business' : 'page', context,
      ...dashboardRefusalDetails(data) }
  }
}

/** A workspace pane whose statements the dashboard page's batch can carry: the inbox, the calendar and its nights and dates forms, the catalog's screens and a scheduled time's form. */
function memberPaneOf(event: H3Event, level: DashboardLevel, opened?: DashboardLevel): MemberPane | undefined {
  if (level.org === null) return undefined
  if (level.thirdPane) {
    const bookingId = /\/reservation\/([^/]+)/.exec(level.path)?.[1]
    if (bookingId) return bookingAccessPane(event, level.org, decodeURIComponent(bookingId))
  }
  const target = new URL(level.documentPath, event.url.origin)
  const query = Object.fromEntries(target.searchParams)
  if (target.pathname === '/api/messages' && query.view === 'screen') return inboxScreenPane(event, query)
  const conversation = /^\/api\/messages\/([^/]+)\/screen$/.exec(target.pathname)
  if (conversation) return threadScreenPane(event, level.org, decodeURIComponent(conversation[1]!), target.searchParams)
  if (target.pathname === '/api/dashboard/bookings/calendar' && query.view === 'screen') return businessCalendarPane(event, query.path, query.org, query.pagination === 'grid')
  if (target.pathname === '/api/dashboard/bookings/calendar' && query.view === 'settings' && query.path) return calendarSettingsPane(event, query.path, query.org)
  if (target.pathname === '/api/dashboard/menu' && query.view === 'screen') {
    const menu = dashboardMenuPane(event, level.org, query.native === '1')
    return { ...menu, read: async resources => (await menu.read(resources)).screen }
  }
  if (target.pathname === '/api/dashboard/today' && query.view === 'tasks') return tasksListPane(event, level.org, query)
  if (target.pathname === '/api/dashboard/catalog') {
    // The detail beside Change shares its timed booking read. Staying on the detail itself still reads either kind.
    const timedBookingDetail = level.id === 'booking-details' && opened?.id === 'booking-change' && opened.path === `${level.path}/change`
    return catalogDocumentPane(event, level.org, query, websiteCatalogPane, 'page', timedBookingDetail)
  }
  if (target.pathname === '/api/dashboard/stay-homes/nights') return stayNightsPane(event, level.org, query)
  if (target.pathname === '/api/dashboard/places/dates') return placeDatesPane(event, level.org, query)
  if (target.pathname.startsWith('/api/dashboard/insights/')) return insightsPane(level.org, cloudflareEnv(event).DB, applicationLocale(event), target.pathname, target.searchParams)
  // A form that names no offering is refused by its own read, in its pane, not by the page around it.
  if (target.pathname === '/api/dashboard/sessions/form') return query.product_id ? sessionScreenPane(event, query) : undefined
  return undefined
}

const PAINTED_PANES = '__dashboardPaintedPanes'
const paintedPanes = (event: H3Event) => (event.context[PAINTED_PANES] ??= new Map<string, () => Promise<unknown>>()) as Map<string, () => Promise<unknown>>

/**
 * The panes of a dashboard URL whose statements the page's batch carries, and how each keeps its rows: first paint draws the pane from them
 * instead of reading it again.
 */
export function prepareDashboardPanes(event: H3Event, slug: string, address: string, user: string | BatchQuery) {
  const url = selectedNightsEntryAddress(address)
  const desktop = desktopDashboardRequest(event)
  const levels = resolveDashboardLevels(url)
  const visible = arrivalLevels(levels, desktop)
  // An account screen drawn over this workspace (its Menu's businesses) rides in the same batch, read for the page's reader.
  const accounts = visible.flatMap(level => {
    const pane = readsOnArrival(level) ? accountPaneOf(event, level) : undefined
    return pane ? [{ path: level.documentPath, pane, plan: pane.prepare(user) }] : []
  })
  const panesAt = (arrivals: DashboardLevel[]) => {
    const opened = arrivals.at(-1)
    return arrivals.flatMap(level => {
      const pane = readsOnArrival(level) || level.org !== null && level.thirdPane ? memberPaneOf(event, level, opened) : undefined
      return pane && pane.slug === slug ? [{ level, pane }] : []
    })
  }
  const panes = panesAt(visible)
  // What a screen opens beside it on a wide screen is read with it, as first paint follows it: the row's own panes when its path is known, else
  // the panes of the rows the screen's rows choose. Only the URL's deepest screen opens one, and only when first paint would follow its auto_open.
  const deepest = levels.at(-1)
  const last = panes.at(-1)
  const opens = desktop && deepest && last?.level.documentPath === deepest.documentPath && dashboardAutoOpens(deepest, url) ? last.pane.opens : undefined
  const opener = panes.length - 1
  const unread = (at: string) => panesAt(arrivalLevels(resolveDashboardLevels(at), desktop)).filter(opened => !panes.some(pane => pane.level.documentPath === opened.level.documentPath))
  if (typeof opens === 'string') panes.push(...unread(opens))
  // A row the screen's rows choose sits under the screen's own path, so the screens above it are this screen without the URL's query.
  if (typeof opens === 'function' && deepest && deepest.path !== url) panes.push(...unread(deepest.path))
  const chosen: MemberPane[] = []
  for (let next = typeof opens === 'function' ? opens() : undefined; next; next = typeof next.opens === 'function' ? next.opens() : undefined) chosen.push(next)
  // The catalog list is read in the page's batch, by its own level's query, when it is on screen: an editor takes the frame, so beside one it is not.
  const first = visible[0]
  const listed = first && new URL(first.documentPath, 'https://dashboard.local')
  const menu = levels.find(level => level.id === 'catalog-menu')
  const today = visible.find(level => level.org === slug && level.screen === 'today')
  return {
    today: today && new URL(today.documentPath, event.url.origin).searchParams,
    menu: menu && Object.fromEntries(new URL(menu.documentPath, event.url.origin).searchParams),
    list: listed?.pathname === '/api/dashboard/catalog' && !listed.searchParams.has('view') ? Object.fromEntries(listed.searchParams) : undefined,
    statements: [...panes.map(({ pane }) => pane), ...chosen].flatMap(pane => pane.statements),
    accountStatements: accounts.flatMap(({ plan }) => plan.queries),
    keep(resources: Omit<MemberResources, 'rows'>, rows: D1Result[], accountRows: D1Result[]) {
      let kept = 0
      for (const { path, pane, plan } of accounts) {
        const own = accountRows.slice(kept, kept += plan.queries.length)
        paintedPanes(event).set(path, () => resources.session.user.isAnonymous && !pane.anonymous ? Promise.reject(pane.refuse()) : plan.read(resources.session, own))
      }
      let at = 0
      const read = (pane: MemberPane) => {
        const own = rows.slice(at, at += pane.statements.length)
        return (path: string) => pane.read({ ...resources, rows: own }, path)
      }
      const drawn = panes.map(({ level, pane }) => ({ level, read: read(pane) }))
      const following = chosen.map(read)
      // A chosen pane is drawn at the level its screen's document opens, once that document is read.
      const draw = (level: DashboardLevel, document: (path: string) => Promise<unknown>, at: string, next: Array<(path: string) => Promise<unknown>>) => paintedPanes(event).set(level.documentPath, async () => {
        const value = await document(level.documentPath)
        // The rows a screen's rows choose are the ones its auto_open names: a create_open is the shell's own step, read by no chosen pane.
        const target = next.length ? openedFrom(level, value, at, true, true) : undefined
        const levels = target ? resolveDashboardLevels(target) : []
        const opened = levels.at(-1)?.beside ? levels.at(-2) : levels.at(-1)
        // A row in another workspace is read by its own workspace's pane, not by rows this batch read under this one.
        if (target && opened && opened.org === slug && opened.documentPath !== level.documentPath) draw(opened, next[0]!, target, next.slice(1))
        return value
      })
      drawn.forEach(({ level, read }, index) => draw(level, read, url, index === opener ? following : []))
    },
  }
}
/**
 * The documents of a page's screens, shallowest first. A screen that refuses what was asked for (403, 404) waits for the screens read with it, and the
 * deepest refusal is the page's: the screen the address names says what it cannot show, not the one beneath it. Any other failure, sign-in included,
 * is the page's at once.
 */
export async function readTogether(reads: Array<Promise<unknown>>): Promise<unknown[]> {
  const outcomes = await Promise.all(reads.map(read => read.then(value => ({ value }), (error: unknown) => {
    if (HTTPError.isError(error) && (error.status === 403 || error.status === 404)) return { refused: error }
    throw error
  })))
  const refused = outcomes.findLast(outcome => 'refused' in outcome)
  if (refused) throw refused.refused
  return outcomes.map(outcome => 'value' in outcome ? outcome.value : undefined)
}
const readsOnArrival = (level: DashboardLevel) => !(level.org !== null && level.thirdPane) && (level.screen === 'today' || level.screen === 'layout' || level.screen === 'catalog' || level.screen === 'business_calendar' || level.screen === 'insights' || level.id === 'account-agreement-sign-panel')

/** A screen of the reader's own account whose statements the account page's batch can carry: its settings, calendar, Today and businesses. */
function accountPaneOf(event: H3Event, level: DashboardLevel): AccountPane | undefined {
  const target = new URL(level.documentPath, event.url.origin)
  const query = Object.fromEntries(target.searchParams)
  if (target.pathname === '/api/account/screen') {
    const view = query.path === undefined ? undefined : accountScreenView(query.path)
    return view ? accountScreenPane(event, view, true, target.searchParams) : undefined
  }
  // The agenda is the reader's own days: it is drawn on arrival once the request names their zone (viewerTimeZone).
  if (target.pathname === '/api/account/agenda' && query.path !== undefined && viewerTimeZone(event)) return accountCalendarPane(event, query.path)
  if (target.pathname === '/api/account/today') return accountTodayPane(applicationLocale(event), query.range === 'upcoming' ? 'upcoming' : 'today', query.document === 'true')
  return undefined
}

/**
 * What an account page's shell reads beside its documents, which a business's context carries for its own pages: the reader's workspaces and
 * which mailboxes have something unread, by the plans `/api/account/organizations` and `/api/messages?view=unread` read.
 */
function accountShellPane(event: H3Event): AccountPane<NonNullable<DashboardFirstPaint['account_shell']>> {
  return { anonymous: true, refuse: () => new HTTPError({ statusCode: 401, message: 'Authentication required', data: { code: 'UNAUTHORIZED', field: 'session' } }),
    prepare(user) {
      const workspaces = prepareAccountWorkspaces(event, user, { activeOnly: false, actions: false })
      const unread = prepareUnreadMailboxes()
      const member = typeof user === 'string' ? { query: '?', params: [user] } : user
      const unreadQueries = unread.queries.map(query => withViewer({ query: `SELECT (${member.query}) AS user_id`, params: member.params }, query))
      return { queries: [...workspaces.queries, ...unreadQueries], async read(session, rows) {
        const { organizations } = await workspaces.read(rows.slice(0, workspaces.queries.length))
        return { user_id: session.user.id, workspaces: organizations.map(({ id, name, slug, image_url, has_today_work, workspace }) => ({ id, name, slug, image_url, has_today_work, workspace })),
          unread: unread.read(rows.slice(workspaces.queries.length)) }
      } }
    } }
}


/** The account shell's rows are kept beside the panes', under a key no document path takes. */
const ACCOUNT_SHELL = 'account_shell'

function readAccountShell(event: H3Event) {
  const kept = paintedPanes(event).get(ACCOUNT_SHELL) as (() => Promise<NonNullable<DashboardFirstPaint['account_shell']>>) | undefined
  if (!kept) return readAccountPane(event, accountShellPane(event))
  paintedPanes(event).delete(ACCOUNT_SHELL)
  return kept()
}

/**
 * The account page's one batch for a reader: its shell, the account panes its URL draws and the row its deepest screen opens beside it, each
 * statement sent once. `keep` hands first paint
 * each pane's rows, so it draws them instead of reading them again.
 */
export function prepareAccountPage(event: H3Event, url: string) {
  const desktop = desktopDashboardRequest(event)
  const panesAt = (at: string) => arrivalLevels(resolveDashboardLevels(at), desktop).flatMap(level => {
    const pane = readsOnArrival(level) ? accountPaneOf(event, level) : undefined
    return pane ? [{ path: level.documentPath, pane }] : []
  })
  const drawn = panesAt(url)
  // A deepest screen opens a row beside it only where first paint would follow its auto_open, as many hops as first paint follows.
  const opening = (at: string, last: string | undefined) => {
    const deepest = resolveDashboardLevels(at).at(-1)
    return Boolean(desktop && deepest && last === deepest.documentPath && dashboardAutoOpens(deepest, at))
  }
  const shell = accountShellPane(event)
  return (user: string | BatchQuery) => {
    const panes = [...drawn]
    const plans = [shell, ...panes.map(({ pane }) => pane)].map(pane => pane.prepare(user))
    let opens = opening(url, drawn.at(-1)?.path) ? plans.at(-1)!.opens : undefined
    for (let hop = 0; hop < OPENING_HOPS && opens; hop++) {
      const at = opens
      for (const opened of panesAt(at)) if (!panes.some(({ path }) => path === opened.path)) {
        panes.push(opened)
        plans.push(opened.pane.prepare(user))
      }
      opens = opening(at, panes.at(-1)?.path) ? plans.at(-1)!.opens : undefined
    }
    const queries: BatchQuery[] = []
    const sent = new Map<string, number>()
    const slots = plans.map(plan => plan.queries.map(statement => {
      const key = `${statement.query}\0${JSON.stringify(statement.params ?? [])}`
      let slot = sent.get(key)
      if (slot === undefined) sent.set(key, slot = queries.push(statement) - 1)
      return slot
    }))
    return { queries, keep(session: AccountSession, rows: D1Result[]) {
      const own = (index: number) => slots[index]!.map(slot => rows[slot]!)
      paintedPanes(event).set(ACCOUNT_SHELL, () => plans[0]!.read(session, own(0)))
      panes.forEach(({ path, pane }, index) => paintedPanes(event).set(path, () => session.user.isAnonymous && !pane.anonymous
        ? Promise.reject(pane.refuse()) : plans[index + 1]!.read(session, own(index + 1))))
    } }
  }
}

function directConversationReservation(level: DashboardLevel, document: unknown, at: string) {
  const personal = level.id === ACCOUNT_CONVERSATION_LEVEL_ID
  if ((!personal && level.id !== CONVERSATION_LEVEL_ID) || !dashboardAutoOpens(level, at)) return undefined
  const address = new URL(at, 'https://dashboard.local')
  if (personal && address.searchParams.get('intent') === 'booking-change') return undefined
  const thread = (document as CatalogScreenDocument | undefined)?.thread
  if (!thread?.reservation_to || thread.page.conversation.kind !== 'guest') return undefined
  return thread.reservation_to + address.search
}

/** The row a screen opens on arrival, as the shell's panes open it; `autoOnly`, only the row its auto_open names. */
function openedFrom(level: DashboardLevel, document: unknown, at: string, desktop: boolean, autoOnly = false): string | undefined {
  if (!isRecord(document)) return undefined
  const head = level.screen === 'layout' && isRecord(document.screen) ? document.screen : document
  const target = !autoOnly && typeof head.create_open === 'string' ? head.create_open : desktop && dashboardAutoOpens(level, at) && typeof head.auto_open === 'string' ? head.auto_open : undefined
  return target && target.split('?')[0] !== level.path ? target : undefined
}

/** The shell reads reservation documents; first paint carries only their access check beside the conversation. */
function arrivalLevels(levels: DashboardLevel[], desktop: boolean) {
  const visible = paintedLevels(levels, desktop)
  return visible.flatMap(level => {
    if (!(level.org !== null && level.thirdPane)) return [level]
    const thread = levels.find(candidate => /\/api\/messages\/[^/]+\/screen/.test(candidate.documentPath))
    return thread && !visible.includes(thread) ? [thread, level] : [level]
  })
}

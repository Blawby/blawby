import { platformText } from '~/shared/platform-locales'
import { staffListingsQuery } from '~/server/domain/listing-access'
import { roleMatchesSql, workspaceCalendarRoles, workspaceManagementRoles } from '~/utils/organization-access'
import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import type { BatchQuery } from '~/server/db'
import { assertRoleAllows, roleAllows, BATCH_VIEWER, joinedMemberPrincipal, membershipBySlugQuery, withViewer } from '~/server/utils/member-access'
import { bookedRecordsInRange, type BookedRecordInRange } from '~/server/domain/product-bookings'
import { prepareTaskDetail, prepareTaskList, openWorkQuery, taskUpdatePath, taskAssignees, taskAssigneesQuery, taskClaimRoleChoices, taskListIdsQuery, taskViewer, type OpenWorkRow, type TaskListQuery, type TaskSection } from '~/server/domain/tasks'
import { GUEST_UNREACHABLE_MESSAGE } from '~/server/domain/guest-threads/operations'
import { bookingWelcomesQuery, bookingWelcomeViews, publishedFirstOfferingQuery, setupQueries, setupViews } from '~/server/domain/opportunities'
import { bookingDay } from '~/server/domain/requests'
import { groupMediaPlacements, mediaPlacementsQuery } from '~/server/utils/media-asset-manager'
import { ownerPicture } from '~/server/notifications/hero'
import { bookingConversationOrRecordPath, guestConversationPath } from '~/shared/messages-contract'
import { guestGroup, TODAY_CATEGORY_LABELS, UPCOMING_RESERVATION_DAYS, todayIcon, type BusinessToday, type TodayCategory, type TodayHeadingPart, type TodayItem, type TodayRange } from '~/shared/dashboard-today'
import { isChannelManagedStay, STAY_CHANNEL_LABELS } from '~/shared/bookings'
import { currencyFractionDigits, type CurrencyCode } from '~/shared/currencies'
import { bookingDues, PAYMENT_TASK_KIND, stayMoney, unpaidQuery, type UnpaidRow } from '~/server/domain/unpaid'
import { formatMinorAmount } from '~/shared/prices'
import { addLocalDays, formatCalendarDate, formatCalendarRange, formatTimestamp, localDateAt } from '~/utils/timezone'
import type { CloudflareEnv } from '~/server/utils/auth'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'
import { prepareStayHomesDocument } from '~/server/domain/stays'
import { createPreviewToken, PREVIEW_TOKEN_QUERY, PREVIEW_TOKEN_TTL_MS, previewSecretOf, PUBLIC_WEBSITE_QUERY } from '~/server/utils/preview-token'
import { isDemoOrganization } from '~/shared/demo'
import { notificationCategoryLabels } from '~/shared/notification-categories'
import { configuredNotificationPlatforms } from '~/server/utils/device-notifications'
import { turnoverBeforeSql } from '~/server/domain/turnover-checklists'
import { turnoverReadiness, type StoredTurnover } from '~/shared/turnover-checklist'
import { businessTodayScreen, workspaceAgendaDestination } from '~/server/utils/agenda-layout'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { taskDetailScreen } from '~/server/utils/task-detail-layout'
import { isTaskCountCategory, taskCountControls, taskCountDestination, tasksScreen } from '~/server/utils/tasks-screen'
import type { AgendaScreen } from '~/shared/today-screen'

/*
  Today and Upcoming for the person looking: the bookings they host in the
  range, the jobs they were put in charge of (or, for an owner or admin, that
  nobody is), a request waiting for their decision, a message that did not
  send and a change waiting on the business. One D1 round trip: the caller's
  membership by the route's slug, then every row, each statement scoped by
  that membership in SQL.
*/

/** A card as it is built: what it counts as, where it sorts, the bookings it stands for and the local day it is on. */
interface Card extends TodayItem { noun: TodayCategory | 'setup'; order: [number, string]; bookings: string[]; day: string }

type TodayReadInput = { range: TodayRange; now: Date; locale?: string; staffAccessWrites?: boolean;
  category?: TodayCategory;
  countList?: Pick<TaskListQuery, 'assignee' | 'q'>;
  presentation?: { env: CloudflareEnv; event: H3Event; notificationOffers?: boolean }; document?: boolean;
  native?: { env: CloudflareEnv; event: H3Event; query: TaskListQuery } }

function todayViewer(result: D1Result, locale?: string) {
  const viewer = result.results[0] as { organization_id: string; member_id: string; user_id: string; slug: string; vertical: string | null; role: string;
    organization_wide: number; status: string; onboarding_status: string; subdomain: string | null; public_url: string | null } | undefined
  if (!viewer) throw new HTTPError({ statusCode: 404, message: locale ? platformText(locale, 'cms.organization_not_found') : 'Organization not found',
    data: { code: 'ORGANIZATION_NOT_FOUND', field: 'org' } })
  return viewer
}

function tasksClient(context?: { env: CloudflareEnv; event: H3Event }) {
  const bearer = context && /^Bearer\s/i.test(context.event.req.headers.get('authorization') ?? '')
  return bearer
    ? { surface: 'native' as const, webOrigin: platformOrigin(context.env) }
    : { surface: 'compact' as const, search: context && getQuery(context.event).search === '1' }
}

export function prepareTodayTaskDocument(
  { membership, now, locale, env, event }: {
    membership: BatchQuery; now: Date; locale: string;
    env: CloudflareEnv; event: H3Event
  },
  selection: { list: TaskListQuery } | { taskId: string; list: TaskListQuery } | { taskId: string; range: TodayRange; category?: TodayCategory },
) {
  // The web Tasks route carries the live search input. A category on that
  // route keeps its Today card plan when the user searches or selects their work.
  const requestedCategory = 'list' in selection ? getQuery(event).category : undefined
  const count = 'list' in selection && selection.list.range !== 'history' && isTaskCountCategory(requestedCategory)
    && !selection.list.kind && !selection.list.status && !selection.list.location_id
    && (selection.list.assignee === 'all' || selection.list.assignee === 'me')
    ? { category: requestedCategory, list: { ...selection.list, range: selection.list.range } } : null
  if (count && !('taskId' in selection)) {
    return prepareToday({ membership, now, locale, range: count.list.range, category: count.category,
      countList: count.list, document: true, presentation: { env, event } })
  }
  const document = (queries: BatchQuery[], render: (
    rows: D1Result[], principal: ReturnType<typeof joinedMemberPrincipal>, slug: string,
  ) => Promise<AgendaScreen>) => ({
    queries: [membership, ...queries.map(query => withViewer(membership, query))],
    async read([viewerResult, ...rows]: D1Result[]) {
      const viewer = todayViewer(viewerResult!, locale)
      const principal = joinedMemberPrincipal({ userId: viewer.user_id, organizationId: viewer.organization_id,
        memberId: viewer.member_id, role: viewer.role }, { env, event })
      return { document: { screen: await render(rows, principal, viewer.slug) } }
    },
  })
  if ('taskId' in selection) {
    const detail = prepareTaskDetail(selection.taskId, now, locale)
    const client = tasksClient({ env, event })
    const search = client.surface === 'compact' && client.search
    return document(detail.queries, async (rows, principal, slug) => {
      const agenda = count ? taskCountDestination(slug, locale, count.category, { ...count.list, search }, undefined, search) : 'list' in selection
        ? workspaceAgendaDestination(slug, locale, selection.list.range, { ...selection.list, view: 'tasks', search })
        : workspaceAgendaDestination(slug, locale, selection.range, { category: selection.category, search })
      return taskDetailScreen(await detail.read(rows, principal), { agenda, slug, locale })
    })
  }
  const list = selection.list
  const tasks = prepareTaskList(list, now, locale)
  return document(tasks.queries, async (rows, principal, slug) => {
    const viewer = await taskViewer(principal)
    const { sections, next_cursor } = await tasks.read(rows, viewer)
    return tasksScreen({ slug, locale, list, viewer, sections, next_cursor, client: tasksClient({ env, event }) })
  })
}

export function prepareToday(input: TodayReadInput & ({ userId: string; slug: string } | { membership: BatchQuery; slug?: string })) {
  const { range, now, staffAccessWrites = true } = input
  const utcDay = now.toISOString().slice(0, 10)
  const from = utcDay, to = range === 'today' ? utcDay : addLocalDays(utcDay, UPCOMING_RESERVATION_DAYS + 1)
  const wideFrom = `${addLocalDays(from, -1)}T00:00:00.000Z`, wideTo = `${addLocalDays(to, 1)}T23:59:59.999Z`
  const membership = 'membership' in input ? input.membership : membershipBySlugQuery(input.slug, input.userId)
  const org = BATCH_VIEWER.organization
  const window = `(starts_at <= ? AND ends_at >= ?${range === 'today' ? " OR status = 'pending'" : ''})`
  // What only an owner or admin reads: a member's statements name no organization and read nothing.
  const managed = { sql: `CASE WHEN ${BATCH_VIEWER.organizationWide} = 1 THEN ${org} END` }
  const management = { sql: `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, workspaceManagementRoles)} THEN ${org} END` }
  const tasks = input.native ? prepareTaskList(input.native.query, now) : null
  const homes = prepareStayHomesDocument(null)
  const queries = [
    membership,
    withViewer(membership, bookedRecordsInRange(BATCH_VIEWER, { from, to, pending: range === 'today', includePayments: true })),
    withViewer(membership, openWorkQuery(BATCH_VIEWER, to, now.toISOString())),
    // What the bookings with a payment due today owe, for the people who manage the business.
    withViewer(membership, unpaidQuery(range === 'today' ? management : { sql: 'NULL' }, {
      sql: `SELECT subject_id FROM tasks WHERE organization_id = ${org} AND kind = '${PAYMENT_TASK_KIND}' AND status = 'open' AND due_at <= ?`, params: [wideTo] })),
    withViewer(membership, mediaPlacementsQuery({ organizationId: { sql: org }, ownerType: 'product', owners: {
      sql: `SELECT product_id FROM bookings WHERE organization_id = ${org} AND status <> 'cancelled' AND ${window}
        UNION SELECT product_id FROM tasks WHERE organization_id = ${org} AND status = 'open' AND product_id IS NOT NULL`, params: [wideTo, wideFrom] } })),
    withViewer(membership, mediaPlacementsQuery({ organizationId: { sql: org }, ownerType: 'business_location', owners: {
      sql: `SELECT location_id FROM bookings WHERE organization_id = ${org} AND location_id IS NOT NULL AND status <> 'cancelled' AND ${window}
        UNION SELECT location_id FROM tasks WHERE organization_id = ${org} AND status = 'open' AND kind = 'maintenance' AND product_id IS NULL`, params: [wideTo, wideFrom] } })),
    withViewer(membership, bookingWelcomesQuery(managed, { now })),
    // Whether each arriving stay's home is ready: the stored status of the turnover before it.
    withViewer(membership, { query: `SELECT b.id, ${turnoverBeforeSql('b')} AS turnover FROM bookings b
      WHERE b.organization_id = ${org} AND b.product_session_id IS NULL AND b.status = 'confirmed' AND b.starts_at <= ? AND b.ends_at >= ?`, params: [wideTo, wideFrom] }),
    ...(input.document
      ? (range === 'today' ? [withViewer(membership, publishedFirstOfferingQuery(management))] : [])
      : [
          ...setupQueries(management, { now }).map(query => withViewer(membership, query)),
          withViewer(membership, taskAssigneesQuery(managed)),
          ...(staffAccessWrites ? [withViewer(membership, staffListingsQuery(managed.sql, '(SELECT vertical FROM viewer)'))] : []),
        ]),
  ]
  const count = queries.length
  const search = input.document && input.countList?.q && isTaskCountCategory(input.category)
    ? taskListIdsQuery({ ...input.countList, range, status: 'open' }, now, input.locale ?? 'en')
    : null
  if (search) queries.push(withViewer(membership, search))
  const taskStart = queries.length
  queries.push(...[...(tasks?.queries ?? []), ...homes.queries].map(query => withViewer(membership, query)))
  return { queries, read: (results: D1Result[]) => presentToday(results.slice(0, count), input, {
    matchedTasks: search ? new Set((results[count]!.results as { id: string }[]).map(({ id }) => `task:${id}`)) : null,
    tasks: tasks ? (viewer: Awaited<ReturnType<typeof taskViewer>>) => tasks.read(results.slice(taskStart, taskStart + tasks.queries.length), viewer) : null,
    homes: homes.read(results.slice(taskStart + (tasks?.queries.length ?? 0))),
  }) }
}

async function presentToday(
  [viewerResult, recordResult, workResult, unpaidResult, productResult, locationResult, welcomeResult, readinessResult, ...supportingResults]: D1Result[],
  input: TodayReadInput,
  context: { tasks: ((viewer: Awaited<ReturnType<typeof taskViewer>>) => Promise<{ sections: TaskSection[] }>) | null;
    matchedTasks: Set<string> | null;
    homes: import('~/server/domain/stays').StayHome[] },
) {
  const { range, now, native, category, staffAccessWrites = true, locale = 'en' } = input
  const countCategory = input.document && isTaskCountCategory(category) ? category : null
  const presentation = input.presentation ?? native
  const client = tasksClient(presentation)
  const { assignee = 'all', q } = input.countList ?? {}
  const countList = { range, assignee, q, search: client.surface === 'compact' && client.search }
  const viewer = todayViewer(viewerResult!)
  await assertRoleAllows({ organizationId: viewer.organization_id, role: viewer.role, permissions: { task: ['read'] } })
  const manage = viewer.organization_wide === 1
  const administration = viewer.role.split(',').some(value => workspaceManagementRoles.some(role => role === value.trim()))
  const products = groupMediaPlacements(productResult!.results), locations = groupMediaPlacements(locationResult!.results)
  const picture = (ownerType: 'product' | 'business_location', id: string | null) => id === null ? null
    : ownerPicture(ownerType, (ownerType === 'product' ? products : locations).get(id) ?? [], [])?.imageUrl ?? null
  const welcomes = new Map(bookingWelcomeViews(welcomeResult!.results, { now, slug: viewer.slug, vertical: viewer.vertical, locale })
    .map(welcome => [welcome.conversation_id!, welcome] as const))

  const today = (timezone: string) => localDateAt(now, timezone)
  const shows = (day: string, timezone: string) => range === 'today' ? day === today(timezone) : day > today(timezone) && day <= addLocalDays(today(timezone), UPCOMING_RESERVATION_DAYS)
  const time = (instant: string, timezone: string) => formatTimestamp(instant, locale, timezone, { hour: 'numeric', minute: '2-digit' })
  const dayTime = (instant: string, timezone: string) => `${formatTimestamp(instant, locale, timezone, { weekday: 'short', month: 'short', day: 'numeric' })} · ${time(instant, timezone)}`
  const nights = (record: Pick<BookedRecordInRange, 'starts_at' | 'ends_at' | 'timezone'>) => formatCalendarRange(bookingDay(record.starts_at, record.timezone), bookingDay(record.ends_at, record.timezone), locale)
  const visitWhen = (instant: string, timezone: string) => range === 'today' ? time(instant, timezone) : dayTime(instant, timezone)
  const recordPath = (bookingId: string, conversationId: string | null, seated: number) => bookingConversationOrRecordPath(viewer.slug, bookingId, seated ? conversationId : null)
  const first = (name: string | null) => name?.trim().split(/\s+/)[0] || null
  // Who booked, in the business's word: a home's guests, a law firm's client or clients.
  const greeting = (record: BookedRecordInRange) => record.product_kind === 'service'
    ? record.party_size === 1 ? platformText(locale, 'cms_metadata.today.say_hello_to_your_client') : platformText(locale, 'cms_metadata.today.say_hello_to_your_clients')
    : record.party_size === 1 ? platformText(locale, 'cms_metadata.today.say_hello_to_your_guest') : platformText(locale, 'cms_metadata.today.say_hello_to_your_guests')


  const turnovers = new Map((readinessResult!.results as Array<{ id: string; turnover: string | null }>).map(row => [row.id, row.turnover === null ? null : JSON.parse(row.turnover) as StoredTurnover]))
  const cards: Card[] = []
  const byBooking = new Map<string, Card>()
  const byClass = new Map<string, { card: Card; party: number }>()
  const add = (input: Omit<Card, 'done' | 'destination'> & { done?: Card['done']; destination?: Card['destination'] }) => {
    const card: Card = { done: null, destination: null, ...input }
    cards.push(card)
    for (const id of card.bookings) byBooking.set(id, card)
    return card
  }

  for (const record of (recordResult!.results as BookedRecordInRange[])) {
    const zone = record.timezone
    const start = bookingDay(record.starts_at, zone), end = bookingDay(record.ends_at, zone)
    const guest = first(record.guest_name)
    const group = guestGroup(record.guest_name, record.party_size, locale)
    const Group = group.charAt(0).toUpperCase() + group.slice(1)
    const image = record.product_kind === 'table' ? picture('business_location', record.location_id) : picture('product', record.product_id)
    // A visit with no location is held online, as its booking reads it.
    const place = record.unit === 'nights' ? record.product_name : [record.product_kind === 'table' ? null : record.product_name, record.location_id === null ? platformText(locale, 'cms.online') : record.location_title].filter(Boolean).join(' · ') || null
    const payment = administration ? money(record, locale, now) : null
    const line = [place, payment].filter(Boolean).join(' · ') || null
    const to = recordPath(record.id, record.conversation_id, record.viewer_seated)
    const welcome = record.conversation_id ? welcomes.get(record.conversation_id) : undefined
    const opens = record.conversation_id && record.viewer_seated
    const named = !guest
      ? { title: platformText(locale, 'cms_metadata.today.open_the_reservation'), detail: record.owner === 'channel' ? platformText(locale, 'cms_metadata.today.no_guest_name_came_from_channel', { channel: STAY_CHANNEL_LABELS[record.channel] }) : platformText(locale, 'cms_metadata.today.no_guest_name_was_recorded') }
      : opens ? { title: greeting(record), detail: platformText(locale, 'cms_metadata.today.see_if_they_have_any_questions') } : { title: platformText(locale, 'cms_metadata.today.open_the_reservation'), detail: platformText(locale, 'cms_metadata.today.see_what_guest_booked', { guest }) }
    const action = welcome && opens ? { title: welcome.title, detail: welcome.detail } : named
    const base = { image_url: image, icon: todayIcon(record.product_kind), line, to, draft: welcome && opens ? welcome.message : null, bookings: [record.id], day: start }
    if (record.status === 'pending') {
      // A request waits for a decision whenever it is for; Today shows it until it is answered.
      if (range === 'today') add({ ...base, id: `booking:${record.id}`, noun: 'request', order: [1, record.starts_at], draft: null,
        when: record.unit === 'nights' ? nights(record) : dayTime(record.starts_at, zone), headline: platformText(locale, 'cms_metadata.today.group_wants_to_book', { group: Group }),
        action: { title: platformText(locale, 'cms_metadata.today.review_the_request'), detail: platformText(locale, 'cms_metadata.today.accept_or_decline') } })
      continue
    }
    if (record.unit === 'nights') {
      const timed = (value: string) => value.length > 10 ? time(value, zone) : nights(record)
      // Ready, Ready with a shortage, or Not cleaned yet: the turnover before this arrival as it is stored. From two hours out it is the card's action.
      const readiness = turnoverReadiness(turnovers.get(record.id) ?? null, record.starts_at, now, locale)
      const arriving = readiness ? { ...base, line: [place, readiness.label, payment].filter(Boolean).join(' · ') } : base
      const ready = readiness?.urgent ? { title: platformText(locale, 'cms_metadata.today.not_cleaned_yet'), detail: record.starts_at.length > 10 ? platformText(locale, 'cms_metadata.today.guests_arrive_at_time', { time: time(record.starts_at, zone) }) : platformText(locale, 'cms_metadata.today.guests_arrive_today') } : action
      // A stay unnamed by its channel is "a group of 2 from Airbnb"; one added by hand without a name, "a group of 2 you added".
      const who = guest ? group : record.owner === 'channel' ? platformText(locale, 'cms_metadata.today.group_from_channel', { group, channel: STAY_CHANNEL_LABELS[record.channel] }) : platformText(locale, 'cms_metadata.today.group_you_added', { group })
      const Who = who.charAt(0).toUpperCase() + who.slice(1)
      if (range === 'upcoming') {
        if (shows(start, zone)) add({ ...arriving, id: `booking:${record.id}`, noun: 'reservation', order: [0, record.starts_at], when: nights(record), headline: Who, action })
        continue
      }
      if (start === today(zone)) add({ ...arriving, id: `arrival:${record.id}`, noun: 'reservation', order: [0, record.starts_at], when: timed(record.starts_at), headline: platformText(locale, 'cms_metadata.today.group_checks_in', { group: Who }), action: ready })
      if (end === today(zone)) add({ ...base, day: end, id: `departure:${record.id}`, noun: 'reservation', order: [0, record.ends_at], when: timed(record.ends_at), headline: platformText(locale, 'cms_metadata.today.group_checks_out', { group: Who }), action: guest && opens ? { title: platformText(locale, 'cms_metadata.today.message_guest', { guest }), detail: platformText(locale, 'cms_metadata.today.see_if_they_have_any_questions') } : named })
      continue
    }
    if (!shows(start, zone)) continue
    if (record.product_kind === 'experience' && record.product_session_id) {
      // A class is one card for everyone booked into it.
      const held = byClass.get(record.product_session_id)
      if (held) {
        held.party += record.party_size
        held.card.bookings.push(record.id); byBooking.set(record.id, held.card)
        continue
      }
      // It opens the session's conversation, where the host writes once to everyone booked, as Airbnb's Message guests does.
      const thread = record.session_conversation_id ?? null
      const card = add({ ...base, id: `class:${record.product_session_id}`, noun: 'class', order: [0, record.starts_at], draft: null, when: visitWhen(record.starts_at, zone), headline: '',
        to: thread ? guestConversationPath(viewer.slug, thread)
          : `/dashboard/${encodeURIComponent(viewer.slug)}/calendar/sessions/${encodeURIComponent(record.product_session_id)}?${new URLSearchParams({ date: start, product_id: record.product_id })}`,
        destination: thread ? null : { native: 'session', title: platformText(locale, 'cms.edit_availability'), query: { product_id: record.product_id, product_session_id: record.product_session_id, date: start } },
        action: thread ? { title: platformText(locale, 'cms_metadata.today.message_guests'), detail: platformText(locale, 'cms_metadata.today.write_once_to_everyone_booked') } : { title: platformText(locale, 'cms_metadata.today.review_availability'), detail: platformText(locale, 'cms_metadata.today.see_this_scheduled_session') } })
      byClass.set(record.product_session_id, { card, party: record.party_size })
      continue
    }
    const service = record.product_kind === 'service'
    add({ ...base, id: `booking:${record.id}`, noun: service ? 'consultation' : 'reservation', order: [0, record.starts_at], when: visitWhen(record.starts_at, zone),
      headline: service ? guest && record.party_size > 1 ? platformText(locale, 'cms_metadata.today.group_consultation', { group: Group }) : guest ? platformText(locale, 'cms_metadata.today.guest_s_consultation', { guest }) : platformText(locale, 'cms_metadata.today.a_consultation') : guest && record.party_size === 1 ? platformText(locale, 'cms_metadata.today.guest_s_reservation', { guest }) : Group,
      action })
  }
  for (const [, held] of byClass) {
    const record = (recordResult!.results as BookedRecordInRange[]).find(row => row.id === held.card.bookings[0])!
    // A class is named by itself; its line is where and how many people are booked.
    held.card.headline = record.product_name
    held.card.line = [record.location_id === null ? platformText(locale, 'cms.online') : record.location_title, platformText(locale, 'cms_metadata.stay.value_guest_value_guests', { count: held.party, value: held.party })].filter(Boolean).join(' · ')
  }

  const payments = new Map<string, OpenWorkRow[]>()
  const cleaningAssignments = new Map<string, { label: string; homes: Array<{ id: string; label: string }> }>()
  const workRows = workResult!.results as OpenWorkRow[]
  for (const work of workRows) {
    if (work.kind === PAYMENT_TASK_KIND) {
      // One card for everything a booking has to pay, built below once every task is read.
      if (range === 'today' && administration && work.booking_id) payments.set(work.booking_id, [...payments.get(work.booking_id) ?? [], work])
      continue
    }
    const job = work.kind === 'turnover' || work.kind === 'maintenance'
    const bookingZone = work.booking_timezone ?? work.timezone
    const at = work.starts_at ?? work.due_at
    // An untimed job is on its booking's day: a clean on the checkout.
    const untimed = work.booking_ends_at
    const day = at ? localDateAt(new Date(at), work.timezone) : untimed ? bookingDay(untimed, bookingZone) : null
    const guest = first(work.guest_name)
    const group = work.party_size === null ? platformText(locale, 'cms_metadata.today.a_guest') : guestGroup(work.guest_name, work.party_size, locale)
    const to = work.booking_id ? recordPath(work.booking_id, work.guest_conversation_id, work.viewer_seated) : null
    if (work.kind === 'custom') {
      // A task someone added: the viewer's, or nobody's for an owner or admin; closed in one tap from its card.
      const available = !manage && work.claim_role !== null && work.assigned_member_id === null
      if (!(available || work.assigned_to_viewer || (work.assigned_member_id === null && manage))) continue
      if (day === null ? range !== 'today' : range === 'today' ? day > today(work.timezone) : !shows(day, work.timezone)) continue
      if (!work.title) throw new Error(`Task ${work.id} has no title`)
      add({ id: `task:${work.id}`, noun: input.document && work.dedupe_key.startsWith('airbnb_unlisted:') ? 'listing_issue' : 'task', order: [1, at ?? ''], bookings: [], day: day ?? today(work.timezone),
        when: at ? visitWhen(at, work.timezone) : null, image_url: picture('product', work.product_id), icon: 'i-lucide-list-checks', headline: work.title,
        line: available ? work.product_name : work.created_by_viewer ? platformText(locale, 'cms_metadata.today.added_by_you') : work.creator_name ? platformText(locale, 'cms_metadata.today.added_by_name', { name: first(work.creator_name)! }) : null,
        action: available ? { title: platformText(locale, 'cms_metadata.today.available_to_claim'), detail: '' } : { title: platformText(locale, 'cms_metadata.today.mark_as_done'), detail: work.notes ?? platformText(locale, 'cms_metadata.today.one_tap_when_it_s_finished') }, to: null, draft: null,
        ...(available ? { claim: { path: taskUpdatePath(viewer.organization_id, work.id), version: work.version, label: platformText(locale, 'cms_metadata.today.claim') } } : {}),
        done: available ? null : { path: `/api/organizations/${encodeURIComponent(viewer.organization_id)}/tasks/${encodeURIComponent(work.id)}/complete` } })
      continue
    }
    if (work.kind === 'order_fulfillment') {
      // A paid order is today's work from the moment it is paid until it is sent or collected, as Shopify lists unfulfilled orders; its conversation holds the order panel.
      if (range !== 'today' || !(work.assigned_to_viewer || manage)) continue
      if (work.order_number === null || !work.order_conversation_id) throw new Error(`Order task ${work.id} has no order`)
      const buyer = first(work.order_guest_name) ?? platformText(locale, 'cms_metadata.today.the_buyer')
      const dueDay = work.due_at ? localDateAt(new Date(work.due_at), work.timezone) : null
      const shipBy = dueDay === null ? null : dueDay < today(work.timezone) ? platformText(locale, 'cms_metadata.today.overdue_since_date', { date: formatCalendarDate(dueDay, locale, { weekday: 'short', month: 'short', day: 'numeric' }) }) : platformText(locale, 'cms_metadata.today.ship_by_date', { date: formatCalendarDate(dueDay, locale, { weekday: 'short', month: 'short', day: 'numeric' }) })
      const pickup = work.order_delivery_method === 'pickup'
      add({ id: `task:${work.id}`, noun: 'task', order: [1, work.due_at ?? ''], bookings: [], day: today(work.timezone),
        when: pickup ? platformText(locale, 'cms.pickup') : shipBy, image_url: null, icon: 'i-lucide-list-checks',
        // The place is said only where it matters: where a pickup is collected.
        headline: pickup ? platformText(locale, 'cms_metadata.today.order_number_for_pickup_by_buyer', { number: work.order_number, buyer }) : platformText(locale, 'cms_metadata.today.ship_order_number_to_buyer', { number: work.order_number, buyer }), line: pickup ? work.location_title : null,
        action: { title: platformText(locale, 'cms_metadata.today.open_order'), detail: pickup ? platformText(locale, 'cms_metadata.today.mark_as_collected_when_it_is_picked_up') : platformText(locale, 'cms_metadata.today.mark_as_shipped_with_its_tracking') },
        to: guestConversationPath(viewer.slug, work.order_conversation_id), draft: null })
      continue
    }
    if (work.kind === 'maintenance') {
      // A repair: its person's card, which they close in one tap, and every repair for the people who manage the business.
      if (!work.assigned_to_viewer && !manage) continue
      if (day === null ? range !== 'today' : range === 'today' ? day > today(work.timezone) : !shows(day, work.timezone)) continue
      if (!work.title) throw new Error(`Maintenance job ${work.id} has no title`)
      const formatCalendarDay = (date: string) => formatCalendarDate(date, locale, { weekday: 'short', month: 'short', day: 'numeric' })
      // The deadline is its due day, whichever day it starts.
      const dueDay = work.due_at ? localDateAt(new Date(work.due_at), work.timezone) : null
      const due = dueDay === null ? null : dueDay === today(work.timezone) ? platformText(locale, 'cms_metadata.today.due_today') : dueDay < today(work.timezone) ? platformText(locale, 'cms_metadata.today.overdue_since_date', { date: formatCalendarDay(dueDay) }) : platformText(locale, 'cms_metadata.today.due_date', { date: formatCalendarDay(dueDay) })
      const team = work.team_conversation_id
      add({ id: `task:${work.id}`, noun: 'task', order: [1, at ?? ''], bookings: [], day: day ?? today(work.timezone),
        when: [platformText(locale, 'cms_metadata.registry.maintenance_17ccfa'), due].filter(Boolean).join(' · '),
        image_url: work.product_id ? picture('product', work.product_id) : picture('business_location', work.location_id),
        icon: work.product_kind ? todayIcon(work.product_kind) : 'i-lucide-list-checks', headline: work.title, line: work.product_name ?? work.location_title,
        // The job's conversation is where its note and photos go; the card's strip closes it.
        action: work.assigned_to_viewer ? { title: platformText(locale, 'cms_metadata.today.mark_as_done'), detail: work.notes ?? platformText(locale, 'cms_metadata.today.add_a_note_and_photos_in_the_job_s_conversation') }
          : { title: platformText(locale, 'cms_metadata.today.name_has_it', { name: first(work.assignee_name) ?? platformText(locale, 'cms_metadata.today.a_teammate') }), detail: platformText(locale, 'cms_metadata.today.open_the_job') },
        to: team ? guestConversationPath(viewer.slug, team) : null, draft: null,
        done: work.assigned_to_viewer ? { path: `${taskUpdatePath(viewer.organization_id, work.id)}/complete` } : null })
      continue
    }
    if (!job) {
      // A message that did not send and a change waiting on the business are today's work.
      if (range !== 'today' || !work.booking_id || !to || !work.booking_starts_at || !work.booking_ends_at) continue
      const bookedWhen = work.booking_unit === 'nights' ? nights({ starts_at: work.booking_starts_at, ends_at: work.booking_ends_at, timezone: bookingZone }) : dayTime(work.booking_starts_at, bookingZone)
      const place = [work.product_kind === 'table' ? null : work.product_name, work.booking_unit === 'nights' ? null : work.location_id === null ? platformText(locale, 'cms.online') : work.location_title].filter(Boolean).join(' · ') || null
      const opens = Boolean(work.guest_conversation_id && work.viewer_seated)
      const image = work.product_kind === 'table' ? picture('business_location', work.location_id) : picture('product', work.product_id)
      if (work.kind === 'message_delivery') {
        if (!work.message_title) throw new Error(`Delivery task ${work.id} has no scheduled message`)
        // The scheduler uses this reason when there is no guest contact to send to.
        const missingEmail = input.document && work.unreachable_reason === GUEST_UNREACHABLE_MESSAGE
        let guestEditor = missingEmail && administration && work.booking_unit === 'nights'
          ? recordPath(work.booking_id, null, 0) + '/guest' : null
        if (guestEditor && countCategory) {
          // Keep view=tasks even when a search has been cleared.
          const { to } = taskCountDestination(viewer.slug, locale, countCategory, countList, undefined, input.countList !== undefined)
          guestEditor += new URL(to, 'https://blawby.internal').search
        }
        add({ id: `task:${work.id}`, noun: missingEmail ? 'task' : 'message', order: [1, work.booking_starts_at], bookings: [], day: today(work.timezone), when: bookedWhen, image_url: image, icon: todayIcon(work.product_kind), line: place, to: guestEditor ?? to, draft: null,
          headline: platformText(locale, missingEmail ? 'cms_metadata.today.message_guest' : 'cms_metadata.today.message_to_guest_didn_t_send',
            { message: work.message_title, guest: guest ?? platformText(locale, 'cms_metadata.today.the_guest') }), action: missingEmail
            ? { title: platformText(locale, guestEditor ? 'cms.email' : opens ? 'cms.open_conversation' : 'cms_metadata.today.open_booking'),
              detail: platformText(locale, 'cms.add_the_guest_s_email_to_message_them_from_blawby') }
            : work.unreachable_reason
            ? { title: opens ? platformText(locale, 'cms.open_conversation') : platformText(locale, 'cms_metadata.today.open_booking'), detail: work.unreachable_reason }
            : { title: platformText(locale, 'cms_metadata.today.send_it_yourself'), detail: opens ? platformText(locale, 'cms_metadata.today.open_guest_s_conversation', { guest: guest ?? platformText(locale, 'cms_metadata.today.the_guest') }) : platformText(locale, 'cms_metadata.today.open_the_reservation') } })
      } else {
        const Group = group.charAt(0).toUpperCase() + group.slice(1)
        add({ id: `task:${work.id}`, noun: 'change', order: [1, work.booking_starts_at], bookings: [], day: today(work.timezone), when: bookedWhen, image_url: image, icon: todayIcon(work.product_kind), line: place, to, draft: null,
          headline: work.product_kind === 'service' ? platformText(locale, 'cms_metadata.today.group_asked_to_change_their_consultation', { group: Group }) : work.booking_unit === 'nights' ? platformText(locale, 'cms_metadata.today.group_asked_to_change_their_stay', { group: Group }) : platformText(locale, 'cms_metadata.today.group_asked_to_change_their_booking', { group: Group }), action: { title: platformText(locale, 'cms_metadata.today.review_the_change'), detail: platformText(locale, 'cms_metadata.today.accept_or_decline') } })
      }
      continue
    }
    if (day === null || (range === 'today' ? day > today(work.timezone) : !shows(day, work.timezone))) continue
    // A job always has someone. Another person's clean is the action of its booking's card on that day ("Casey is cleaning");
    // the viewer's own job is its own card, which opens the job's conversation, where its Done is.
    const confirmed = work.accepted_member_id !== null && work.accepted_member_id === work.assigned_member_id
    const offered = work.kind === 'turnover' && work.claim_role !== null && !confirmed
    if (input.document && manage && shows(day, work.timezone) && range === 'today' && work.kind === 'turnover' && work.show_cleaning_assignment) {
      if (!work.product_name || !work.assignee_name || !work.assigned_member_id) throw new Error(`Turnover ${work.id} is missing its home or assignee`)
      const key = offered ? 'available' : work.assigned_member_id
      const assignment = cleaningAssignments.get(key) ?? {
        label: offered ? platformText(locale, 'cms_metadata.today.available_to_accept') : work.assignee_name,
        homes: [],
      }
      assignment.homes.push({ id: work.id, label: work.product_name })
      cleaningAssignments.set(key, assignment)
    }
    if (offered && work.can_claim) {
      add({ id: `task:${work.id}`, noun: 'clean', order: [0, at ?? untimed ?? ''], bookings: [], day,
        when: at ? visitWhen(at, work.timezone) : range === 'today' ? platformText(locale, 'cms.today') : formatTimestamp(`${day}T12:00:00.000Z`, locale, 'UTC', { weekday: 'short', month: 'short', day: 'numeric' }),
        image_url: picture('product', work.product_id), icon: todayIcon(work.product_kind), headline: platformText(locale, 'cms_metadata.today.clean_up_after_group', { group }), line: work.product_name,
        action: { title: platformText(locale, 'cms_metadata.today.available_to_accept'), detail: platformText(locale, 'cms_metadata.today.the_first_cleaner_to_accept_has_it') }, to: null, draft: null,
        claim: { path: taskUpdatePath(viewer.organization_id, work.id), version: work.version, label: platformText(locale, 'cms.accept') } })
      continue
    }
    if (!work.assigned_to_viewer) {
      const held = work.kind === 'turnover' && work.booking_id ? byBooking.get(work.booking_id) : undefined
      const cleaner = first(work.assignee_name) ?? platformText(locale, 'cms_metadata.today.a_teammate')
      if (held?.day === day) held.action = { title: offered ? platformText(locale, 'cms_metadata.today.available_to_accept') : confirmed ? platformText(locale, 'cms_metadata.today.cleaner_is_cleaning', { cleaner }) : platformText(locale, 'cms_metadata.today.cleaner_hasn_t_confirmed_yet', { cleaner }), detail: guest && work.viewer_seated ? platformText(locale, 'cms_metadata.today.message_guest', { guest }) : held.action.detail }
      continue
    }
    const headline = platformText(locale, 'cms_metadata.today.clean_up_after_group', { group })
    const team = work.team_conversation_id
    add({
      id: `task:${work.id}`, noun: 'clean', order: [0, at ?? untimed ?? ''], bookings: [], day,
      when: at ? visitWhen(at, work.timezone) : range === 'today' ? platformText(locale, 'cms.today') : formatTimestamp(`${day}T12:00:00.000Z`, locale, 'UTC', { weekday: 'short', month: 'short', day: 'numeric' }),
      image_url: picture('product', work.product_id), icon: todayIcon(work.product_kind), headline: headline.charAt(0).toUpperCase() + headline.slice(1),
      line: work.booking_unit === 'nights' ? work.product_name : work.location_id === null ? platformText(locale, 'cms.online') : work.location_title,
      // The host's own job has nobody to message: it opens the job, where its Done is.
      action: work.kind === 'turnover' && !confirmed && !manage ? { title: platformText(locale, 'cms_metadata.today.accept_or_hand_it_back'), detail: platformText(locale, 'cms_metadata.today.open_the_job_to_confirm_you_can_clean') }
        : manage ? { title: platformText(locale, 'cms_metadata.today.open_the_job'), detail: platformText(locale, 'cms_metadata.today.tap_done_when_it_s_finished') }
        : { title: platformText(locale, 'cms_metadata.today.message_the_host'), detail: range === 'today' ? platformText(locale, 'cms_metadata.today.send_photos_when_you_re_done') : platformText(locale, 'cms_metadata.today.ask_anything_before_the_day') },
      // The job's conversation is written with the job; a job read before it exists is not linked anywhere else.
      to: team ? guestConversationPath(viewer.slug, team) : null, draft: null,
    })
  }

  // Who has to pay: a booking whose rent, balance or deposit fell due on or before today, as its open tasks say,
  // in the amounts its stored payments leave owing. The writes that cancel a booking or settle a debt close its tasks.
  const owing = new Map((unpaidResult!.results as UnpaidRow[]).map(row => [row.id, row]))
  for (const [bookingId, tasks] of payments) {
    const work = tasks[0]!
    const row = owing.get(bookingId)
    const zone = row?.timezone ?? work.booking_timezone ?? work.timezone
    const guest = first(row?.guest_name ?? work.guest_name)
    const fallen = tasks.filter(task => task.due_at && localDateAt(new Date(task.due_at), zone) <= today(zone))
    const due = (row ? bookingDues(row, row, now) : []).filter(entry => fallen.some(task => task.dedupe_key === `payment:${bookingId}:${entry.key}`))
      .sort((left, right) => left.due_at.localeCompare(right.due_at))
    // A task whose debt the stored payments no longer show is out of date: its card says so, and the rest of Today stands.
    if (due.length < fallen.length) {
      add({ id: `unpaid:${bookingId}`, noun: 'payment', order: [1, fallen[0]!.due_at!], bookings: [], day: today(zone), when: null, image_url: null, icon: 'i-lucide-credit-card',
        headline: platformText(locale, 'cms_metadata.today.what_guest_owes_couldn_t_be_read', { guest: guest ?? platformText(locale, 'cms_metadata.today.this_booking') }), line: row?.product_name ?? work.product_name,
        action: { title: platformText(locale, 'cms_metadata.today.open_the_reservation'), detail: platformText(locale, 'cms_metadata.today.its_payments_changed_since_this_was_written_check_them_there') },
        to: recordPath(bookingId, work.guest_conversation_id, work.viewer_seated), draft: null })
      continue
    }
    if (!due.length || !row) continue
    if (!row.currency) throw new Error(`Booking ${bookingId} owes money and has no currency`)
    const oldest = due[0]!
    const late = oldest.due_on < today(zone)
    const debtor = guest ?? platformText(locale, 'cms_metadata.today.this_booking')
    const headline = oldest.reason === 'rent'
      ? late ? platformText(locale, 'cms_metadata.today.guest_s_rent_is_overdue', { guest: debtor }) : platformText(locale, 'cms_metadata.today.guest_s_rent_is_due_today', { guest: debtor })
      : oldest.reason === 'balance' ? platformText(locale, 'cms_metadata.today.guest_s_stay_balance_is_unpaid', { guest: debtor })
        : row.product_kind === 'service' ? platformText(locale, 'cms_metadata.today.guest_s_retainer_in_trust_hasn_t_been_received', { guest: debtor }) : platformText(locale, 'cms_metadata.today.guest_s_security_deposit_hasn_t_been_received', { guest: debtor })
    const total = due.reduce((sum, entry) => sum + entry.owed_minor, 0)
    const amount = formatMinorAmount(total, row.currency as CurrencyCode, locale, total % (10 ** currencyFractionDigits(row.currency)) === 0 ? 0 : undefined)
    const place = [row.product_name, row.unit === 'nights' ? null : row.location_id === null ? platformText(locale, 'cms.online') : row.location_title].filter(Boolean).join(' · ')
    const opens = Boolean(work.guest_conversation_id && work.viewer_seated)
    add({ id: `unpaid:${bookingId}`, noun: 'payment', order: [1, oldest.due_at], bookings: [], day: today(zone),
      when: late ? platformText(locale, 'cms_metadata.today.overdue_since_date', { date: formatCalendarDate(oldest.due_on, locale, { month: 'short', day: 'numeric' }) }) : platformText(locale, 'cms_metadata.today.due_today'),
      image_url: null, icon: 'i-lucide-credit-card', headline,
      line: [place, amount].filter(Boolean).join(' · '),
      action: opens && guest ? { title: platformText(locale, 'cms_metadata.today.message_guest', { guest }), detail: platformText(locale, 'cms_metadata.today.amount_to_collect', { amount }) } : { title: platformText(locale, 'cms_metadata.today.open_the_reservation'), detail: platformText(locale, 'cms_metadata.today.amount_to_collect', { amount }) },
      to: recordPath(bookingId, work.guest_conversation_id, work.viewer_seated), draft: null })
  }

  const quiet = cards.length === 0
  const [factResult, unpricedResult, improvementResult, assigneeResult, listingResult] = input.document ? [] : supportingResults
  const suggestions = input.document ? [] : setupViews(
    factResult!.results, unpricedResult!.results, quiet ? improvementResult!.results : [], { locale },
  )?.opportunities ?? []
  const connectedHome = context.homes.some(home => home.live && home.channel?.status === 'connected')
  const published = input.document && range === 'today' &&
    (supportingResults[0]!.results[0] as { published: number } | undefined)?.published === 1
  const publishedAndReady = viewer.status === 'active' && (viewer.vertical === 'agency' || published)
  const platforms = input.document && input.presentation?.notificationOffers ? configuredNotificationPlatforms(input.presentation.env) : null
  const notification = !category && platforms && (platforms.web || platforms.ios || platforms.android) && range === 'today' && !native?.query.kind && !native?.query.location_id
    && viewer.onboarding_status === 'active' && (viewer.status === 'active' || viewer.status === 'inactive')
    && (!administration || !quiet || connectedHome || publishedAndReady)
    ? {
        platforms,
        detail: !manage ? platformText(locale, 'cms_metadata.device_notifications.assigned')
          : viewer.vertical === 'agency' ? platformText(locale, 'cms_metadata.device_notifications.inquiry')
            : platformText(locale, 'cms_metadata.device_notifications.category', { category: notificationCategoryLabels(viewer.vertical ? [viewer.vertical] : [], locale).reservations_bookings.toLocaleLowerCase(locale) }),
      }
    : null
  const opportunities = (range === 'today' || quiet ? suggestions : []).filter(step => quiet || step.id.startsWith('payments.connect:') || step.id.startsWith('product.create:') || step.id.startsWith('product.readiness:')).slice(0, 3)
  for (const [index, step] of opportunities.entries()) {
    add({ id: step.id, noun: 'setup', order: [2, String(index).padStart(4, '0')], bookings: [], day: '', when: null, image_url: null, icon: step.icon,
      headline: step.title, line: null, action: { title: step.detail.replace(/\.$/, ''), detail: step.status_line }, to: step.path, destination: step.destination, draft: null })
  }

  cards.sort((a, b) => a.order[0] - b.order[0] || a.order[1].localeCompare(b.order[1]) || a.id.localeCompare(b.id))
  const categoryCards = category ? cards.filter(card => card.noun === category) : cards
  const selectedTasks = context.matchedTasks ?? (countCategory && assignee === 'me'
    ? new Set(workRows.filter(work => work.assigned_to_viewer).map(work => `task:${work.id}`))
    : null)
  const visibleCards = selectedTasks ? categoryCards.filter(card => selectedTasks.has(card.id)) : categoryCards
  const heading = agendaHeading(visibleCards, range, locale, category)
  const canUpdateOperations = await roleAllows({ organizationId: viewer.organization_id, role: viewer.role, permissions: { operations: ['update'] } })
  const response: BusinessToday = {
    title: heading.map(part => typeof part === 'string' ? part : part.label).join(''),
    cards: visibleCards.map(({ noun: _noun, order: _order, bookings: _bookings, day: _day, ...card }) => card),
    ...(!input.document && manage && staffAccessWrites ? { claim_options: {
      roles: taskClaimRoleChoices(viewer.vertical, locale),
      listings: listingResult!.results as NonNullable<BusinessToday['claim_options']>['listings'],
    } } : {}),
    assignees: input.document ? [] : taskAssignees(assigneeResult!.results, viewer.user_id, locale), resolved_at: now.toISOString(), website: null,
    home_context: { homes: context.homes, manage: canUpdateOperations },
    actions: {
      add_task: await roleAllows({ organizationId: viewer.organization_id, role: viewer.role, permissions: { task: ['create'] } }),
      add_stay: context.homes.length > 0 && canUpdateOperations,
    },
  }
  // Installed TodayWork clients still read task sections. Their canonical task plan shares this batch.
  const principal = native ? joinedMemberPrincipal({ userId: viewer.user_id, organizationId: viewer.organization_id,
    memberId: viewer.member_id, role: viewer.role }, native) : null
  const sections = context.tasks && principal ? (await context.tasks(await taskViewer(principal))).sections : null
  const privateSite = viewer.status === 'inactive'
  const mayPreview = input.document ? !category && cards.length === 0 && cleaningAssignments.size === 0 && (privateSite || viewer.status === 'active')
    : privateSite || viewer.status === 'active' && cards.every(card => card.noun === 'setup')
  let website: BusinessToday['website'] = null
  if (presentation && range === 'today' && !native?.query.kind && !native?.query.location_id && administration && viewer.onboarding_status === 'active'
    && mayPreview && !isDemoOrganization(viewer)) {
    if (!viewer.public_url) throw new HTTPError({ statusCode: 409, message: 'Configure the website address before opening its preview', data: { code: 'TODAY_WEBSITE_ADDRESS_REQUIRED', field: 'website.address' } })
    {
      const origin = tenantOrganizationOrigin({ platformDomain: presentation.env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '',
        freeOrganizationDomain: presentation.env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '', subdomain: viewer.subdomain ?? '',
        canonicalDomain: new URL(viewer.public_url).hostname })
      if (!origin) throw new HTTPError({ statusCode: 502, message: 'The website has no configured public origin', data: { code: 'INVALID_TODAY_WEBSITE', field: 'website.address' } })
      const address = `${origin}/`
      const preview = new URL(address)
      const secret = previewSecretOf(presentation.env)
      if (!secret) throw new HTTPError({ statusCode: 500, message: 'Website preview signing is unavailable', data: { code: 'TODAY_WEBSITE_PREVIEW_UNAVAILABLE', field: 'website.preview_url' } })
      preview.searchParams.set(PREVIEW_TOKEN_QUERY, await createPreviewToken(secret, viewer.organization_id, now.getTime() + PREVIEW_TOKEN_TTL_MS))
      website = {
        address, preview_url: preview.toString(), preview_label: platformText(locale, 'cms_metadata.today.website_preview'), status_label: privateSite ? platformText(locale, 'cms_metadata.today.private') : platformText(locale, 'cms.live'),
        action: privateSite
          ? { label: platformText(locale, 'cms_metadata.today.publish_website'), to: `/dashboard/${encodeURIComponent(viewer.slug)}/website?publish=1`, type: 'publish' }
          : { label: platformText(locale, 'cms_metadata.today.view_website'), to: address + PUBLIC_WEBSITE_QUERY, type: 'visit' },
      }
    }
  }
  const feed = { ...response, website }
  const taskControls = countCategory && {
    ...taskCountControls(viewer.slug, locale, countCategory, countList, viewer.member_id, client),
    detail: (taskId: string) => taskCountDestination(viewer.slug, locale, countCategory, countList, taskId, countList.search && input.countList !== undefined),
  }
  let homesFrom: string | undefined
  let calendarList: { month: string; kinds: string } | undefined
  let listingHomeIds: string[] | undefined
  if (input.document && category && visibleCards.length) {
    const homeIds = new Set(context.homes.map(home => home.product_id))
    if ((category === 'reservation' || category === 'consultation' || category === 'class' || category === 'request') &&
      viewer.role.split(',').some(role => workspaceCalendarRoles.some(allowed => allowed === role.trim()))) {
      const records = new Map((recordResult!.results as BookedRecordInRange[]).map(record => [record.id, record]))
      const kinds = new Set<'booking' | 'stay'>()
      let listDay: string | undefined
      for (const card of visibleCards) {
        for (const bookingId of card.bookings) {
          const record = records.get(bookingId)!
          if (record.unit === 'nights' && category === 'reservation' && homeIds.has(record.product_id)) {
            homesFrom ??= card.day
          } else {
            listDay ??= card.day
            kinds.add(record.unit === 'nights' ? 'stay' : 'booking')
          }
        }
      }
      if (listDay) calendarList = { month: listDay.slice(0, 7), kinds: [...kinds].join(',') }
    }
    if (category === 'listing_issue' && await roleAllows({ organizationId: viewer.organization_id, role: viewer.role, permissions: { products: ['read'] } })) {
      const taskIds = new Set(visibleCards.map(card => card.id))
      listingHomeIds = [...new Set((workResult!.results as OpenWorkRow[]).flatMap(work =>
        work.product_id && homeIds.has(work.product_id) && taskIds.has('task:' + work.id) ? [work.product_id] : []))]
    }
  }
  const document = input.document ? {
    screen: businessTodayScreen(
      viewer.organization_id, viewer.slug, range, feed, notification, locale,
      { category, heading, surface: client.surface, taskControls: taskControls ?? undefined, cleaningAssignments: category ? [] : [...cleaningAssignments.values()],
        categoryDestinations: { homesFrom, calendarList, listingHomeIds, canEditListing: listingHomeIds?.length === 1 && await roleAllows({ organizationId: viewer.organization_id, role: viewer.role, permissions: { products: ['update'] } }), paymentsToCollect: category === 'payment' && administration } },
    ),
  } : null
  return { ...feed, document,
    ...(sections ? { tasks: sections, opportunities: privateSite ? opportunities.slice(0, 3) : opportunities, opportunity_issues: [] } : {}),
  }
}

/**
 * "You have 2 reservations and 1 task", "You have 2 upcoming reservations",
 * "Nothing needs you today". Setup is not counted: a business with only setup
 * left reads "Finish setting up to take bookings".
 */
function agendaHeading(cards: Card[], range: TodayRange, locale: string, selected?: TodayCategory): TodayHeadingPart[] {
  const counts = new Map<TodayCategory, number>()
  for (const { noun } of cards) {
    if (noun !== 'setup') counts.set(noun, (counts.get(noun) ?? 0) + 1)
  }
  const categories = selected ? [selected] : (Object.keys(TODAY_CATEGORY_LABELS) as TodayCategory[]).filter(category => counts.has(category))
  if (!categories.length) {
    if (cards.some(card => /^(product.create|product.readiness):/.test(card.id))) return [platformText(locale, 'cms_metadata.today.finish_setting_up_to_take_bookings')]
    return [platformText(locale, range === 'today' ? 'cms_metadata.today.nothing_needs_you_today' : 'cms_metadata.today.nothing_needs_you_in_the_coming_days')]
  }
  const labels = categories.map(category => platformText(locale, TODAY_CATEGORY_LABELS[category][range], { count: counts.get(category) ?? 0 }))
  const items = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).formatToParts(labels)
  // Keep each actionable count in the position the locale gives the list within the sentence.
  const marker = '\uFFFC'
  const [prefix, suffix] = platformText(locale, 'cms_metadata.today.you_have_items', { items: marker }).split(marker)
  let index = 0
  return [prefix!, ...items.map(({ type, value }) => type === 'element' ? { category: categories[index++]!, label: value } : value), suffix!]
}

/** What an owner or admin reads of a booking's money, only when there is some: "$1,240 paid", "$200 of $380 paid", "free", a request's price. */
function money(record: BookedRecordInRange, locale: string, now: Date): string | null {
  if (record.unit === 'nights' && isChannelManagedStay(record)) return record.channel === 'direct' ? null : platformText(locale, 'cms_metadata.today.paid_through_channel', { channel: STAY_CHANNEL_LABELS[record.channel] })
  if (record.total_minor === 0) return platformText(locale, 'cms_metadata.today.free')
  const format = (amount: number) => {
    if (!record.currency) throw new Error(`Booking ${record.id} has an amount and no currency`)
    const whole = amount % (10 ** currencyFractionDigits(record.currency)) === 0
    return formatMinorAmount(amount, record.currency, locale, whole ? 0 : undefined)
  }
  if (record.status === 'pending') return record.total_minor === null ? null : format(record.total_minor)
  let owes = record.total_minor !== null && record.paid_minor < record.total_minor
  if (record.unit === 'nights' && record.total_minor !== null && record.offline_payments_json && record.online_payments_json) {
    const balance = stayMoney({ ...record, total_minor: record.total_minor,
      check_in_date: bookingDay(record.starts_at, record.timezone), check_out_date: bookingDay(record.ends_at, record.timezone) }, {
      offline_payments_json: record.offline_payments_json, online_payments_json: record.online_payments_json,
      installments_json: record.installments_json ?? null,
    }, now)
    owes = balance.balance_minor > 0
  }
  if (record.paid_minor > 0) return record.total_minor !== null && owes ? platformText(locale, 'cms_metadata.today.paid_of_total_paid', { paid: format(record.paid_minor), total: format(record.total_minor) }) : platformText(locale, 'cms_metadata.today.amount_paid', { amount: format(record.paid_minor) })
  return null
}


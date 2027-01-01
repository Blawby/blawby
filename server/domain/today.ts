import { listingStatus, type ListingStatus } from '~/server/integrations/channex/listing-status'
import { calendarDayOffset } from '~/shared/calendar-date'
import { notificationCategoryLabels, platformText } from '~/shared/platform-locales'
import { staffListingsQuery } from '~/server/domain/listing-access'
import { roleMatchesSql, workspaceManagementRoles } from '~/utils/organization-access'
import { HTTPError, type H3Event } from 'nitro'
import type { BatchQuery } from '~/server/db'
import { assertRoleAllows, roleAllows, BATCH_VIEWER, JOINED_VIEWER, joinedMemberPrincipal, membershipBySlugQuery, mergeViewerStatements, withViewer } from '~/server/utils/member-access'
import { bookedRecordsInRange, type BookedRecordInRange } from '~/server/domain/product-bookings'
import { addEmailTitle, plannedMessageName, changeProposal, changeTitle, prepareTaskList, prepareTodayWork, isTodaysWork, workDay, openWorkQuery, paymentWorkQuery, taskNextStep, taskUpdatePath, taskAssignees, taskAssigneesQuery, taskClaimRoleChoices, taskListIdsQuery, taskViewer, turnoverCarryover, turnoverWindow, type OpenWorkRow, type PaymentWorkRow, type TaskListQuery, type TaskSection } from '~/server/domain/tasks'
import { announcementQuery, announcementView, bookingWelcomesQuery, bookingWelcomeViews, publishedFirstOfferingQuery, setupQueries, setupViews } from '~/server/domain/opportunities'
import { bookingDay, bookingReadWindow } from '~/server/domain/requests'
import { mediaPlacementPictures, mediaPlacementsQuery, productCoverPlacementIdSql } from '~/server/utils/media-asset-manager'
import { mediaStillUrl, OWNER_PICTURE_SLOT, resolveOwnerPicture } from '~/shared/media-placement-contract'
import { appUsesBearerSession, releasedAndroidApp, releasedApp } from '~/server/utils/app-version'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { buildPostLoginUrl } from '~/shared/auth/return-target'
import { bookingConversationOrRecordPath, bookingEditorPath, guestConversationPath } from '~/shared/messages-contract'
import { announcementDismissPath, guestGroup, isTodayCategory, todayCountKeys, UPCOMING_RESERVATION_DAYS, todayIcon, workspaceTodayPath, type BusinessToday, type TodayCategory, type TodayHeadingPart, type TodayHeadingSection, type TodayItem, type TodayRange } from '~/shared/dashboard-today'
import { isChannelManagedStay, STAY_CHANNEL_LABELS } from '~/shared/bookings'
import { currencyFractionDigits, type CurrencyCode } from '~/shared/currencies'
import { initial } from '~/server/domain/guest-threads/presentation'
import { bookingDues, ledgerStay, moneyRequested, PAYMENT_TASK_KIND, moneyRequest, stayMoney, unpaidQuery, type TodayUnpaidRow } from '~/server/domain/unpaid'
import { formatMinorAmount } from '~/shared/prices'
import { addLocalDays, formatCalendarDate, formatCalendarRange, formatTimestamp, isEndOfLocalDay, localDateAt, localDateTimeToInstant, localPartsAt } from '~/utils/timezone'
import { localDatesAt, viewerClock } from '~/server/utils/request-scope'
import type { CloudflareEnv } from '~/server/utils/auth'
import { paymentsNextStep, readStripeCheckoutSetup } from '~/server/utils/stripe-connect'
import { checkoutSellerFromRows, checkoutSellerQuery } from '~/server/utils/billing-access'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'
import { prepareStayEditorHomes, prepareStayHomesDocument, stayHomesPresenceQuery, staySegmentsFrom, type StayHome, type StayHomeCore, type StayOnlinePayment, type StayPayment } from '~/server/domain/stays'
import { createPreviewToken, PREVIEW_TOKEN_QUERY, previewSecretOf, PUBLIC_WEBSITE_QUERY } from '~/server/utils/preview-token'
import { isDemoOrganization } from '~/shared/demo'
import { configuredNotificationPlatforms } from '~/server/utils/device-notifications'
import { stayReadinessPhase, turnoverReadiness, type StoredTurnover } from '~/shared/turnover-checklist'
import { bookingGuestReviewQuery, guestReviewDaysLeft, guestReviewTitle } from '~/server/utils/guest-review-screen'
import { guestReviewFeedbackQuery, guestReviewState, type GuestReviewFeedbackRow, type GuestReviewRow } from '~/server/utils/review-management'
import { offersPayments } from '~/shared/offers'
import { normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import { resolveBookingPresentation } from '~/server/utils/booking-presentation'
import { taskCountControls, taskCountPath, taskCountScope, tasksPath } from '~/server/utils/tasks-screen'
import { businessCalendarLink } from '~/shared/business-calendar'
import type { CalendarCapabilities } from '~/shared/calendar-capabilities'
import { catalogFilterLink } from '~/shared/catalog-routes'
import { prepareCalendarCapabilities } from '~/server/utils/dashboard-context-service'

/*
  Today and Upcoming for the person looking: the bookings they host in the
  range, the jobs they were put in charge of (or, for an owner or admin, that
  nobody is), a request waiting for their decision, a message that did not
  send and a change waiting on the business. One D1 round trip: the caller's
  membership by the route's slug, then every row, each statement scoped by
  that membership in SQL.
*/

type Noun = TodayCategory | 'setup'

/** A card as it is built: what it counts as, where it sorts, the bookings it stands for and the local day it is on. */
interface Card extends TodayItem { noun: Noun; order: [number, string]; bookings: string[]; day: string; late?: boolean }

type TodayReadInput = { slug: string; range: TodayRange; now: Date; locale?: string; staffAccessWrites?: boolean;
  presentation?: { env: CloudflareEnv; event: H3Event; notificationOffers?: boolean; query?: URLSearchParams }; document?: boolean;
  /** The released iPhone app opens its stay editor from the document, with the homes it may book. */
  stayEditorHomes?: boolean;
  native?: { env: CloudflareEnv; event: H3Event; query: TaskListQuery } }

// A sheet can have different filters from the Today document behind it.
function todayQuery({ document, presentation, native }: TodayReadInput) {
  return document ? presentation?.query ?? (presentation?.event ?? native?.event)?.url.searchParams : undefined
}

export function prepareToday(input: TodayReadInput & ({ userId: string } | { membership: BatchQuery })) {
  const { range, now, staffAccessWrites = true } = input
  const isToday = range === 'today'
  const utcDay = now.toISOString().slice(0, 10)
  const from = utcDay, to = isToday ? utcDay : addLocalDays(utcDay, UPCOMING_RESERVATION_DAYS + 1)
  const { wideFrom, wideTo } = bookingReadWindow(from, to)
  const membership = 'membership' in input ? input.membership : membershipBySlugQuery(input.slug, input.userId)
  const org = BATCH_VIEWER.organization
  const window = `(starts_at <= ? AND ends_at >= ?${isToday ? " OR status = 'pending'" : ''})`
  // What only an owner or admin reads: a member's statements name no organization and read nothing.
  const managed = { sql: `CASE WHEN ${BATCH_VIEWER.organizationWide} = 1 THEN ${org} END` }
  const management = { sql: `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, workspaceManagementRoles)} THEN ${org} END` }
  const tasks = input.native ? prepareTaskList(input.native.query, now) : null
  const params = todayQuery(input)
  const category = params?.get('category')
  const taskCount = params && isTodayCategory(category) ? taskCountScope(category, range, params) : undefined
  const homes = input.document ? null : prepareStayHomesDocument(null)
  // The task-count controls replace Add stay, including its installed editor payload.
  const editorHomes = input.document && input.stayEditorHomes && !taskCount ? prepareStayEditorHomes() : null
  const homePresence = input.document && !editorHomes ? stayHomesPresenceQuery(isToday) : null
  const taskMatches = taskCount?.filters.q ? taskListIdsQuery(taskCount.filters, now, input.locale ?? 'en', { wideFrom, wideTo }) : null
  const calendar = category === 'consultation' || category === 'class'
    ? prepareCalendarCapabilities({ query: org }, { sql: BATCH_VIEWER.user }, input.locale ?? 'en') : null
  const booked = bookedRecordsInRange(JOINED_VIEWER, { from, to, pending: isToday, includePayments: isToday ? 'timed-summary' : 'summary', includeStaySegments: isToday,
    includeStayTurnover: isToday ? 'both' : 'before' })
  // Upcoming has no payment cards. Its payment statement slot supplies the Today dot for all work.
  const todayWork = isToday ? null : prepareTodayWork({ query: `worker.userId = ${BATCH_VIEWER.user}` }, now)
  const paymentQueries = isToday ? [
    unpaidQuery(management, {
      sql: `SELECT subject_id FROM tasks WHERE organization_id = ${org} AND kind = '${PAYMENT_TASK_KIND}' AND status = 'open' AND due_at <= ?`, params: [wideTo] }, 'today'),
    checkoutSellerQuery({ query: management.sql, params: [] }),
  ] : []
  const pictures = [
    // Today also shows stay segments and, for administrators, channel listing issues.
    mediaPlacementsQuery({ organizationId: { sql: org }, ownerType: 'product', owners: {
      placementIds: `SELECT ${productCoverPlacementIdSql(org, 'shown.product_id')} AS id FROM (SELECT product_id FROM bookings WHERE organization_id = ${org} AND status <> 'cancelled' AND ${window}
        UNION SELECT product_id FROM tasks WHERE organization_id = ${org} AND status = 'open' AND product_id IS NOT NULL${isToday ? '' : ` AND kind <> '${PAYMENT_TASK_KIND}'`}
        ${isToday ? `UNION SELECT p.id FROM products p WHERE p.organization_id = ${org} AND EXISTS (
          SELECT 1 FROM stay_nights n WHERE n.product_id = p.id AND n.date >= ? AND n.date <= ? AND n.organization_id = p.organization_id
        )
        UNION SELECT product_id FROM product_channel_mappings WHERE organization_id = ${management.sql} AND provider = 'channex'` : ''}) shown`,
      driveFromIds: true, params: [wideTo, wideFrom, ...(isToday ? [wideFrom, to] : [])] } }),
    mediaPlacementsQuery({ organizationId: { sql: org }, ownerType: 'business_location', slot: OWNER_PICTURE_SLOT.business_location, owners: {
      sql: `SELECT location_id FROM bookings WHERE organization_id = ${org} AND location_id IS NOT NULL AND status <> 'cancelled' AND ${window}
        UNION SELECT location_id FROM tasks WHERE organization_id = ${org} AND status = 'open' AND kind = 'maintenance' AND product_id IS NULL
        ${isToday ? `UNION SELECT b.location_id FROM tasks t JOIN bookings b ON b.organization_id = t.organization_id AND b.id = t.subject_id
          WHERE t.organization_id = ${org} AND t.kind = '${PAYMENT_TASK_KIND}' AND t.status = 'open' AND b.location_id IS NOT NULL` : ''}`, params: [wideTo, wideFrom] } }),
  ]
  const welcomes = bookingWelcomesQuery(managed, isToday ? { now, latestStart: wideTo } : { now })
  const statements = [
    // Read the full Calendar's capability with the matched bookings, in the same statement.
    calendar ? {
      query: `SELECT booked.*, (${calendar.query.query}) AS calendar_json FROM (${booked.query}) booked`,
      params: [...calendar.query.params ?? [], ...booked.params ?? []],
    } : booked,
    openWorkQuery(JOINED_VIEWER, isToday ? { wideTo } : { wideFrom, wideTo }, now.toISOString()),
    todayWork ? todayWork.query : paymentWorkQuery(JOINED_VIEWER, wideTo),
    {
      query: `${pictures.map(placements => `SELECT owner_type, owner_id, slot, sort_order, presentation_json, id, kind, public_url, thumbnail_url, status
        FROM (${placements.query})`).join(' UNION ALL ')} ORDER BY owner_type DESC, owner_id, slot, sort_order`,
      params: pictures.flatMap(placements => placements.params ?? []),
    },
    welcomes,
    ...(input.document
      ? (isToday ? [publishedFirstOfferingQuery(management), bookingGuestReviewQuery(now), guestReviewFeedbackQuery(now),
        announcementQuery(management, now)] : [])
      : [
          ...setupQueries(management, { now }),
          taskAssigneesQuery(managed),
          ...(staffAccessWrites ? [staffListingsQuery(managed.sql, '(SELECT vertical FROM viewer)')] : []),
        ]),
  ]
  // The short reads a page adds to its bookings, open work and owed money are one statement. The three long ones cost D1 no less together.
  // Welcomes repeat a home's whole manual for every booking, so they stay rows: one row holding them all could pass D1's 2,000,000-byte limit.
  const together = input.document ? [...statements.slice(2).filter(statement => statement !== welcomes), ...paymentQueries.slice(1), ...(homePresence ? [homePresence] : [])] : []
  // Rows are read by place: the membership's come first.
  const count = 1 + statements.length
  const paymentsEnd = count + paymentQueries.length
  const tasksEnd = paymentsEnd + (tasks?.queries.length ?? 0)
  statements.push(...paymentQueries, ...(tasks?.queries ?? []), ...(homePresence ? [homePresence] : []), ...((homes ?? editorHomes)?.queries ?? []))
  const taskMatchIndex = 1 + statements.length
  if (taskMatches) statements.push(taskMatches)
  const alone = statements.filter(statement => !together.includes(statement))
  const merged = together.length ? mergeViewerStatements(membership, together) : null
  return { queries: [membership, ...alone.map(statement => withViewer(membership, statement)), ...(merged ? [merged.query] : [])], read: ([viewerResult, ...rows]: D1Result[]) => {
    if (!viewerResult!.results[0]) throw new HTTPError({ statusCode: 404, message: 'Organization not found', data: { code: 'ORGANIZATION_NOT_FOUND', field: 'org' } })
    const joined = merged ? merged.read(rows.pop()!) : []
    const results = [viewerResult!, ...statements.map(statement => together.includes(statement) ? joined[together.indexOf(statement)]! : rows[alone.indexOf(statement)]!)]
    const homeRows = results.slice(tasksEnd, taskMatchIndex)
    const listingHomes = homePresence && isToday
      ? (homeRows[0]!.results as Array<{ product_id: string; name: string; timezone: string; website: number; listing_channels: string | null }>)
          .map(home => ({ ...home, listing_status: listingStatus(home.website === 1, home.listing_channels) }))
      : []
    const fullHomes = homes ? homes.read(homeRows) : null
    const stayEditorHomes = editorHomes ? editorHomes.read(homeRows) : null
    return presentToday(results.slice(0, count), input, {
      payments: results.slice(count, paymentsEnd),
      readTodayWork: todayWork?.read,
      tasks: tasks ? (viewer: Awaited<ReturnType<typeof taskViewer>>) => tasks.read(results.slice(paymentsEnd, tasksEnd), viewer) : null,
      taskCount,
      matchedTaskCards: taskMatches ? new Set((results[taskMatchIndex]!.results as Array<{ id: string }>).map(({ id }) => `task:${id}`)) : null,
      homes: fullHomes,
      editorHomes: stayEditorHomes,
      hasHomes: homePresence ? homeRows[0]!.results.length > 0 : Boolean((fullHomes ?? stayEditorHomes)?.length),
      listingHomes,
      calendar: calendar && results[1]!.results.length ? calendar.read(results[1]!) : null,
    })
  } }
}

async function presentToday(
  [viewerResult, recordResult, workResult, paymentWorkResult, pictureResult, welcomeResult, ...supportingResults]: D1Result[],
  input: TodayReadInput,
  context: { payments: D1Result[]; readTodayWork?: ReturnType<typeof prepareTodayWork>['read'];
    tasks: ((viewer: Awaited<ReturnType<typeof taskViewer>>) => Promise<{ sections: TaskSection[] }>) | null;
    taskCount: ReturnType<typeof taskCountScope>; matchedTaskCards: Set<string> | null;
    homes: StayHome[] | null; editorHomes: StayHomeCore[] | null; hasHomes: boolean;
    listingHomes: Array<{ product_id: string; name: string; timezone: string; listing_status: ListingStatus }>;
    calendar: CalendarCapabilities | null },
) {
  const { range, now, native, staffAccessWrites = true, locale = 'en' } = input
  const viewer = viewerResult!.results[0] as { organization_id: string; member_id: string; user_id: string; slug: string; vertical: string | null; role: string;
    organization_wide: number; status: string; onboarding_status: string; subdomain: string | null; public_url: string | null; timezone: string }
  await assertRoleAllows({ organizationId: viewer.organization_id, role: viewer.role, permissions: { task: ['read'] } })
  const manage = viewer.organization_wide === 1
  const administration = viewer.role.split(',').some(value => workspaceManagementRoles.some(role => role === value.trim()))
  const pictures = pictureResult!.results as Array<{ owner_type: 'product' | 'business_location' }>
  const products = mediaPlacementPictures(pictures.filter(row => row.owner_type === 'product'))
  const locations = mediaPlacementPictures(pictures.filter(row => row.owner_type === 'business_location'))
  // What was booked shows its cover, or its first gallery photo.
  const picture = (ownerType: 'product' | 'business_location', id: string | null) => id === null ? null
    : mediaStillUrl(ownerType === 'product' ? products.get(id)?.[0] : resolveOwnerPicture(ownerType, locations.get(id) ?? [], []))
  const welcomeRows = new Map((welcomeResult!.results as Array<{ request_id: string }>).map(row => [row.request_id, row]))
  const welcomeOf = (conversationId: string) => {
    const row = welcomeRows.get(conversationId)
    return row ? bookingWelcomeViews([row], { now, slug: viewer.slug, vertical: viewer.vertical, locale })[0] : undefined
  }

  const event = input.presentation?.event ?? native?.event
  const releasedIOS = event !== undefined && releasedApp(event)
  const frozenAndroid = event !== undefined && releasedAndroidApp(event)
  const released = releasedIOS || frozenAndroid
  const query = todayQuery(input)
  const categories = query?.getAll('category') ?? []
  const [category] = categories
  if (categories.length > 1 || category !== undefined && !isTodayCategory(category)) {
    throw new HTTPError({ statusCode: 400, message: 'Choose a valid Today category', data: { code: 'INVALID_TODAY_QUERY', field: 'category' } })
  }
  const { taskCount, matchedTaskCards } = context
  const assignedOnly = taskCount?.filters.assignee === 'me'
  // Older apps can open a trusted browser destination but do not render these newer editors.
  const webEditor = (path: string, iosOnly = false) => {
    if (!input.document || !released || (iosOnly && !releasedIOS)) return path
    if (!input.presentation) throw new Error('A released Today document needs the platform origin')
    return new URL(buildPostLoginUrl({ redirect: path }), platformOrigin(input.presentation.env)).href
  }
  const back = taskCount ? taskCountPath(viewer.slug, taskCount) : workspaceTodayPath(viewer.slug, range, category)
  const fromToday = (to: string, query: Record<string, string> = {}) => {
    const [path, search] = to.split('?')
    const params = new URLSearchParams(search)
    params.set('back', back)
    for (const [key, value] of Object.entries(query)) params.set(key, value)
    return `${path}?${params}`
  }
  const taskDetail = (id: string) => input.document ? webEditor(fromToday(`${tasksPath(viewer.slug)}/${encodeURIComponent(id)}`), true) : null
  const conversation = (id: string, messageId?: string) => {
    const path = guestConversationPath(viewer.slug, id)
    return input.document && !released ? fromToday(path, messageId ? { message_id: messageId } : {}) : path
  }
  const jobConversation = (work: OpenWorkRow) => {
    if (work.team_job === null) return null
    const { conversation_id, message_id } = JSON.parse(work.team_job) as { conversation_id: string; message_id: string }
    return conversation(conversation_id, message_id)
  }
  const cardDestination = (path: string) => input.document ? fromToday(path) : path
  const today = localDatesAt(now)
  const shows = (day: string, timezone: string) => range === 'today' ? day === today(timezone) : day > today(timezone) && day <= addLocalDays(today(timezone), UPCOMING_RESERVATION_DAYS)
  const time = viewerClock(event, locale)
  const dayTime = (instant: string, timezone: string) => `${formatTimestamp(instant, locale, timezone, { weekday: 'short', month: 'short', day: 'numeric' })} · ${time(instant, timezone)}`
  const nights = (record: Pick<BookedRecordInRange, 'starts_at' | 'ends_at' | 'timezone'>) => formatCalendarRange(bookingDay(record.starts_at, record.timezone), bookingDay(record.ends_at, record.timezone), locale)
  const visitWhen = (instant: string, timezone: string) => range === 'today' ? time(instant, timezone) : dayTime(instant, timezone)
  // A day with no time of its own: "Due today", "Overdue since Wed, Dec 9", "Due Wed, Dec 30".
  const dueOn = (day: string, timezone: string) => {
    if (day === today(timezone)) return platformText(locale, 'cms_metadata.today.due_today')
    return platformText(locale, `cms_metadata.today.${day < today(timezone) ? 'overdue_since_date' : 'due_date'}`, { date: formatCalendarDate(day, locale, { weekday: 'short', month: 'short', day: 'numeric' }) })
  }
  // Installed Android sends only a bearer session and opens a reservation URL in its booking screen, which has no composer.
  const legacy = native || released || event !== undefined && appUsesBearerSession(event)
  const recordPath = (bookingId: string, conversationId: string | null, seated: number, readable: number) => {
    if (!seated || !conversationId) return readable ? cardDestination(bookingEditorPath(viewer.slug, bookingId)) : null
    if (legacy || !readable) return conversation(conversationId)
    const reservation = bookingConversationOrRecordPath(viewer.slug, bookingId, conversationId)
    return cardDestination(reservation)
  }
  const first = (name: string | null) => name?.trim().split(/\s+/)[0] || null
  // Who booked, in the business's word: a home's guests, a law firm's client or clients.
  // A law firm's cards are about a client and a consultation, everyone else's about a guest and a reservation.
  const legal = viewer.vertical === 'service'
  const openBooking = platformText(locale, legal ? 'cms_metadata.today.open_the_consultation' : 'cms_metadata.today.open_the_reservation')
  const opened: TodayItem['action'] = { title: openBooking, detail: '', icon: 'i-lucide-calendar-check' }
  const message = (title: string): TodayItem['action'] => ({ title, detail: '', icon: 'i-lucide-messages-square' })
  // A card about one guest shows them, as Airbnb's does; a guest nobody named is shown by what they booked.
  const portrait = (name: string | null, image_url: string | null) => name ? { image_url, initial: initial(name) } : null
  const greeting = (record: BookedRecordInRange) => legal
    ? record.party_size === 1 ? platformText(locale, 'cms_metadata.today.say_hello_to_your_client') : platformText(locale, 'cms_metadata.today.say_hello_to_your_clients')
    : record.party_size === 1 ? platformText(locale, 'cms_metadata.today.say_hello_to_your_guest') : platformText(locale, 'cms_metadata.today.say_hello_to_your_guests')

  const works = workResult!.results as OpenWorkRow[]
  const requests = new Set(works.filter(work => work.kind === 'booking_review' && work.viewer_does).map(work => work.booking_id))
  const cards: Card[] = []
  const byBooking = new Map<string, Card>()
  const byClass = new Map<string, { card: Card; party: number }>()
  const add = (input: Omit<Card, 'done' | 'destination' | 'guest'> & Partial<Pick<Card, 'done' | 'destination' | 'guest'>>) => {
    const card: Card = { done: null, destination: null, guest: null, ...input }
    cards.push(card)
    for (const id of card.bookings) byBooking.set(id, card)
    return card
  }

  const records = recordResult!.results as BookedRecordInRange[]
  for (const record of records) {
    const pending = record.status === 'pending'
    // A request waits for a decision whenever it is for; Today shows it, to whoever may answer it, until it is answered.
    if (pending && (range !== 'today' || !requests.has(record.id))) continue
    const zone = record.timezone
    const start = bookingDay(record.starts_at, zone)
    const stayToday = !pending && record.unit === 'nights' && range === 'today'
    if (!pending && !stayToday && !shows(start, zone)) continue
    if (!pending && record.unit !== 'nights' && record.product_kind === 'experience' && record.product_session_id) {
      // A class is one card for everyone booked into it.
      const held = byClass.get(record.product_session_id)
      if (held) {
        held.party += record.party_size
        held.card.bookings.push(record.id)
        byBooking.set(record.id, held.card)
        continue
      }
      // It opens the session's conversation, where the host writes once to everyone booked, as Airbnb's Message guests does.
      const thread = record.session_conversation_id ?? null
      const card = add({ id: `class:${record.product_session_id}`, noun: 'class', order: [0, record.starts_at], bookings: [record.id], day: start,
        image_url: picture('product', record.product_id), icon: todayIcon(record.product_kind), line: null, draft: null, when: visitWhen(record.starts_at, zone), headline: '',
        to: thread ? conversation(thread)
          : cardDestination(`/dashboard/${encodeURIComponent(viewer.slug)}/calendar/sessions/${encodeURIComponent(record.product_session_id)}?${new URLSearchParams({ date: start, product_id: record.product_id })}`),
        destination: thread ? null : { native: 'session', title: platformText(locale, 'cms.edit_availability'), query: { product_id: record.product_id, product_session_id: record.product_session_id, date: start } },
        action: thread ? message(platformText(locale, 'cms_metadata.today.message_guests')) : { title: platformText(locale, 'cms_metadata.today.review_availability'), detail: '', icon: 'i-lucide-calendar-check' } })
      byClass.set(record.product_session_id, { card, party: record.party_size })
      continue
    }
    const day = today(zone)
    const end = record.actual_check_out_date ?? bookingDay(record.ends_at, zone)
    const segments = stayToday ? staySegmentsFrom(record.segments_json) ?? [] : []
    // A stay that moves homes today is one card, at the stay's checkout time on the move day, with the home it moves to.
    const moving = segments.findIndex((left, index) => index < segments.length - 1 && left.to === day)
    // An arrival card represents the whole arrival day, including a late check-in.
    const phase = !pending && record.unit === 'nights'
      ? start === day && end > start ? 'before' : stayReadinessPhase(record.starts_at, day, end, now) : null
    const stayEvent = !stayToday ? null : moving >= 0 ? 'move' : end === day ? 'departure' : start === day ? 'arrival'
      : start <= day && day < end && phase === null ? 'staying' : null
    if (stayToday && stayEvent === null) continue

    const guest = first(record.guest_name)
    const group = guestGroup(record.guest_name, record.party_size, locale, legal)
    const Group = group.charAt(0).toUpperCase() + group.slice(1)
    const image = record.product_kind === 'table' ? picture('business_location', record.location_id) : picture('product', record.product_id)
    // A visit with no location is held online, as its booking reads it.
    const place = record.unit === 'nights' ? record.product_name : [record.product_kind === 'table' ? null : record.product_name, record.location_id === null ? platformText(locale, 'cms.online') : record.location_title].filter(Boolean).join(' · ') || null
    const bookingMoneyLine = administration && !stayToday ? money(record, locale, now) : null
    const line = [place, bookingMoneyLine].filter(Boolean).join(' · ') || null
    const to = recordPath(record.id, record.conversation_id, record.viewer_seated, record.viewer_can_read_details)
    const opens = record.conversation_id && record.viewer_seated
    const welcome = record.conversation_id && opens && !pending && stayEvent !== 'staying' ? welcomeOf(record.conversation_id) : undefined
    const named = !guest
      ? opened
      : opens ? message(greeting(record)) : opened
    const action = welcome && opens ? message(welcome.title) : named
    const base = { image_url: image, guest: portrait(guest, record.guest_image_url), icon: todayIcon(record.product_kind), line, to, draft: welcome && opens ? welcome.message : null, bookings: [record.id], day: start }
    if (pending) {
      add({ ...base, id: `booking:${record.id}`, noun: 'request', draft: null,
        order: [2, record.starts_at], when: record.unit === 'nights' ? nights(record) : dayTime(record.starts_at, zone), headline: platformText(locale, 'cms_metadata.today.group_wants_to_book', { group: Group }),
        action: taskNextStep({ kind: 'booking_review', manage, assignee: null, service: legal }, locale) })
      continue
    }
    if (record.unit === 'nights') {
      const timed = (value: string) => value.length === 10 ? platformText(locale, 'stay.all_day') : time(value, zone)
      const stored = phase === 'before' && (range === 'upcoming' || stayEvent === 'arrival') ? record.turnover_before : null
      const readiness = stored ? turnoverReadiness(JSON.parse(stored) as StoredTurnover, record.starts_at, now, locale) : null
      const homeLine = (home: string | null) => [home, readiness?.label].filter(Boolean).join(' · ') || null
      // A stay unnamed by its channel is "a group of 2 from Airbnb"; one added by hand without a name, "a group of 2 you added".
      const who = guest ? group : record.owner === 'channel' ? platformText(locale, 'cms_metadata.today.group_from_channel', { group, channel: STAY_CHANNEL_LABELS[record.channel] }) : platformText(locale, 'cms_metadata.today.group_you_added', { group })
      const Who = who.charAt(0).toUpperCase() + who.slice(1)
      if (range === 'upcoming') {
        add({ ...base, line: readiness ? [homeLine(place), bookingMoneyLine].filter(Boolean).join(' · ') : line,
          id: `booking:${record.id}`, noun: 'reservation', order: [0, record.starts_at], when: nights(record),
          headline: platformText(locale, 'cms_metadata.today.group_checks_in', { group: Who }), action })
        continue
      }
      const checkout = record.actual_check_out_date ?? record.ends_at
      if (stayEvent === 'move') {
        const left = segments[moving]!, next = segments[moving + 1]!
        const clock = record.ends_at.length > 10 ? localPartsAt(new Date(record.ends_at), zone) : null
        const at = clock ? localDateTimeToInstant(day, `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')}`, zone, 'compatible').toISOString() : null
        add({ ...base, day, draft: null, image_url: picture('product', next.product_id), line: null, id: `move:${record.id}`, noun: 'reservation',
          order: at ? [0, at] : [1, ''], when: at ? time(at, zone) : platformText(locale, 'stay.all_day'),
          headline: platformText(locale, 'cms_metadata.today.group_moves_from_home_to_home', { group: Who, from: left.name, to: next.name }), action })
      } else if (stayEvent === 'departure') {
        const after = record.turnover_after
        const job = after ? JSON.parse(after) as Pick<StoredTurnover, 'status' | 'cleaner'> & { offered: 0 | 1 } : null
        // A clean on offer is nobody's yet: the card's action, or the clean's own card, says so.
        const clean = job?.status === 'done' ? platformText(locale, 'cms_metadata.today.clean_done')
          : job?.offered ? null
          : job?.status === 'open' && job.cleaner ? platformText(locale, 'cms_metadata.today.clean_scheduled', { cleaner: job.cleaner })
            : platformText(locale, 'cms_metadata.today.clean_not_assigned')
        const last = segments.at(-1)
        add({ ...base, day: end, image_url: last ? picture('product', last.product_id) : image, line: [last?.name ?? place, clean].filter(Boolean).join(' · '),
          id: `departure:${record.id}`, noun: 'reservation', order: [0, checkout], when: timed(checkout),
          headline: platformText(locale, 'cms_metadata.today.group_checks_out', { group: Who }), action: guest && opens ? message(platformText(locale, 'cms_metadata.today.message_guest', { guest })) : named })
      } else if (stayEvent === 'arrival') {
        const firstHome = segments[0]
        add({ ...base, image_url: firstHome ? picture('product', firstHome.product_id) : image, line: homeLine(firstHome?.name ?? place),
          id: `arrival:${record.id}`, noun: 'reservation', order: [0, record.starts_at], when: timed(record.starts_at),
          headline: platformText(locale, 'cms_metadata.today.group_checks_in', { group: Who }), action })
      } else {
        const currentHome = segments.find(part => part.from <= day && day < part.to)
        const count = calendarDayOffset(day, end)
        add({ ...base, day, draft: null, image_url: currentHome ? picture('product', currentHome.product_id) : image, line: currentHome?.name ?? place,
          id: `staying:${record.id}`, noun: 'reservation', order: [1, String(count).padStart(6, '0')],
          when: platformText(locale, 'stay.all_day'), headline: platformText(locale, 'stay.group_stays', { group: Who, count }), action: guest && opens ? message(platformText(locale, 'cms_metadata.today.message_guest', { guest })) : named })
      }
      continue
    }
    const service = record.product_kind === 'service'
    add({ ...base, id: `booking:${record.id}`, noun: service ? 'consultation' : 'reservation', order: [0, record.starts_at], when: visitWhen(record.starts_at, zone),
      // One sentence with who and how many: "Ana has a consultation", "Eva’s group of 4 arrives".
      headline: service ? guest ? platformText(locale, 'cms_metadata.today.group_has_a_consultation', { group: Group }) : platformText(locale, 'cms_metadata.today.a_consultation_for_count_clients', { count: record.party_size }) : platformText(locale, 'cms_metadata.today.group_arrives', { group: Group }),
      action })
  }
  for (const [, held] of byClass) {
    const record = (recordResult!.results as BookedRecordInRange[]).find(row => row.id === held.card.bookings[0])!
    // A class is named by itself; its line is where and how many people are booked.
    held.card.headline = record.product_name
    held.card.line = [record.location_id === null ? platformText(locale, 'cms.online') : record.location_title, resolveBookingPresentation(record.product_kind, viewer.vertical, locale).formatCount(held.party)].filter(Boolean).join(' · ')
  }

  const cleaningAssignments = new Map<string, { label: string; homes: Array<{ id: string; label: string }> }>()
  for (const work of works) {
    if (work.kind === 'booking_review') continue
    const excludedAssignee = assignedOnly && work.assigned_to_viewer !== 1
    if (excludedAssignee && work.kind !== 'turnover') continue
    const at = work.starts_at ?? work.due_at
    const day = workDay(work)
    const listed = range === 'today' ? isTodaysWork(work, now) : day !== null && shows(day, work.timezone)
    const facts = { manage, service: legal, assignee: work.assigned_member_id === null ? null : { name: work.assignee_name, you: work.assigned_to_viewer === 1 } }
    if (work.kind === 'custom') {
      // A task someone added: the viewer's, or nobody's for an owner or admin; closed in one tap from its card.
      const available = !manage && work.claim_role !== null && work.assigned_member_id === null
      if (!work.viewer_does || !listed) continue
      if (!work.title) throw new Error(`Task ${work.id} has no title`)
      const late = range === 'today' && day !== null && day < today(work.timezone)
      const allDay = work.starts_at === null && work.due_at !== null && isEndOfLocalDay(work.due_at, work.timezone)
      add({ id: `task:${work.id}`, noun: 'task', order: [1, at ?? ''], bookings: [], day: day ?? today(work.timezone), late,
        when: late ? platformText(locale, 'cms_metadata.today.overdue_since_date', { date: formatCalendarDate(day, locale, { month: 'short', day: 'numeric' }) }) : allDay ? dueOn(day!, work.timezone) : at ? visitWhen(at, work.timezone) : null,
        image_url: picture('product', work.product_id), icon: 'i-lucide-list-checks', headline: work.title,
        line: available ? work.product_name : work.created_by_viewer ? platformText(locale, 'cms_metadata.today.added_by_you') : work.creator_name ? platformText(locale, 'cms_metadata.today.added_by_name', { name: first(work.creator_name)! }) : null,
        action: taskNextStep({ ...facts, kind: work.kind, claimable: available, closable: true, notes: work.notes }, locale), to: taskDetail(work.id), draft: null,
        ...(available ? { claim: { path: taskUpdatePath(viewer.organization_id, work.id), version: work.version, label: platformText(locale, 'cms_metadata.today.claim') } } : {}),
        done: available ? null : { path: `/api/organizations/${encodeURIComponent(viewer.organization_id)}/tasks/${encodeURIComponent(work.id)}/complete` } })
      continue
    }
    if (work.kind === 'order_fulfillment') {
      // A paid order is today's work from the moment it is paid until it is sent or collected, as Shopify lists unfulfilled orders; its conversation holds the order panel.
      if (range !== 'today' || !work.viewer_does) continue
      if (work.order_number === null || !work.order_conversation_id) throw new Error(`Order task ${work.id} has no order`)
      const buyer = first(work.order_guest_name) ?? platformText(locale, 'cms_metadata.today.the_buyer')
      const dueDay = work.due_at ? localDateAt(new Date(work.due_at), work.timezone) : null
      const shipBy = dueDay === null ? null : dueDay < today(work.timezone) ? platformText(locale, 'cms_metadata.today.overdue_since_date', { date: formatCalendarDate(dueDay, locale, { weekday: 'short', month: 'short', day: 'numeric' }) }) : platformText(locale, 'cms_metadata.today.ship_by_date', { date: formatCalendarDate(dueDay, locale, { weekday: 'short', month: 'short', day: 'numeric' }) })
      const pickup = work.order_delivery_method === 'pickup'
      add({ id: `task:${work.id}`, noun: 'task', order: [1, work.due_at ?? ''], bookings: [], day: today(work.timezone), late: dueDay !== null && dueDay < today(work.timezone),
        when: pickup ? platformText(locale, 'cms.pickup') : shipBy, image_url: null, icon: 'i-lucide-list-checks',
        // The place is said only where it matters: where a pickup is collected.
        headline: pickup ? platformText(locale, 'cms_metadata.today.order_number_for_pickup_by_buyer', { number: work.order_number, buyer }) : platformText(locale, 'cms_metadata.today.ship_order_number_to_buyer', { number: work.order_number, buyer }), line: pickup ? work.location_title : null,
        action: taskNextStep({ ...facts, kind: work.kind }, locale),
        to: conversation(work.order_conversation_id), draft: null })
      continue
    }
    if (work.kind === 'maintenance') {
      // A repair: its person's card, which they close in one tap, and every repair for the people who manage the business.
      if (!work.viewer_does || !listed) continue
      if (!work.title) throw new Error(`Maintenance job ${work.id} has no title`)
      // The deadline is its due day, whichever day it starts.
      const dueDay = work.due_at ? localDateAt(new Date(work.due_at), work.timezone) : null
      const due = dueDay === null ? null : dueOn(dueDay, work.timezone)
      const team = jobConversation(work)
      const action = taskNextStep({ ...facts, kind: work.kind, notes: work.notes }, locale)
      add({ id: `task:${work.id}`, noun: 'task', order: [1, at ?? ''], bookings: [], day: day ?? today(work.timezone), late: dueDay !== null && dueDay < today(work.timezone),
        when: [platformText(locale, 'cms_metadata.registry.maintenance_17ccfa'), due].filter(Boolean).join(' · '),
        image_url: work.product_id ? picture('product', work.product_id) : picture('business_location', work.location_id),
        icon: work.product_kind ? todayIcon(work.product_kind) : 'i-lucide-list-checks', headline: work.title, line: work.product_name ?? work.location_title,
        // The job's conversation is where its note and photos go; the card's strip closes it.
        action: input.document && !team && !facts.assignee
          ? { ...action, title: platformText(locale, 'cms.details'), icon: 'i-lucide-wrench' } : action,
        to: team ?? taskDetail(work.id), draft: null,
        done: work.assigned_to_viewer ? { path: `${taskUpdatePath(viewer.organization_id, work.id)}/complete` } : null })
      continue
    }
    if (work.kind !== 'turnover') {
      // A guest the business must add an email for and a change waiting on it are today's work.
      if (range !== 'today' || !work.booking_id || !work.booking_starts_at || !work.booking_ends_at) continue
      const to = recordPath(work.booking_id, work.guest_conversation_id, work.viewer_seated, work.viewer_can_read_booking)
      if (!to) continue
      const guest = first(work.guest_name)
      const bookingZone = work.booking_timezone ?? work.timezone
      const bookedWhen = work.booking_unit === 'nights' ? nights({ starts_at: work.booking_starts_at, ends_at: work.booking_ends_at, timezone: bookingZone }) : dayTime(work.booking_starts_at, bookingZone)
      const place = [work.product_kind === 'table' ? null : work.product_name, work.booking_unit === 'nights' ? null : work.location_id === null ? platformText(locale, 'cms.online') : work.location_title].filter(Boolean).join(' · ') || null
      const image = work.product_kind === 'table' ? picture('business_location', work.location_id) : picture('product', work.product_id)
      if (work.kind === 'message_delivery') {
        if (!work.title) throw new Error(`Guest contact task ${work.id} names no message`)
        add({ id: `task:${work.id}`, noun: 'task', order: [1, work.booking_starts_at], bookings: [], day: today(work.timezone), when: bookedWhen, image_url: image, guest: portrait(guest, work.guest_image_url), icon: todayIcon(work.product_kind), line: place, draft: null,
          to: webEditor(fromToday(`${bookingEditorPath(viewer.slug, work.booking_id)}/guest`), true),
          headline: addEmailTitle(guest, facts.service, locale), action: taskNextStep({ ...facts, kind: work.kind, unreached: plannedMessageName(work.title, locale) }, locale) })
      } else {
        const group = guestGroup(work.party_size === null ? null : work.guest_name, work.party_size ?? 1, locale, legal)
        add({ id: `task:${work.id}`, noun: 'change', order: [1, work.booking_starts_at], bookings: [], day: today(work.timezone), when: bookedWhen, image_url: image, guest: portrait(guest, work.guest_image_url), icon: todayIcon(work.product_kind), line: place, to, draft: null,
          headline: changeTitle(group, { proposed: work.starts_at !== null, service: facts.service, nights: work.booking_unit === 'nights' }, locale),
          action: taskNextStep({ ...facts, kind: 'booking_change', proposal: changeProposal(work.starts_at, now) }, locale) })
      }
      continue
    }
    if (!listed) continue
    if (day === null) throw new Error(`Turnover ${work.id} has no day`)
    // A job always has someone. Another person's clean is the action of its booking's card on that day ("Casey accepted");
    // the viewer's own job is its own card, which opens the job's conversation, where its Done is.
    const confirmed = work.accepted_member_id !== null && work.accepted_member_id === work.assigned_member_id
    const offered = work.claim_role !== null && !confirmed
    const clean = (claimable: boolean, conversation = true) => taskNextStep({ ...facts, kind: 'turnover', claimable, offered, confirmed, host_held: work.host_held === 1, conversation }, locale)
    if (input.document && manage && shows(day, work.timezone) && range === 'today' && work.show_cleaning_assignment) {
      if (!work.product_name || !work.assignee_name || !work.assigned_member_id) throw new Error(`Turnover ${work.id} is missing its home or assignee`)
      const key = offered ? 'available' : work.assigned_member_id
      const assignment = cleaningAssignments.get(key) ?? {
        label: offered ? clean(false).title : work.assignee_name,
        homes: [],
      }
      assignment.homes.push({ id: work.id, label: work.product_name })
      cleaningAssignments.set(key, assignment)
    }
    const claimable = offered && work.can_claim
    if (!claimable && !work.viewer_does) {
      const held = work.booking_id ? byBooking.get(work.booking_id) : undefined
      if (held?.day === day && !held.id.startsWith('staying:')) held.action = clean(false)
      continue
    }
    if (excludedAssignee) continue
    const carryover = range === 'today' && day < today(work.timezone)
      ? turnoverCarryover(work.due_at, now, formatCalendarDate(day, locale, { month: 'short', day: 'numeric' }), locale)
      : null
    const window = turnoverWindow(work, day, locale)
    const cleanTime = window.deadline ? window.when : work.starts_at ? time(work.starts_at, work.timezone) : null
    const cleanOrder: Card['order'] = [0, work.starts_at ?? day]
    const cleanWhen = carryover
      ? [carryover.label, window.deadline && window.when].filter(Boolean).join(' · ')
      : [range === 'upcoming' ? window.date : null, cleanTime].filter(Boolean).join(' · ') || platformText(locale, 'cms.today')
    const group = guestGroup(work.party_size === null ? null : work.guest_name, work.party_size ?? 1, locale, legal)
    if (claimable) {
      add({ id: `task:${work.id}`, noun: 'clean', order: cleanOrder, bookings: [], day, when: cleanWhen, late: carryover?.late,
        image_url: picture('product', work.product_id), icon: todayIcon(work.product_kind), headline: platformText(locale, 'cms_metadata.today.clean_up_after_group', { group }), line: work.product_name,
        action: clean(true), to: taskDetail(work.id), draft: null,
        claim: { path: taskUpdatePath(viewer.organization_id, work.id), version: work.version, label: platformText(locale, 'cms.accept') } })
      continue
    }
    const headline = platformText(locale, 'cms_metadata.today.clean_up_after_group', { group })
    const team = jobConversation(work)
    add({
      id: `task:${work.id}`, noun: 'clean', order: cleanOrder, bookings: [], day, when: cleanWhen, late: carryover?.late,
      image_url: picture('product', work.product_id), icon: todayIcon(work.product_kind), headline: headline.charAt(0).toUpperCase() + headline.slice(1),
      line: work.booking_unit === 'nights' ? work.product_name : work.location_id === null ? platformText(locale, 'cms.online') : work.location_title,
      action: clean(false, !input.document || Boolean(team)),
      to: team ?? taskDetail(work.id), draft: null,
    })
  }

  // Who has to pay: a booking whose rent, balance or deposit fell due on or before today, as its open tasks say,
  // in the amounts its stored payments leave owing. The writes that cancel a booking or settle a debt close its tasks.
  const payments = new Map<string, PaymentWorkRow[]>()
  if (range === 'today' && administration) {
    for (const work of paymentWorkResult!.results as PaymentWorkRow[]) {
      if (work.booking_id) payments.set(work.booking_id, [...payments.get(work.booking_id) ?? [], work])
    }
  }
  const [unpaidResult, sellerResult] = context.payments
  const paymentsEnv = (input.presentation ?? native)?.env
  const seller = payments.size ? checkoutSellerFromRows(sellerResult!.results) : null
  const setup = paymentsEnv && seller ? await readStripeCheckoutSetup(paymentsEnv.DB, viewer.organization_id, paymentsEnv, seller) : null
  const takesPayments = setup?.missing.length === 0
  // The payments action is available to businesses whose kind can take payments.
  const setUpPayments = !takesPayments && offersPayments(normalizeVertical(viewer.vertical) as OrganizationVertical)
  const paymentStep = paymentsNextStep(setup, locale, viewer.slug, 'today')
  const owing = new Map((payments.size ? unpaidResult!.results as TodayUnpaidRow[] : []).map(row => [row.id, row]))
  for (const [bookingId, tasks] of payments) {
    const row = owing.get(bookingId)
    const fallen = tasks.filter(task => isTodaysWork(task, now))
    const dues = row ? bookingDues(row, row, now) : []
    const due = dues.filter(entry => fallen.some(task => task.dedupe_key === `payment:${bookingId}:${entry.key}`))
      .sort((left, right) => left.due_at.localeCompare(right.due_at))
    if (!due.length || !row) continue
    const zone = row.timezone
    const guest = first(row.guest_name)
    if (!row.currency) throw new Error(`Booking ${bookingId} owes money and has no currency`)
    const oldest = due[0]!
    const late = oldest.due_on < today(zone)
    const debtor = guest ?? platformText(locale, legal ? 'cms_metadata.today.this_consultation' : 'cms_metadata.today.this_booking')
    const headline = oldest.reason === 'rent'
      ? late ? platformText(locale, 'cms_metadata.today.guest_s_rent_is_overdue', { guest: debtor }) : platformText(locale, 'cms_metadata.today.guest_s_rent_is_due_today', { guest: debtor })
      : oldest.reason === 'balance' ? platformText(locale, 'cms_metadata.today.guest_s_stay_balance_is_unpaid', { guest: debtor })
        : row.product_kind === 'service' ? platformText(locale, 'cms_metadata.today.guest_s_retainer_in_trust_hasn_t_been_received', { guest: debtor }) : platformText(locale, 'cms_metadata.today.guest_s_security_deposit_hasn_t_been_received', { guest: debtor })
    const total = due.reduce((sum, entry) => sum + entry.owed_minor, 0)
    const shown = (minor: number) => formatMinorAmount(minor, row.currency as CurrencyCode, locale, minor % (10 ** currencyFractionDigits(row.currency!)) === 0 ? 0 : undefined)
    const amount = shown(total)
    const place = [row.product_name, row.unit === 'nights' ? null : row.location_id === null ? platformText(locale, 'cms.online') : row.location_title].filter(Boolean).join(' · ')
    const opens = Boolean(row.conversation_id && row.viewer_seated)
    const rentPeriod = oldest.reason === 'rent' && !row.installments_json ? oldest.period_start : null
    // A stay the business entered is paid through Stripe on request: the card opens the request, or what it waits for, then says it was sent.
    const { ask, refusal } = moneyRequest(row, takesPayments, paymentsEnv!, now, dues)
    const asked = moneyRequested(row, now)
    const rentScreen = `${bookingEditorPath(viewer.slug, bookingId)}/payment`
    // Rent's line is its period; every other card's line already ends in the amount.
    const toCollect = (money: string) => platformText(locale, 'cms_metadata.today.amount_to_collect', { amount: money })
    const pays = (title: string, detail: string, to: string) => ({ action: { title, detail, icon: 'i-lucide-credit-card' as const }, to: webEditor(cardDestination(to)) })
    const askFor = rentPeriod ? toCollect(ask ? shown(ask.due_minor + (ask.deposit?.owed_minor ?? 0)) : amount) : ''
    // A deposit alone is requested only where its guest can pay it: a session's, or one before its stay starts, is left to the reservation.
    const requestedMoveIn = asked?.lines.some(line => line.kind === 'deposit')
    const collect = due.every(entry => entry.reason === 'deposit') && !ask?.deposit && !asked ? null
      : refusal === 'payments' && !requestedMoveIn ? setUpPayments && pays(paymentStep.label, askFor, paymentStep.to)
        : !ask && refusal !== 'guest_email' && !requestedMoveIn ? null
          : asked ? pays(asked.state === 'failed' ? platformText(locale, 'cms.payment_failed') : asked.state === 'scheduled' ? platformText(locale, 'cms.charged_on_value_1', { value_1: formatCalendarDate(asked.due_on, locale, { month: 'short', day: 'numeric' }) }) : platformText(locale, 'cms_metadata.today.money_requested_date', { date: formatCalendarDate(localDateAt(new Date(asked.sent_at), zone), locale, { month: 'short', day: 'numeric' }) }), shown(asked.amount_minor), `${rentScreen}?rent_action=history`)
            : !ask ? { action: { title: platformText(locale, 'cms.add_guest_email'), detail: askFor, icon: 'i-lucide-pencil' as const },
              to: webEditor(fromToday(`${bookingEditorPath(viewer.slug, bookingId)}/guest`), true) }
              : pays(platformText(locale, ask.deposit ? 'cms.request_move_in_costs' : 'cms.request_money'), askFor, `${rentScreen}?rent_action=request`)
    add({ id: `unpaid:${bookingId}`, noun: 'payment', order: [1, oldest.due_at], bookings: [], day: today(zone), late,
      when: late ? platformText(locale, 'cms_metadata.today.overdue_since_date', { date: formatCalendarDate(oldest.due_on, locale, { month: 'short', day: 'numeric' }) }) : platformText(locale, 'cms_metadata.today.due_today'),
      image_url: row.product_kind === 'table' ? picture('business_location', row.location_id) : picture('product', row.product_id), guest: portrait(guest, row.guest_image_url), icon: 'i-lucide-credit-card', headline,
      line: [place, rentPeriod && oldest.period_end ? formatCalendarRange(rentPeriod, due.findLast(entry => entry.reason === 'rent')!.period_end!, locale) : amount].filter(Boolean).join(' · '),
      action: { ...opens && guest ? message(platformText(locale, 'cms_metadata.today.message_guest', { guest })) : opened, ...(rentPeriod ? { detail: toCollect(amount) } : {}) },
      to: recordPath(bookingId, row.conversation_id, row.viewer_seated, 1), draft: null, ...collect })
  }

  const zones = new Set([viewer.timezone, ...records.map(record => record.timezone), ...works.map(work => work.timezone), ...[...owing.values()].map(row => row.timezone)])
  let staleAt = Math.min(...[...zones].map(zone => localDateTimeToInstant(addLocalDays(today(zone), 1), '00:00', zone, 'compatible').getTime()))
  // A clean becomes overdue at its due time, and a proposed change expires at its start.
  for (const work of works) {
    const at = work.kind === 'turnover' ? work.due_at : work.starts_at
    if (at && at > now.toISOString()) staleAt = Math.min(staleAt, Date.parse(at))
  }
  if (input.document && range === 'today' && !isDemoOrganization(viewer)) {
    const back = workspaceTodayPath(viewer.slug, range, category)
    for (const row of supportingResults[1]!.results as GuestReviewRow[]) {
      const state = guestReviewState(row, now)
      if (state?.days_left == null || !state.expiresAt) continue
      const title = guestReviewTitle(locale, state)
      const group = guestGroup(row.guest_name, 1, locale)
      const path = `${bookingEditorPath(viewer.slug, row.booking_id)}/guest-review?${new URLSearchParams({ back })}`
      add({ id: `guest-review:${row.booking_id}`, noun: 'follow_up', order: [1, state.expiresAt.toISOString()],
        bookings: [], day: today(row.timezone), when: guestReviewDaysLeft(locale, state.days_left), image_url: null, guest: portrait(row.guest_name, null),
        icon: todayIcon('stay'), headline: platformText(locale, 'cms_metadata.today.group_checked_out', { group: group.charAt(0).toUpperCase() + group.slice(1) }), line: row.home_name, action: { title, detail: '', icon: 'i-lucide-star' },
        to: frozenAndroid ? webEditor(path) : path, destination: releasedIOS ? { native: 'website-content', title, query: {} } : null, draft: null })
      staleAt = Math.min(staleAt, state.expiresAt.getTime() - (state.days_left - 1) * 86_400_000)
    }
    for (const row of supportingResults[2]!.results as GuestReviewFeedbackRow[]) {
      const left = new Date(row.guest_review_expires_at).getTime() - now.getTime()
      const title = platformText(locale, 'cms.guest_review_feedback')
      const path = `${tasksPath(viewer.slug)}/${encodeURIComponent(row.task_id)}/guest-review-feedback?${new URLSearchParams({ back })}`
      add({ id: `guest-review-feedback:${row.task_id}`, noun: 'follow_up', order: [1, row.guest_review_expires_at],
        bookings: [], day: today(row.timezone), when: guestReviewDaysLeft(locale, Math.ceil(left / 86_400_000)), image_url: null, guest: null,
        icon: 'i-lucide-house', headline: row.home_name, line: null, action: { title, detail: '', icon: 'i-lucide-pencil' },
        to: frozenAndroid ? webEditor(path) : path, destination: releasedIOS ? { native: 'website-content', title, query: {} } : null, draft: null })
      staleAt = Math.min(staleAt, now.getTime() + (left - (Math.ceil(left / 86_400_000) - 1) * 86_400_000))
    }
  }
  // The operator's name for each home, whichever read supplied it.
  const listingHomes = range === 'today'
    ? (context.homes ?? context.editorHomes)?.map(({ product_id, internal_name: name, timezone, listing_status }) => ({ product_id, name, timezone, listing_status })) ?? context.listingHomes
    : []
  // A home Airbnb is not taking bookings for is the owner's work until Channex or Airbnb says otherwise; it has no skip, because skipping it would hide the very listing that stopped selling.
  const unlistedHomes = range === 'today' && administration
    ? listingHomes.filter(home => home.listing_status.channels.some(channel => channel.channel === 'airbnb' && channel.status === 'unlisted')) : []
  for (const home of unlistedHomes) {
    const title = platformText(locale, 'cms.listing_status')
    add({ id: `listing:${home.product_id}`, noun: input.document ? 'listing_issue' : 'task', order: [1, home.name], bookings: [],
      day: today(home.timezone), when: null, image_url: picture('product', home.product_id),
      icon: todayIcon('stay'), headline: home.name, line: 'Airbnb',
      action: { title, detail: '', icon: todayIcon('stay') }, to: cardDestination(`/dashboard/${encodeURIComponent(viewer.slug)}/products/${encodeURIComponent(home.product_id)}/publication`),
      destination: input.document && releasedIOS ? { native: 'website-content', title, query: {} } : null, draft: null })
  }
  const quiet = cards.length === 0
  const [factResult, unpricedResult, improvementResult, planResult, assigneeResult, listingResult] = input.document ? [] : supportingResults
  const suggestions = input.document ? [] : setupViews(
    factResult!.results, unpricedResult!.results, quiet ? improvementResult!.results : [], planResult!, { now, locale },
  )?.opportunities ?? []
  const connectedHome = listingHomes.some(home => home.listing_status.status === 'listed' && home.listing_status.channels.length > 1)
  const published = input.document && range === 'today' &&
    (supportingResults[0]!.results[0] as { published: number } | undefined)?.published === 1
  const publishedAndReady = viewer.status === 'active' && (viewer.vertical === 'agency' || published)
  const platforms = input.document && input.presentation?.notificationOffers ? configuredNotificationPlatforms(input.presentation.env) : null
  const notification = platforms && (platforms.web || platforms.ios || platforms.android) && range === 'today' && !native?.query.kind && !native?.query.location_id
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
      headline: step.title, line: null, action: { title: step.detail.replace(/\.$/, ''), detail: '', icon: step.icon }, to: step.path, destination: step.destination, draft: null })
  }

  // Offered under the day's work and never counted as it. Frozen apps draw no second action, so they are not offered it.
  const announcement = input.document && range === 'today' && !released && category === undefined ? announcementView(supportingResults[3]!.results, locale) : null
  if (announcement) add({ id: announcement.id, noun: 'setup', order: [3, ''], bookings: [], day: '', when: null, image_url: null, icon: announcement.icon,
    headline: announcement.title, line: announcement.detail, action: { title: platformText(locale, 'cms.write_a_post'), detail: '', icon: 'i-lucide-pencil' }, to: fromToday(announcement.path), destination: null, draft: null,
    dismiss: { path: announcementDismissPath(viewer.organization_id), label: platformText(locale, 'cms.not_now') } })

  const shownCards = category === undefined ? cards : cards.filter(card => todaySection(card) === category &&
    (matchedTaskCards === null || matchedTaskCards.has(card.id)))
  const categoryLinks: Array<{ key: string; to: string }> = []
  const fullScreen = (key: string, path: string) => categoryLinks.push({
    key, to: path,
  })
  const countDestinations: Partial<Record<TodayCategory, string>> = {}
  // Android's released Calendar reads its own agenda without the server document's date and status filters.
  const calendarCount = (path: string) => frozenAndroid ? webEditor(fromToday(path)) : fromToday(path)
  if (input.document && !category) {
    const units = new Map(records.map(({ id, unit }) => [id, unit]))
    const reservations = cards.filter(card => card.noun === 'reservation')
    if (reservations.length) {
      const stays = reservations.filter(card => units.get(card.bookings[0]!) === 'nights').length
      const homes = stays >= reservations.length - stays
      countDestinations.reservation = calendarCount(businessCalendarLink(viewer.slug, {
        view: homes ? 'homes' : 'list',
        [range === 'today' ? 'date' : 'from']: today(viewer.timezone),
        ...(homes ? {} : { kinds: 'booking', status: 'confirmed' }),
        ...(range === 'upcoming' ? { to: addLocalDays(today(viewer.timezone), UPCOMING_RESERVATION_DAYS) } : {}),
      }).to)
    }
    if (cards.some(card => card.noun === 'request')) {
      countDestinations.request = calendarCount(businessCalendarLink(viewer.slug, {
        view: 'list', status: 'pending', date: today(viewer.timezone),
      }).to)
    }
    const listings = cards.filter(card => card.noun === 'listing_issue')
    if (listings.length) {
      countDestinations.listing_issue = listings.length === 1 ? listings[0]!.to!
        : cardDestination(catalogFilterLink(viewer.slug, 'stay').to)
    }
  }
  if (shownCards.length) {
    if ((category === 'consultation' || category === 'class') && context.calendar?.default_mode) {
      const units = new Map((recordResult!.results as BookedRecordInRange[]).map(({ id, unit }) => [id, unit]))
      const firstDay = (unit: 'nights' | 'slot') => shownCards.filter(card => units.get(card.bookings[0]!) === unit).map(card => card.day).sort()[0]
      const stayDay = firstDay('nights'), timedDay = firstDay('slot')
      if (stayDay && context.calendar.default_mode === 'all_homes') {
        fullScreen('cms.all_homes', businessCalendarLink(viewer.slug, { view: 'homes', date: stayDay }).to)
      }
      if (timedDay && (context.calendar.default_mode === 'bookings' || context.calendar.has_places)) {
        fullScreen('cms.calendar', businessCalendarLink(viewer.slug, { view: 'list', date: timedDay, kinds: 'booking' }).to)
      }
    } else if (category === 'payment' && administration) {
      fullScreen('cms.payments_to_collect', `/dashboard/${encodeURIComponent(viewer.slug)}/payments/unpaid`)
    } else if (category === 'follow_up' && shownCards.length === 1 && shownCards[0]?.to) {
      fullScreen(shownCards[0].id.startsWith('guest-review-feedback:') ? 'cms.guest_review_feedback' : 'cms.review', shownCards[0].to)
    }
  }
  const plan = todaySections(shownCards, range, locale, category)
  const canUpdateOperations = await roleAllows({ organizationId: viewer.organization_id, role: viewer.role, permissions: { operations: ['update'] } })
  const response: BusinessToday = {
    title: plan.title, cards: shownCards.map(({ noun: _noun, order: _order, bookings: _bookings, day: _day, ...card }) => card),
    ...(!input.document && manage && staffAccessWrites ? { claim_options: {
      roles: taskClaimRoleChoices(viewer.vertical, locale),
      listings: listingResult!.results as NonNullable<BusinessToday['claim_options']>['listings'],
    } } : {}),
    assignees: input.document ? [] : taskAssignees(assigneeResult!.results, viewer.user_id, locale), resolved_at: now.toISOString(), website: null,
    ...(context.homes ? { home_context: { homes: context.homes, manage: canUpdateOperations } } : {}),
    actions: {
      add_task: await roleAllows({ organizationId: viewer.organization_id, role: viewer.role, permissions: { task: ['create'] } }),
      add_stay: context.hasHomes && canUpdateOperations,
    },
  }
  // Installed TodayWork clients still read task sections. Their canonical task plan shares this batch.
  const principal = native ? joinedMemberPrincipal({ userId: viewer.user_id, organizationId: viewer.organization_id,
    memberId: viewer.member_id, role: viewer.role }, native) : null
  const sections = context.tasks && principal ? (await context.tasks(await taskViewer(principal))).sections : null
  const privateSite = viewer.status === 'inactive'
  const mayPreview = input.document ? category === undefined && cards.every(card => card.dismiss) && cleaningAssignments.size === 0 && (privateSite || viewer.status === 'active')
    : privateSite || viewer.status === 'active' && cards.every(card => card.noun === 'setup')
  let website: BusinessToday['website'] = null
  const presentation = input.presentation ?? native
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
      preview.searchParams.set(PREVIEW_TOKEN_QUERY, await createPreviewToken(secret, viewer.organization_id))
      website = {
        address, preview_url: preview.toString(), preview_label: platformText(locale, 'cms_metadata.today.website_preview'), status_label: privateSite ? platformText(locale, 'cms_metadata.today.private') : platformText(locale, 'cms.live'),
        action: privateSite
          ? { label: platformText(locale, 'cms_metadata.today.publish_website'), to: `/dashboard/${encodeURIComponent(viewer.slug)}/website/preferences/status?from=today`, type: 'publish' }
          : { label: platformText(locale, 'cms_metadata.today.view_website'), to: address + PUBLIC_WEBSITE_QUERY, type: 'visit' },
      }
    }
  }
  const feed = { ...response, website }
  const document = input.document ? {
    screen: (await import('~/server/utils/agenda-layout')).businessTodayScreen(
      viewer.organization_id, viewer.slug, range, feed, notification, locale, [...cleaningAssignments.values()], plan.sections,
      context.editorHomes, new Date(staleAt).toISOString(), { released, category, categoryLinks, countDestinations,
        tasksUrl: category ? undefined : webEditor(tasksPath(viewer.slug) + (range === 'upcoming' ? '?range=upcoming' : '')),
        taskControls: taskCount && taskCountControls(viewer.slug, viewer.vertical, locale, taskCount, released ? webEditor : undefined),
      },
    ),
    has_today_work: unlistedHomes.length > 0 || (context.readTodayWork
      ? context.readTodayWork(paymentWorkResult!).has(viewer.organization_id)
      : works.some(work => work.viewer_does && isTodaysWork(work, now)) ||
        (paymentWorkResult!.results as PaymentWorkRow[]).some(work => isTodaysWork(work, now))),
  } : null
  return { ...feed, document,
    ...(sections ? { tasks: sections, opportunities: privateSite ? opportunities.slice(0, 3) : opportunities, opportunity_issues: [] } : {}),
  }
}

/** The order of Today's sections. The first two that name today's bookings, requests or cleans head the screen together. */
const SECTIONS: Noun[] = ['reservation', 'consultation', 'class', 'request', 'clean', 'change', 'task', 'listing_issue', 'payment', 'follow_up', 'setup']
const HEADLINE = new Set<Noun>(['reservation', 'consultation', 'class', 'request', 'clean'])
const OVERDUE = 'overdue'
type Section = Noun | typeof OVERDUE
const todaySection = (card: Card): Section => card.late ? OVERDUE : card.noun

function countHeading(counts: Array<{ category: TodayCategory; count: number }>, range: TodayRange, locale: string) {
  const labels = counts.map(({ category, count }) => platformText(locale, todayCountKeys[category][range], { count }))
  const marker = '\uFFFC'
  const [before, after] = platformText(locale, 'cms_metadata.today.you_have_items', { items: marker }).split(marker)
  let index = 0
  const list = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' })
  const parts: TodayHeadingPart[] = list.formatToParts(labels).map(part => part.type === 'element'
    ? { text: part.value, category: counts[index++]!.category }
    : { text: part.value })
  if (before) parts.unshift({ text: before })
  if (after) parts.push({ text: after })
  return { title: parts.map(part => part.text).join(''), parts }
}

/**
 * Sorts the cards into sections. "You have 2 reservations and 1 request" heads
 * today's arrivals, departures, stays and jobs in time order, then requests; overdue
 * cleans, tasks and payments follow together under "Overdue", oldest first;
 * then each other section over its own cards. Setup is not counted: a business with only setup left reads "Finish
 * setting up to take bookings".
 */
function todaySections(cards: Card[], range: TodayRange, locale: string, category?: TodayCategory) {
  const sizes = new Map<Section, number>()
  for (const card of cards) {
    const key = todaySection(card)
    sizes.set(key, (sizes.get(key) ?? 0) + 1)
  }
  const present = SECTIONS.filter(noun => sizes.has(noun))
  const lead = present.filter(noun => HEADLINE.has(noun)).slice(0, 2)
  const groups: Section[][] = []
  if (lead.length) groups.push(lead)
  if (sizes.has(OVERDUE)) groups.push([OVERDUE])
  groups.push(...present.filter(noun => !lead.includes(noun)).map(noun => [noun]))
  const place = (card: Card) => groups.findIndex(keys => keys.includes(todaySection(card)))
  cards.sort((a, b) => place(a) - place(b) || (a.late ? 0 : a.order[0] - b.order[0]) || a.order[1].localeCompare(b.order[1]) || a.id.localeCompare(b.id))
  const sections = groups.map((keys): TodayHeadingSection => {
    const id = keys[0]!
    const counts = keys.flatMap(key => key === OVERDUE || key === 'setup' ? [] : [{ category: key, count: sizes.get(key)! }])
    return {
      id, count: keys.reduce((total, key) => total + sizes.get(key)!, 0),
      ...(counts.length ? countHeading(counts, range, locale) : { title: id === OVERDUE ? platformText(locale, 'cms.overdue') : null }),
    }
  })
  const title = sections[0]?.title ?? (category ? countHeading([{ category, count: 0 }], range, locale).title
    : cards.some(card => /^(product.create|product.readiness):/.test(card.id)) ? platformText(locale, 'cms_metadata.today.finish_setting_up_to_take_bookings')
      : platformText(locale, range === 'today' ? 'cms_metadata.today.nothing_needs_you_today' : 'cms_metadata.today.nothing_needs_you_in_the_coming_days'))
  return { title, sections }
}

/** What an owner or admin reads of a booking's money, only when there is some: "$1,240 paid", "$200 of $380 paid", "free", a request's price. */
function money(record: BookedRecordInRange, locale: string, now: Date): string | null {
  if (record.unit === 'nights' && record.total_minor === 0) return null
  if (record.unit === 'nights' && isChannelManagedStay(record)) return record.channel === 'direct' ? null : platformText(locale, 'cms_metadata.today.paid_through_channel', { channel: STAY_CHANNEL_LABELS[record.channel] })
  if (record.total_minor === 0) return platformText(locale, 'cms_metadata.today.free')
  const format = (amount: number) => {
    if (!record.currency) throw new Error(`Booking ${record.id} has an amount and no currency`)
    const whole = amount % (10 ** currencyFractionDigits(record.currency)) === 0
    return formatMinorAmount(amount, record.currency, locale, whole ? 0 : undefined)
  }
  if (record.status === 'pending') return record.total_minor === null ? null : format(record.total_minor)
  const { offline_payments_json, online_payments_json } = record
  if (!offline_payments_json || !online_payments_json) return null
  let total = record.total_minor
  let paid: number
  let owes = false
  if (total === null) {
    paid = (JSON.parse(offline_payments_json) as StayPayment[]).reduce((sum, payment) => sum + payment.amount_minor, 0)
      + (JSON.parse(online_payments_json) as StayOnlinePayment[]).reduce((sum, payment) => sum + payment.captured_minor - payment.refunded_minor, 0)
  } else {
    // Whether the guest still owes is the stay's own ledger: a refund the host sent is money given back, not a balance.
    const amounts = stayMoney(ledgerStay(record), {
      offline_payments_json, online_payments_json,
      rent_schedule_json: record.rent_schedule_json, rent_due_day: record.rent_due_day, installments_json: record.installments_json ?? null,
    }, now)
    paid = amounts.paid_minor
    owes = amounts.balance_minor > 0
    if (amounts.ongoing_rent) total = null
  }
  if (paid > 0) return total !== null && owes
    ? platformText(locale, 'cms_metadata.today.paid_of_total_paid', { paid: format(paid), total: format(total) })
    : platformText(locale, 'cms_metadata.today.amount_paid', { amount: format(paid) })
  return null
}


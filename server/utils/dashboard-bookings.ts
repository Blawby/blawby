import { isCurrencyCode } from '~/shared/currencies'
import { currencyFractionDigits } from '../../shared/currencies.ts'
import { formatMinorAmount } from '~/shared/prices'
import type { CalendarCapabilities } from '~/shared/calendar-capabilities'
import type { HomeCalendarViewport, HomeCalendarWindow } from '~/shared/home-calendar-viewport'
import { homeCalendarToday, parseCalendarEditorHomeIds, ALL_HOMES_FIRST_WINDOW_DAYS, ALL_HOMES_PHONE_FIRST_WINDOW_DAYS, ALL_HOMES_PAGE_SIZE, ALL_HOMES_VISIBLE_DESKTOP_DAYS, ALL_HOMES_VISIBLE_PHONE_DAYS, allHomesFirstReadRange, allHomesFirstWindow, allHomesMonthStart } from '~/shared/business-calendar'
import { platformText } from '~/shared/platform-locales'
import { guestConversationPath, bookingEditorPath, calendarReservationPath } from '~/shared/messages-contract'
import { calendarSettingsLink } from '~/shared/calendar-settings'
import { calendarShowsBookingWindow, releasedApp } from '~/server/utils/app-version'
import { applicationLocale } from '~/server/utils/localization'
import { localizedCalendarPresentation, prepareCalendarCapabilities } from '~/server/utils/dashboard-context-service'
import { conversationMemberSql } from '~/server/domain/conversations'
import { listingGrantSql } from '~/server/domain/listing-access'
import { assignedOperationsRoles, roleMatchesSql, rolesAllowing, workspaceManagementRoles } from '~/utils/organization-access'
import type { H3Event } from 'nitro'
import { HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { bound, executeBatch, mergeStatements, withCte, type BatchQuery } from '~/server/db'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import { agreementQueries, bookingAgreementFromRows } from '~/server/domain/agreements'
import { dashboardMemberQuery, dashboardOrganizationRequired, dashboardOrgQueryParam, desktopDashboardRequest, readDashboardMemberResources, prepareOrganizationLocations, type DashboardOrganizationRow, type MemberResources } from '~/server/utils/dashboard-context'
import { readRequiredBody } from '~/server/utils/api-response'
import { localDatesAt, requestNow } from '~/server/utils/request-scope'
import { assignedMemberSql, BATCH_VIEWER, JOINED_VIEWER, bookingOperationsScope, memberAccessPrincipal, roleAllows, withViewer, type MemberAccessPrincipal } from '~/server/utils/member-access'
import { bookedRecordsInRange, type BookedRecordInRange } from '~/server/domain/product-bookings'
import { BOOKING_RECORDS_SQL, bookingDay, guestRequestMappingQuery, guestRequestQuery, requestActions, threadOperationalRecordFromRow, threadOperationalRecordQuery, validateGuestRequest, type BookedRecord } from '~/server/domain/requests'
import { guestReplyAccountQuery, guestReplyDestination, type GuestReplyAccount } from '~/server/domain/guest-threads/operations'
import { pendingStayChangesFromRows, pendingStayChangesQuery } from '~/server/domain/guest-threads/stay-change-requests'
import { TIMED_BOOKING_FIELDS } from '~/server/domain/bookings'
import { calendarStays, canReleaseStayNights, stayEditQueries, prepareStayReservationHome, prepareStayHomeCores, prepareStayCalendar, stayAccessFor, stayCalendarHomeIds, stayDetailFrom, stayDetailSelection, type Stay, type StayAccess, type StayCalendarDue, type StayDetail, type StayExtension, type StayHome, type StayNight, type StayReservationHome } from '~/server/domain/stays'
import { guestThreadChannelQuery, parseGuestThreadChannel, type GuestThreadChannelRow } from '~/server/domain/guest-threads/channel-messages'
import { calendarLocationAccessSql, placesCalendarOf, placesCalendarQueries, placesWindow } from '~/server/domain/places'
import { bookedResourcePhotosQuery, prepareStaffBookingChangeDetails, prepareStaffBookingChangeSessions, prepareStaffBookingDetails } from '~/server/utils/dashboard-booking-details'
import { dashboardStayHomeContext, isChannelManagedStay, STAY_CALENDAR_DAYS, stayGuestFirstName } from '~/shared/bookings'
import { messageListPage } from '~/server/domain/guest-message-schedule'
import { groupMediaPlacements, mediaPlacementsJsonSql, productCoverPlacementIdSql } from '~/server/utils/media-asset-manager'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { productPhotosFromPlacements } from '~/server/utils/media-placement'
import { addLocalDays, isValidCalendarDate, isValidTimezone, localDateAt, formatCalendarDate } from '~/utils/timezone'
import { matchesSearch } from '~/shared/search'

const BUSINESS_CALENDAR_ENDPOINT = '/api/dashboard/bookings/calendar'

export type BookingHome = StayReservationHome
export type TurnoverBookingHome = Pick<StayHome, 'name' | 'internal_name' | 'check_in_time' | 'check_in_end_time' | 'check_out_time' | 'check_in_method' | 'check_in_instructions'>
  & { image_url: string | null }

export function nightBooking<T extends { id: string }>({ id, ...record }: T) {
  return { ...record, booking_id: id, unit: 'nights' as const }
}

function operationalStayDetail({
  guest_phone: _phone, total_minor: _total, monthly_rate_minor: _rate, paid_minor: _paid,
  payments: _payments, online_payments: _online, online_payment: _checkout, installments: _installments,
  refunded_minor: _refunded, balance_minor: _balance, payment_status: _payment_status, ...stay
}: StayDetail) {
  return stay
}

/** A stay a dashboard write saved, as its reader reads it: its money only for whoever reads payments, with the nights a later check-out added and their worth. */
export function savedStayResponse({ extension, ...stay }: StayDetail & { extension?: StayExtension }, canReadPayments: boolean) {
  return canReadPayments ? { booking: nightBooking(stay), ...extension && { extension } } : { booking: nightBooking(operationalStayDetail(stay)) }
}

type StaffStayPrivateField = Exclude<keyof StayDetail, keyof ReturnType<typeof operationalStayDetail>>
export type StaffStayDetail = Omit<StayDetail, StaffStayPrivateField> & Partial<Pick<StayDetail, StaffStayPrivateField>>

/** Released native decoders require both keys. No checkout or linked calendar owns nights now. */
export function dashboardCalendarNight({ minimum_gap: gap, sibling_closure: sibling, ...night }: StayNight, locale: string) {
  return { ...night, sibling_closure: sibling && { ...sibling, reason: platformText(locale, `cms.${sibling.internal_name ? (sibling.code === 'booked' ? 'booked_on_home' : 'blocked_on_home') : (sibling.code === 'booked' ? 'booked_on_unit' : 'blocked_on_unit')}`, { home: sibling.internal_name ?? '' }) }, held_until: null, calendar: null, ...(gap ? { minimum_gap: { from: gap.from, to: gap.to,
    detail: platformText(locale, 'cms.minimum_gap_explanation', { count: gap.nights, minimum: gap.first_minimum }) } } : {}) }
}

function bookingPatchChangesStay(body: Record<string, unknown>) {
  return Object.keys(body).some(field => !TIMED_BOOKING_FIELDS.includes(field))
}

export async function dashboardBookingContext(event: H3Event, action: 'read' | 'update' = 'read', readPatch?: true) {
  const { env, db, session, userId, membership, organizationFrom } = await dashboardMemberQuery(event)
  const bookingId = getRouterParam(event, 'booking_id')
  if (!bookingId) throw new HTTPError({ statusCode: 400, message: 'Booking ID is required' })
  const patch = readPatch ? await readRequiredBody<Record<string, unknown>>(event).then(
    body => ({ body }), (error: unknown) => ({ error }),
  ) : null
  const patchBody = patch && 'body' in patch ? patch.body : undefined
  const changesStay = patchBody ? bookingPatchChangesStay(patchBody) : false
  const stayQueries = changesStay ? stayEditQueries({ query: BATCH_VIEWER.organization, params: [] }, bookingId, patchBody!) : []
  const [memberResult, bookingResult, stayResult, homeResult, ...nightResults] = await executeBatch(db, [
    membership, withViewer(membership, bookingAccessQuery(bookingId)), ...stayQueries.map(query => withViewer(membership, query)),
  ], { operation: 'Read dashboard booking access' })
  const organization = organizationFrom(memberResult?.results[0])
  const { principal, access, booking } = await bookingAccessFrom(event, env, organization, bookingResult, action, readPatch && !changesStay)
  if (patch && 'error' in patch) throw patch.error
  const stayEdit = changesStay ? { current: stayResult?.results[0], homes: homeResult?.results ?? [], nights: nightResults } : undefined
  return { db, env, session, userId, organization, principal, access, bookingId, booking, patchBody, stayEdit }
}

/** The viewer's access to a booking from its access row (bookingAccessQuery): a booking the viewer may not read, or not change, is not found. */
async function bookingAccessFrom(event: H3Event, env: MemberResources['env'], organization: DashboardOrganizationRow, row: D1Result | undefined,
  action: 'read' | 'update', alsoRead?: boolean, allowCleaningCalendar = false) {
  const principal = memberAccessPrincipal(organization, { env, event })
  const workspace = await stayAccessFor(principal, allowCleaningCalendar)
  const booking = row?.results[0] as Pick<BookedRecord, 'unit' | 'status' | 'respond_by' | 'product_id' | 'location_id' | 'product_kind'>
    & { conversation_id: string; conversation_location_id: string | null; can_open_conversation: number; can_read_payments: number; assigned: number; granted: number; cleaning: number; operates: number } | undefined
  const hasReadAccess = booking?.granted || booking?.assigned || workspace.manage || (allowCleaningCalendar && booking?.cleaning)
  const hasUpdateAccess = booking?.operates || booking?.assigned || workspace.manage
  if (!booking || (action === 'read' ? !hasReadAccess : !hasUpdateAccess || (alsoRead && !hasReadAccess))) {
    throw new HTTPError({ statusCode: 404, message: 'Booking not found' })
  }
  const access = !workspace.manage && booking.operates && (action === 'update' || booking.granted || booking.assigned)
    ? { ...workspace, manage: true as const, listingId: booking.product_id, operationalOnly: true }
    : workspace
  return { principal, access, booking }
}

/** Validate a deferred reservation in the page batch without reading its document. */
export function bookingAccessPane(event: H3Event, slug: string, bookingId: string): import('./dashboard-context').MemberPane {
  return { slug, statements: [bookingAccessQuery(bookingId)], async read({ env, organization, rows }) {
    await bookingAccessFrom(event, env, organization, rows[0], 'read')
    return undefined
  } }
}

function bookingAccessQuery(bookingId: string | BatchQuery): BatchQuery {
  const booking = bound(bookingId)
  return {
    query: `SELECT b.id AS booking_id, b.organization_id, b.unit,
        ${JOINED_VIEWER.organizationWide} AS manages,
        ${roleMatchesSql(JOINED_VIEWER.role, rolesAllowing({ payments: ['read'] }))} AS can_read_payments, c.id AS conversation_id, c.location_id AS conversation_location_id, b.status, b.respond_by, b.product_id, b.location_id, b.product_kind,
        ${conversationMemberSql('c', JOINED_VIEWER.user, 'booking')} AS can_open_conversation,
        (${roleMatchesSql(JOINED_VIEWER.role, assignedOperationsRoles)} AND ${assignedMemberSql('b', JOINED_VIEWER.user)}) AS assigned,
        ${listingGrantSql('b.organization_id', 'b.product_id', JOINED_VIEWER.member, 'details', JOINED_VIEWER.role)} AS granted,
        (b.unit = 'nights' AND ${listingGrantSql('b.organization_id', 'b.product_id', JOINED_VIEWER.member, 'cleaning_calendar', JOINED_VIEWER.role)}) AS cleaning,
        ${listingGrantSql('b.organization_id', 'b.product_id', JOINED_VIEWER.member, 'update', JOINED_VIEWER.role)} AS operates
      FROM ${JOINED_VIEWER.join}${BOOKING_RECORDS_SQL} b
      JOIN conversations c ON c.booking_id=b.id AND c.organization_id=b.organization_id AND c.kind='booking'
      WHERE b.organization_id = ${JOINED_VIEWER.organization} AND b.id = ${booking.query}`,
    params: booking.params,
  }
}

const BOOKING_ACCESS_COLUMNS = ['booking_id', 'organization_id', 'unit', 'manages', 'can_read_payments', 'conversation_id', 'conversation_location_id', 'status',
  'respond_by', 'product_id', 'location_id', 'product_kind', 'can_open_conversation', 'assigned', 'granted', 'cleaning', 'operates']

export async function dashboardBookingMoveOptions(event: H3Event) {
  const bookingId = getRouterParam(event, 'booking_id')
  if (!bookingId) throw new HTTPError({ statusCode: 400, message: 'Booking ID is required' })
  const { from, to, location_id: locationId } = getQuery(event)
  const timed = { query: `SELECT booking_id, organization_id FROM booking_access
    WHERE unit = 'slot' AND (manages OR assigned OR operates)` }
  const plan = prepareStaffBookingChangeSessions(timed, bookingId, { from, to, locationId },
    { query: `SELECT ${BOOKING_ACCESS_COLUMNS.join(', ')} FROM booking_access` })
  const context = await readDashboardMemberResources(event, undefined,
    [withCte('booking_access', bookingAccessQuery(bookingId), plan.query, true)])
  const { access, options } = plan.read(context.rows[0]!)
  const { booking } = await bookingAccessFrom(event, context.env, context.organization, access, 'update')
  if (booking.unit === 'nights') throw new HTTPError({ statusCode: 404, message: 'A stay has no sessions to change to', data: { code: 'BOOKING_CHANGE_OPTIONS_NOT_FOUND', field: 'booking_id' } })
  return options()
}

/** What the reservation's own reads take from the access row. */
const BOOKING_SOURCE_COLUMNS = ['booking_id', 'organization_id', 'conversation_id', 'product_id', 'location_id', 'product_kind', 'can_read_payments'] as const

function bookingDetailReadParts(booking: string | BatchQuery, allowCleaningCalendar = false) {
  const access = bookingAccessQuery(booking)
  // The access row is read once, the one row every part is a column of, and a part names its columns: D1 plans a CTE again at each reference.
  // It remains one row even without a matching booking. What the viewer may read of it is decided here, beside it.
  const readable = '(access.manages = 1 OR access.assigned = 1 OR access.granted = 1)'
  const accessRow = { query: `access_row AS MATERIALIZED (SELECT access.*, ${readable} AS readable, ${allowCleaningCalendar ? `(${readable} OR access.cleaning = 1)` : readable} AS turnover,
      (access.unit = 'nights' AND (access.manages = 1 OR (access.operates = 1 AND (access.assigned = 1 OR access.granted = 1)))) AS managed
    FROM (SELECT 1) one LEFT JOIN (${access.query}) access ON 1)`, params: access.params }
  /** The booking as a table a part joins, for a viewer the condition holds for. */
  const booked = (condition: string) => `SELECT ${BOOKING_SOURCE_COLUMNS.map(column => `access_row.${column} AS ${column}`).join(', ')} WHERE ${condition}`
  /** One of its columns, for a viewer the condition holds for. */
  const term = (condition: string, column: typeof BOOKING_SOURCE_COLUMNS[number]) => `CASE WHEN ${condition} THEN access_row.${column} END`
  const photos = withCte('booked', { query: booked('access_row.turnover') }, bookedResourcePhotosQuery('booked'))
  const merge = (parts: BatchQuery[]) => mergeStatements(null, [
    { query: `SELECT ${BOOKING_ACCESS_COLUMNS.map(column => `access_row.${column} AS ${column}`).join(', ')} FROM (SELECT 1) one WHERE access_row.booking_id IS NOT NULL` }, ...parts], [accessRow], ['access_row'])
  return { booked, term, photos, merge }
}

/** The standalone Change form reads the same access row and timed display data as a reservation. */
export function prepareDashboardBookingChangeRead(bookingId: string) {
  const { booked, photos, merge } = bookingDetailReadParts(bookingId)
  const timed = prepareStaffBookingChangeDetails({ query: booked("access_row.readable AND access_row.unit = 'slot'") }, photos)
  const facts = merge(timed.queries)
  return {
    query: facts.query,
    async read(event: H3Event, { env, organization }: Pick<MemberResources, 'env' | 'organization'>, result: D1Result) {
      const [access, ...details] = facts.read(result)
      const { booking } = await bookingAccessFrom(event, env, organization, access, 'read')
      return booking.unit === 'slot' ? timed.read(details, applicationLocale(event)) : null
    },
  }
}

type StayDatesRow = Pick<Stay, 'starts_at' | 'ends_at' | 'timezone' | 'adults' | 'children' | 'infants' | 'currency' | 'total_minor' | 'monthly_rate_minor' | 'version'>
  & { check_in_time: StayHome['check_in_time']; rent_settings_json: string | null }

/** The dates editor reads the stay's current terms and its home's check-in time. */
export function prepareDashboardBookingDatesRead(bookingId: string) {
  const { booked, merge } = bookingDetailReadParts(bookingId)
  const facts = merge([{ query: `WITH stay AS (${booked("access_row.readable AND access_row.unit = 'nights'")})
    SELECT b.starts_at, b.ends_at, b.timezone, b.adults, b.children, b.infants, b.currency, b.total_minor, b.monthly_rate_minor, b.version, b.rent_settings_json, c.check_in_time
    FROM stay
    JOIN bookings b ON b.organization_id = stay.organization_id AND b.id = stay.booking_id
    JOIN product_stay_configs h ON h.organization_id = stay.organization_id AND h.product_id = stay.product_id
    JOIN product_booking_configs c ON c.organization_id = stay.organization_id AND c.product_id = stay.product_id` }])
  return {
    query: facts.query,
    async read(event: H3Event, member: Pick<MemberResources, 'env' | 'organization'>, result: D1Result) {
      const [accessRows, dates] = facts.read(result)
      const { access, booking: scope } = await bookingAccessFrom(event, member.env, member.organization, accessRows, 'read')
      const row = dates?.results[0] as StayDatesRow | undefined
      if (!access.manage || !row) throw new HTTPError({ statusCode: 404, message: 'This reservation has no dates to change' })
      const { check_in_time, total_minor, monthly_rate_minor, rent_settings_json, ...booking } = row
      if (booking.adults === null || booking.children === null || booking.infants === null || total_minor === null || booking.currency === null) {
        throw new Error(`Stay ${bookingId} has no party breakdown or total`)
      }
      return { booking: { ...booking, ...(scope.can_read_payments ? { total_minor, monthly_rate_minor } : {}), unit: 'nights' as const, check_in_date: bookingDay(booking.starts_at, booking.timezone),
        check_out_date: bookingDay(booking.ends_at, booking.timezone) }, home: { check_in_time }, rent_settings_json, may_overbook: !access.operationalOnly }
    },
  }
}

/** The staff reservation in one round trip: membership, the access row and every reservation fact. */
export function prepareDashboardBookingRead(booking: string | BatchQuery, now: string, timedOnly = false, allowCleaningCalendar = false) {
  const { booked, term, photos, merge } = bookingDetailReadParts(booking, allowCleaningCalendar)
  const timed = prepareStaffBookingDetails({ query: booked("access_row.readable AND access_row.unit = 'slot'") }, photos, now)
  // A readable stay supplies its record and home to the member who looks after it; only a managed stay supplies its conversation.
  const stay = (column: Parameters<typeof term>[1]) => term("access_row.turnover AND access_row.unit = 'nights'", column)
  const managed = (column: Parameters<typeof term>[1]) => ({ sql: term('access_row.managed', column) })
  const home = timedOnly ? undefined : prepareStayReservationHome({ organizationId: { sql: stay('organization_id') }, productId: { sql: stay('product_id') } })
  const organizationId = managed('organization_id')
  const conversationId = managed('conversation_id')
  const stayQueries = home ? [
    stayDetailSelection({ query: stay('organization_id') }, { query: stay('booking_id') }, true), home.queries[0]!,
    guestRequestQuery(conversationId, organizationId, 'booking'),
    guestRequestMappingQuery(conversationId, organizationId),
    guestThreadChannelQuery(conversationId, organizationId),
    guestReplyAccountQuery({ query: `SELECT user_id FROM conversations WHERE id = ${conversationId.sql} AND organization_id = ${organizationId.sql}` }),
    threadOperationalRecordQuery({ sql: term("access_row.managed AND access_row.status = 'pending' AND access_row.respond_by IS NOT NULL", 'conversation_id') }, undefined, now),
    pendingStayChangesQuery({ bookingId: managed('booking_id'), conversationId, organizationId, userId: { sql: BATCH_VIEWER.user } }),
  ] : []
  // The booking's agreement rides in the same round trip, for any booking the viewer may read.
  const agreement = agreementQueries({ booking: { sql: term('access_row.readable', 'booking_id'), params: [] }, organization: { sql: term('access_row.readable', 'organization_id'), params: [] } }, true)
  const facts = merge([...timed.queries, ...stayQueries, ...agreement])
  // The statement reads the viewer through BATCH_VIEWER, whose membership the caller's batch reads; the access row is its first part.
  return {
    queries: [facts.query],
    read: ([merged]: D1Result[]) => facts.read(merged!),
    timed, home, photosAt: 1 + timed.queries.indexOf(photos), stayOffset: 1 + timed.queries.length, agreementOffset: 1 + timed.queries.length + stayQueries.length,
  }
}

export async function dashboardBookingDetails(event: H3Event, record?: { orgSlug: string; bookingId: string }) {
  const bookingId = record?.bookingId ?? getRouterParam(event, 'booking_id')
  if (!bookingId) throw new HTTPError({ statusCode: 400, message: 'Booking ID is required' })
  const plan = prepareDashboardBookingRead(bookingId, requestNow(event).toISOString(), false, true)
  const resources = await readDashboardMemberResources(event, { slug: record?.orgSlug }, plan.queries)
  return dashboardBookingDetailsFrom(event, resources, bookingId, plan, plan.read(resources.rows), 'api')
}

/** The staff reservation from its plan's rows (`plan.read`) under the viewer's membership, whether this request's batch read them or the dashboard page's. */
export async function dashboardBookingDetailsFrom(
  event: H3Event, { env, db, session, organization }: Pick<MemberResources, 'env' | 'db' | 'session' | 'organization'>,
  bookingId: string, plan: ReturnType<typeof prepareDashboardBookingRead>, rows: D1Result[], surface: 'api' | 'document',
) {
  const { access, booking } = await bookingAccessFrom(event, env, organization, rows[0], 'read', undefined, surface === 'api')
  const viewer = { userId: session.user.id, verifiedEmail: session.user.emailVerified ? session.user.email : null, canManage: Boolean(access.manage || booking.operates || booking.assigned), guest: false }
  const agreementOf = () => bookingAgreementFromRows(env, rows.slice(plan.agreementOffset), viewer, { userId: session.user.id, name: session.user.name }, applicationLocale(event))
  if (booking.unit === 'slot') {
    const facts = rows.slice(1, plan.stayOffset)
    const canReadPayments = await roleAllows({ ...organization, permissions: { payments: ['read'] } })
    return { booking: { ...await plan.timed.read(db, env, facts, canReadPayments, applicationLocale(event)), ...await agreementOf() }, manage: access.manage }
  }
  if (!plan.home) throw new HTTPError({ statusCode: 404, message: 'This booking cannot be changed' })
  const [stayRows, houseRows, threadRows, mapping, channelRows, accountRows, operations, changes] = rows.slice(plan.stayOffset, plan.agreementOffset)
  // The released booking API uses a managed-stay decoder with required payment fields and a separate turnover decoder.
  if (!access.manage || (surface === 'api' && !booking.can_read_payments)) {
    const house = houseRows!.results[0] as TurnoverBookingHome | undefined
    if (!house) throw new Error('The booking has no home')
    const { name, internal_name, check_in_time, check_in_end_time, check_out_time, check_in_method, check_in_instructions } = house
    const photos = productPhotosFromPlacements(groupMediaPlacements(rows[plan.photosAt]!.results, [booking.product_id]))
    const cleaning = booking.cleaning && !booking.granted && !booking.assigned && !access.manage
    const home: TurnoverBookingHome = { name, internal_name, check_in_time, check_in_end_time, check_out_time,
      check_in_method: cleaning ? null : check_in_method, check_in_instructions: cleaning ? null : check_in_instructions,
      image_url: mediaStillUrl(photos.get(booking.product_id)?.[0]) }
    // stayDetailFrom keeps a turnover's fields when the viewer does not manage the stay.
    return { booking: nightBooking(stayDetailFrom({ ...access, manage: false, userId: session.user.id }, stayRows!.results[0], requestNow(event), applicationLocale(event))), manage: false as const, home }
  }
  const stay = stayDetailFrom(access, stayRows!.results[0], requestNow(event), applicationLocale(event))
  const home = await plan.home.read(env, [houseRows!, rows[plan.photosAt]!], { showLocation: true, showArrival: true })
  const threadRow = threadRows!.results[0] as Record<string, unknown> | undefined
  if (!threadRow) throw new Error('The booking has no guest conversation')
  const thread = await validateGuestRequest(db, threadRow, Boolean(mapping!.results.length))
  if (thread.booking_id !== bookingId) throw new Error('The booking has no guest conversation')
  const channel = channelRows!.results[0] as GuestThreadChannelRow | undefined
  const account = (accountRows!.results[0] as GuestReplyAccount | undefined) ?? null
  const canMessageGuest = !thread.blocked_at && (await guestReplyDestination(db, thread, channel ? parseGuestThreadChannel(channel) : null, account)).channel !== null

  const channelOwned = isChannelManagedStay(stay)
  const releaseNights = canReleaseStayNights(stay)
  const operationalRecord = stay.request_status && !releaseNights ? threadOperationalRecordFromRow(operations!.results[0]) : null
  if (stay.request_status && !releaseNights && !operationalRecord) throw new Error('The conversation has no booking')
  // A confirmed stay that has not ended moves to another home, a channel's reservation too.
  const movable = stay.status === 'confirmed' && !stay.request_status && (stay.actual_check_out_date ?? stay.check_out_date) > localDateAt(new Date(), stay.timezone) ? ['move_home'] : []
  const available_actions = releaseNights ? ['release_nights', ...movable] : operationalRecord ? requestActions(operationalRecord, new Date().toISOString())
    : stay.status === 'cancelled' ? [] : channelOwned ? movable : ['edit', 'cancel', ...movable]
  const pending_changes = stay.channel === 'airbnb' && channelOwned && changes!.results.length
    ? pendingStayChangesFromRows(changes!.results, bookingId, applicationLocale(event), Boolean(booking.can_read_payments))
    : []
  const { deposit, ...agreement } = await agreementOf()
  const details: ReturnType<typeof nightBooking<StaffStayDetail>> & { deposit?: typeof deposit } = booking.can_read_payments
    ? nightBooking({ ...stay, deposit }) : nightBooking(operationalStayDetail(stay))
  return { booking: { ...details, available_actions, pending_changes, ...agreement }, manage: true, home: { ...home, image_url: home.photo_urls[0] ?? null }, can_message_guest: canMessageGuest, can_open_guest_conversation: Boolean(booking.can_open_conversation),
    may_overbook: !access.operationalOnly }
}

/** `location_id` is the Android app's: its All Homes opens at one location (CalendarScreen.kt), and refuses a scope whose window drops it. */
interface CalendarScopeQuery { org?: unknown; location_id?: unknown; from?: unknown; month?: string; q?: unknown; pagination?: unknown }
interface BookingListQuery { org?: unknown; location_id?: unknown; product_id?: unknown; from?: unknown; unit?: unknown; to?: unknown; include_cancelled?: unknown; product_ids?: unknown; cursor?: unknown }

function calendarScope(query: BookingListQuery) {
  const productId = query.product_id
  if (productId !== undefined && (typeof productId !== 'string' || !productId.trim())) throw new HTTPError({ statusCode: 422, message: 'Invalid product ID' })
  const locationId = query.location_id
  if (locationId !== undefined && (typeof locationId !== 'string' || !locationId.trim())) throw new HTTPError({ statusCode: 422, message: 'Choose a valid location', data: { code: 'INVALID_BOOKING_FILTER', field: 'location_id' } })
  return { productId, locationId }
}

function bookingListWindow(query: BookingListQuery) {
  const { unit, from, to } = query
  if (unit !== undefined && unit !== 'slot' && unit !== 'nights') throw new HTTPError({ statusCode: 422, message: 'Invalid booking unit' })
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to) || to <= from) {
    throw new HTTPError({ statusCode: 422, message: 'Choose calendar dates with to after from' })
  }
  const scope = calendarScope(query)
  const productIds = query.product_ids === undefined ? undefined : parseCalendarHomeIds(query.product_ids)
  if (productIds && (unit !== 'nights' || scope.productId)) throw new HTTPError({ statusCode: 422, message: 'Choose one home selection' })
  return { unit, from, to, ...scope, productIds, includeCancelled: query.include_cancelled === 'true' }
}

function parseCalendarHomeIds(input: unknown): string[] {
  const ids = parseCalendarEditorHomeIds(input)
  if (!ids) throw new HTTPError({ statusCode: 422, message: 'Choose one distinct list of homes', data: { code: 'INVALID_BOOKING_FILTER', field: 'product_ids' } })
  return ids
}

function calendarLocationQuery(locationId: string): BatchQuery {
  return { query: `SELECT l.id FROM business_locations l WHERE l.organization_id = ${BATCH_VIEWER.organization} AND l.id = ?
    AND ${calendarLocationAccessSql('l', BATCH_VIEWER.user)}`, params: [locationId] }
}

type BookingWindow = ReturnType<typeof bookingListWindow>
type HomesWindow = Partial<BookingWindow> & Pick<BookingWindow, 'from' | 'to' | 'unit' | 'includeCancelled'> & { priceLabels?: boolean; page?: { after?: [string, string]; size: number }; search?: string }

function homesCursor(value: unknown): [string, string] | undefined {
  if (value === undefined) return undefined
  const invalid = () => new HTTPError({ statusCode: 422, message: 'Choose a valid calendar cursor' })
  if (typeof value !== 'string' || value.length > 2000) throw invalid()
  let cursor: unknown
  try { cursor = JSON.parse(value) } catch { throw invalid() }
  if (!Array.isArray(cursor) || cursor.length !== 2 || !cursor.every(key => typeof key === 'string' && key.length > 0)) throw invalid()
  return [cursor[0], cursor[1]]
}

function homeSearch(value: unknown) {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length > 200) throw new HTTPError({ statusCode: 422, message: 'Search for up to 200 characters' })
  return value.trim()
}

/** A visit's booking as the bookings list and the host Calendar show it, from the one read of booked records. */
function timedBookings(records: BookedRecordInRange[], { productId, from, to }: Pick<HomesWindow, 'productId' | 'from' | 'to'>) {
  return records.flatMap((record) => {
    const day = localDateAt(new Date(record.starts_at), record.timezone)
    if (record.unit !== 'slot' || day < from || day >= to || (productId && record.product_id !== productId)) return []
    const { id, unit, product_id, product_kind, product_name, location_title, guest_name, status, starts_at, ends_at, timezone } = record
    return [{ booking_id: id, unit, product_id, product_kind, name: product_name, location_title, guest_name, status, starts_at, ends_at, timezone }]
  })
}

export async function dashboardBookingList(event: H3Event, query: BookingListQuery) {
  const window = bookingListWindow(query)
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const capabilities = prepareCalendarCapabilities({ query: BATCH_VIEWER.organization, params: [] }, { sql: BATCH_VIEWER.user }, applicationLocale(event))
  const locations = prepareOrganizationLocations(BATCH_VIEWER, true)
  const calendarHomes = window.productIds
    ? { query: 'SELECT value FROM json_each(?)', params: [d1JsonStringSet(window.productIds)] }
    : undefined
  const { env, organization, rows: [booked, ...placeRows] } = await readDashboardMemberResources(event, { slug }, [
    bookedRecordsInRange(BATCH_VIEWER, { ...window, calendarHomes, cancelled: window.includeCancelled, includeAssignedStays: true, includeCleaningCalendar: true, includePayments: true, includeOverbooking: window.unit !== 'slot' }),
    ...locations.queries, capabilities.query,
  ])
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }), true)
  const records = (booked!.results as BookedRecordInRange[]).filter(record => !window.locationId || record.location_id === window.locationId)
  const stays = window.unit === 'slot' ? [] : calendarStays(records, access.manage, window, record => !window.productId || record.product_id === window.productId)
  return { bookings: [...(window.unit === 'nights' ? [] : timedBookings(records, window)), ...stays], manage: access.manage,
    calendar: capabilities.read(placeRows.at(-1)!), locations: locations.read(placeRows.slice(0, -1), organization.id).locations }

}

/**
 * Bookings found by who made them or what was booked, across every date,
 * newest first (#2103): the web calendar's and the app's booking search. The
 * reader sees what the booked records already let them read in full.
 */
export function prepareDashboardBookingSearch(query: { q?: unknown; limit?: unknown; offset?: unknown }, includeCleaningCalendar = false) {
  const q = typeof query.q === 'string' ? query.q.trim() : ''
  if (!q || q.length > 200) throw new HTTPError({ statusCode: 422, message: 'Search for 1 to 200 characters', data: { code: 'INVALID_SEARCH', field: 'q' } })
  const limit = query.limit === undefined ? 20 : Number(query.limit)
  const offset = query.offset === undefined ? 0 : Number(query.offset)
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new HTTPError({ statusCode: 422, message: 'limit must be 1 to 50', data: { code: 'INVALID_LIMIT', field: 'limit' } })
  if (!Number.isInteger(offset) || offset < 0) throw new HTTPError({ statusCode: 422, message: 'offset must be 0 or more', data: { code: 'INVALID_OFFSET', field: 'offset' } })
  const found = bookedRecordsInRange(BATCH_VIEWER, {
    search: { q, limit: limit + 1, offset }, cancelled: true, includeAssignedStays: true, includeCleaningCalendar,
    includeStaySegments: false, sessionConversations: false,
  })
  // Each result carries the cover photo of what was booked, so its card shows the home; never the business's logo in its place.
  const pictures = mediaPlacementsJsonSql({ organizationId: { sql: BATCH_VIEWER.organization }, ownerType: 'product',
    owners: { placementIds: `SELECT ${productCoverPlacementIdSql(BATCH_VIEWER.organization, 'searched.product_id')} AS id`, driveFromIds: true } })
  const statement = { query: `SELECT searched.*, ${pictures.query} AS product_pictures FROM (${found.query}) searched ORDER BY searched.starts_at DESC, searched.id`,
    params: [...pictures.params ?? [], ...found.params ?? []] }
  return { query: statement, read(result: D1Result, input: { manage: boolean; slug: string; locale: string; organizationId: string; native?: boolean }) {
    const { items, pagination } = messageListPage(result.results as Array<BookedRecordInRange & { product_pictures: string }>, { limit, offset })
    return {
      bookings: items.map(({ product_pictures, ...record }) => ({
        image_url: mediaStillUrl(groupMediaPlacements(JSON.parse(product_pictures) as unknown[]).get(record.product_id)?.[0]),
        booking_id: record.id, unit: record.unit, status: record.status, product_id: record.product_id, product_kind: record.product_kind, product_name: record.product_name,
        status_label: record.status === 'confirmed' ? null : platformText(input.locale, record.status === 'pending' ? 'cms_metadata.registry.pending_331551' : 'cms.cancelled'),
        // The web opens the guest's thread for a cleaner, who has no reservation page, and nothing for one outside the thread; the released apps open the turnover.
        ...(input.native ? { to: bookingEditorPath(input.slug, record.id) } : record.viewer_can_read_details ? { to: calendarReservationPath(input.slug, record.id) }
          : record.viewer_seated && record.conversation_id ? { to: guestConversationPath(input.slug, record.conversation_id) } : {}),
        location_title: record.location_title,
        // A member who looks after a home reads its guest by first name, as its turnover does.
        guest_name: record.unit === 'nights' && !input.manage ? stayGuestFirstName(record.guest_name) : record.guest_name,
        channel: record.viewer_can_read_details ? record.channel : null, starts_at: record.starts_at, ends_at: record.ends_at, timezone: record.timezone,
        day: bookingDay(record.starts_at, record.timezone),
        ...(record.unit === 'nights' ? { end_day: bookingDay(record.ends_at, record.timezone) } : {}),
        conversation_id: record.viewer_seated ? record.conversation_id : null,
      })),
      pagination,
    }
  } }
}

export async function dashboardBookingSearch(event: H3Event, query: { q?: unknown; limit?: unknown; offset?: unknown }) {
  const plan = prepareDashboardBookingSearch(query, true)
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw dashboardOrganizationRequired()
  const { env, organization, rows: [records] } = await readDashboardMemberResources(event, { slug }, [plan.query])
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }), true)
  return plan.read(records!, { manage: access.manage, slug: organization.slug, locale: applicationLocale(event), organizationId: organization.id, native: releasedApp(event) })
}

/**
 * The host Calendar's places: one D1 round trip after the session, as
 * Messages reads its inbox. The batch's first statement is the membership,
 * read by the organization's slug, and every other statement names the
 * organization through that slug.
 */
async function dashboardPlacesCalendar(event: H3Event, window: BookingWindow, orgSlug?: string, locationId?: string, q = '') {
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const capabilities = prepareCalendarCapabilities({ query: BATCH_VIEWER.organization, params: [] }, { sql: BATCH_VIEWER.user }, applicationLocale(event))
  const days = placesWindow(window)
  const only = locationId ? { kind: 'location' as const, id: locationId } : undefined
  const { env, organization, rows: [records, ...places] } = await readDashboardMemberResources(event, { slug }, [
    bookedRecordsInRange(BATCH_VIEWER, { ...window, timedLocationId: locationId, cancelled: window.includeCancelled, includeCalendarGrants: true }),
    ...placesCalendarQueries({ query: BATCH_VIEWER.organization, params: [] }, { sql: BATCH_VIEWER.user }, days, only), capabilities.query,
  ])
  const principal = memberAccessPrincipal(organization, { env, event })
  await stayAccessFor(principal)
  const calendar = await placesCalendarOf(principal, applicationLocale(event), days, places.slice(0, -1), only)
  return { calendar: capabilities.read(places.at(-1)!), from: window.from, to: window.to, bookings: timedBookings(records!.results as BookedRecordInRange[], window), homes: [],
    places: calendar.places.filter(({ place }) => matchesSearch(q, [place.name, place.detail])), manage: calendar.manage }
}

/** The calendar's records, optional full home context and Better Auth session share one batch. */
async function dashboardHomesCalendar(event: H3Event, window: HomesWindow, orgSlug?: string, includeHomes = false) {
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const homes = prepareHomesCalendar(event, window, slug, includeHomes)
  const capabilities = prepareCalendarCapabilities({ query: BATCH_VIEWER.organization, params: [] }, { sql: BATCH_VIEWER.user }, applicationLocale(event))
  const { env, organization, rows } = await readDashboardMemberResources(event, { slug }, [...homes.queries, capabilities.query], window.page ? { singleStatement: true } : undefined)
  const calendar = capabilities.read(rows.at(-1)!)
  // The homes' own documents stay with the people who operate them.
  const principal = memberAccessPrincipal(organization, { env, event })
  const access = await stayAccessFor(principal, calendar.has_homes && !includeHomes)
  const prices = await readsPrices(principal)
  return homes.read(rows.slice(0, -1), calendar, access, prices)
}

/** A cleaner's calendar has no prices, booking rules, channel outcomes (which name the minimums) or steps left to publish a home. */
const readsPrices = async (principal: MemberAccessPrincipal) => await bookingOperationsScope(principal) !== null

/** A window of the homes calendar as statements for the caller's batch and the reader of their rows. */
function prepareHomesCalendar(event: H3Event, window: HomesWindow, slug: string, includeHomes = false) {
  const plan = prepareStayCalendar({ ...window, coverPhotoOnly: true, productId: window.productId ?? null, showBookingWindow: calendarShowsBookingWindow(event),
    cancelled: window.unit !== 'nights' && window.includeCancelled, includeTimed: window.unit !== 'nights', explainMinimumGaps: window.unit === 'nights' })
  // The released iPhone app's night sheet reads the chosen homes' own settings with their nights. Its decoder names photos, and nothing in it reads one.
  const context = includeHomes ? prepareStayHomeCores(plan.homes) : null
  const location = window.locationId ? calendarLocationQuery(window.locationId) : null
  const queries = [...plan.queries, ...(context?.queries ?? []), ...(location ? [location] : [])]
  // `shown` narrows what was read to the dates the document carries, for a read whose dates were chosen before the business's timezone was known.
  return { queries, read: (rows: MemberResources['rows'], capabilities: CalendarCapabilities, access: StayAccess, prices: boolean, shown: { from: string; to: string; anchor?: string } = window) => {
    const calendar = plan.read(rows.slice(0, plan.queries.length), access.manage)
    if (location && !calendar.homes.length && !rows.at(-1)!.results.length) {
      throw new HTTPError({ statusCode: 404, message: 'This location is not available in the workspace calendar' })
    }
    if (window.productIds && window.productIds.length !== calendar.homes.length) {
      throw new HTTPError({ statusCode: 404, message: 'A selected home is not available in this workspace calendar', data: { code: 'PRODUCT_NOT_FOUND' } })
    }
    if (window.productId && !calendar.homes.length && !window.search) throw new HTTPError({ statusCode: 404, message: 'That place to stay is not in this organization', data: { code: 'PRODUCT_NOT_FOUND' } })
    const locale = applicationLocale(event)
    // The released app opens only the native screens these addresses name, and its decoder requires each home's and night's minimum.
    const native = releasedApp(event)
    const readable = new Set(calendar.records.filter(record => record.viewer_can_read_details).map(record => record.id))
    const homes = calendar.homes.map(({ home, nights, listing_status, can_edit_nights }) => {
      const query = new URLSearchParams({ org: slug, unit: 'nights', product_id: home.product_id,
        ...(window.locationId ? { location_id: window.locationId } : {}) })
      // The apps' own calendars open one home at this address; on the web a home's name opens its calendar settings.
      const place = { product_id: home.product_id, ...(window.locationId ? { location_id: window.locationId } : {}) }
      const route = `/dashboard/${encodeURIComponent(slug)}/calendar?${new URLSearchParams(place)}`
      const to = native ? route + '&month=' + (shown.anchor ?? shown.from).slice(0, 7) : access.manage && !access.operationalOnly ? calendarSettingsLink(slug, place, '/stay').to : undefined
      return {
        home: prices ? home : { ...home, base_price_minor: null, calendar_rules: null, ...(native ? {} : { min_nights: undefined }) }, ...(prices ? { status_label: platformText(locale, `cms.${listing_status.status}`), status_tone: listing_status.tone } : {}), currency_fraction_digits: currencyFractionDigits(home.currency),
        nights: nights.filter(night => night.date >= shown.from && night.date < shown.to).map(night => prices ? dashboardCalendarNight(night, locale)
          : { ...dashboardCalendarNight({ ...night, price_minor: null, max_stay: null, minimum_gap: undefined, channel: null }, locale), ...(native ? {} : { min_stay_arrival: undefined }) }), ...(to ? { to } : {}),
        ...(can_edit_nights ? { night_editor: {
          path: `/api/dashboard/stay-homes/${encodeURIComponent(home.product_id)}/nights?${new URLSearchParams({ org: slug, ...(window.locationId ? { location_id: window.locationId } : {}) })}`,
          to: native ? route : `/dashboard/${encodeURIComponent(slug)}/calendar/nights`, method: 'PUT' as const, readback: BUSINESS_CALENDAR_ENDPOINT + '?' + query, can_edit_price: access.manage && !access.operationalOnly,
        } } : {}),
      }
    })
    const records = new Map(calendar.records.map(record => [record.id, record]))
    const now = requestNow(event)
    const today = localDatesAt(now)
    const labelled = <T extends (typeof calendar.stays)[number]>(stay: T) => {
      const count = stay.adults + stay.children
      const record = records.get(stay.booking_id)!
      const day = today(record.timezone)
      const hosting = bookingDay(record.starts_at, record.timezone) <= day && day < (record.actual_check_out_date ?? bookingDay(record.ends_at, record.timezone))
        && (record.starts_at.length === 10 || record.starts_at <= now.toISOString())
      const status_label = platformText(locale, record.request_status ? `stay.${record.request_status}`
        : stay.status === 'pending' ? 'cms_metadata.registry.pending_331551' : hosting ? 'stay.currently_hosting' : 'cms.confirmed')
      const { total_minor, dues: unpaid, ...shown } = stay
      let total_label: string | undefined
      let dues: Array<Omit<StayCalendarDue, 'amount_minor' | 'due_on'> & { label: string }> | undefined
      if (total_minor !== undefined) {
        const currency = record.currency
        if (!isCurrencyCode(currency)) throw new Error(`Reservation ${stay.booking_id} has no currency`)
        total_label = formatMinorAmount(total_minor, currency, locale)
        // What is owed now reads "$2,912 due"; a part not yet due names its day, "$2,912 due Feb 15".
        dues = unpaid?.map(({ amount_minor, due_on, ...due }) => ({ ...due, label: due.owed
          ? platformText(locale, 'stay.value_due', { value: formatMinorAmount(amount_minor, currency, locale, 'omit_whole_fraction') })
          : platformText(locale, 'stay.value_due_on_date', { value: formatMinorAmount(amount_minor, currency, locale, 'omit_whole_fraction'), date: formatCalendarDate(due_on, locale, { month: 'short', day: 'numeric' }) }) }))
      }
      return { ...shown, ...(total_minor !== undefined ? { total_minor } : {}), ...(record.segments_json ? { version: record.version } : {}), accessibility_label: stay.guest_name || platformText(locale, 'cms.reserved'), label: stayGuestFirstName(stay.guest_name) || platformText(locale, 'cms.reserved'), guest_count_label: platformText(locale, 'cms_metadata.stay.value_guest_value_guests', { count, value: count }),
        ...(readable.has(stay.booking_id) ? { status_label, total_label, ...(dues?.length ? { dues } : {}), to: (native ? bookingEditorPath : calendarReservationPath)(slug, stay.booking_id) }
          : native ? { to: bookingEditorPath(slug, stay.booking_id) } : stay.conversation_id ? { to: guestConversationPath(slug, stay.conversation_id) } : {}) }
    }
    // A stay that checks out on the first morning is in the window: without it the grid takes a stay it already had as cancelled.
    const inWindow = (stay: { check_in_date: string; check_out_date: string }) => stay.check_in_date < shown.to && stay.check_out_date >= shown.from
    const stays = calendar.stays.filter(inWindow).map(labelled)
    // A guest moved partway through a stay is drawn on each home they slept at; `bookings` keeps one row per stay for the released apps.
    const segments = calendar.segments.filter(inWindow).map(labelled)
    const inventory = { calendar: capabilities, from: shown.from, to: shown.to, homes, places: [],
      manage: access.manage, presentation: localizedCalendarPresentation(locale),
      ...(context ? { home_context: { homes: context.read(rows.slice(plan.queries.length, plan.queries.length + context.queries.length)).map(dashboardStayHomeContext), manage: access.manage } } : {}),
    }
    if (window.unit === 'nights') {
      const last = homes.at(-1)?.home
      const viewport = { ...inventory, bookings: stays, ...(segments.length ? { segments } : {}), ...(window.page ? { pagination: {
        next_cursor: calendar.hasNextHome && last ? JSON.stringify([last.internal_name, last.product_id]) : null,
        ...(window.page.after ? {} : { total: calendar.homeCount }),
      } } : {}) }
      if (!window.priceLabels) return viewport
      return { ...viewport, price_labels: calendarPriceLabels(homes, locale) } satisfies HomeCalendarWindow
    }
    return { ...inventory, bookings: [
      ...timedBookings(calendar.records.filter(record => !window.locationId || record.location_id === window.locationId), window), ...stays,
    ] }
  } }
}

function calendarPriceLabels(homes: HomeCalendarWindow['homes'], locale: string): HomeCalendarWindow['price_labels'] {
  const labels: HomeCalendarWindow['price_labels'] = {}
  for (const { home: { currency }, nights } of homes) {
    const prices = labels[currency] ??= {}
    for (const { price_minor, booking_id } of nights) {
      if (price_minor === null || booking_id || prices[price_minor]) continue
      prices[price_minor] = { visible: formatMinorAmount(price_minor, currency, locale, 'omit_whole_fraction'), spoken: formatMinorAmount(price_minor, currency, locale, 'spoken') }
    }
  }
  return labels
}

export async function dashboardBookingCalendar(event: H3Event, query: BookingListQuery & { view?: unknown; include_homes?: unknown; place_kind?: unknown; q?: unknown }, orgSlug?: string) {
  if (orgSlug && query.org !== undefined && query.org !== orgSlug) throw new HTTPError({ statusCode: 400, message: 'Choose one calendar workspace' })
  const window = bookingListWindow(query)
  const paged = query.view === 'homes_page'
  if (paged && (window.unit !== 'nights' || window.productIds || query.include_homes !== undefined) || (!paged && query.cursor !== undefined)) {
    throw new HTTPError({ statusCode: 422, message: 'Choose a valid calendar page' })
  }
  if (window.to > addLocalDays(window.from, STAY_CALENDAR_DAYS)) {
    throw new HTTPError({ statusCode: 422, message: `Choose at most ${STAY_CALENDAR_DAYS} calendar days`, data: { code: 'INVALID_BOOKING_FILTER', field: 'to' } })
  }
  if (query.include_homes !== undefined && query.include_homes !== 'true') throw new HTTPError({ statusCode: 400, message: 'include_homes must be true', data: { code: 'INVALID_CALENDAR_CONTEXT', field: 'include_homes' } })
  if (query.include_homes !== undefined && !window.productIds) throw new HTTPError({ statusCode: 422, message: 'Choose the homes to include', data: { code: 'INVALID_CALENDAR_CONTEXT', field: 'product_ids' } })
  if (query.place_kind !== undefined && (query.place_kind !== 'location' || window.unit !== 'slot' || !window.locationId || window.productId)) {
    throw new HTTPError({ statusCode: 422, message: 'Choose a calendar location', data: { code: 'INVALID_BOOKING_FILTER', field: 'place_kind' } })
  }
  if (query.q !== undefined && (typeof query.q !== 'string' || window.unit !== 'slot' && !paged)) throw new HTTPError({ statusCode: 422, message: 'Search places by one text', data: { code: 'INVALID_SEARCH', field: 'q' } })
  if (window.unit === 'slot') return dashboardPlacesCalendar(event, window, orgSlug, query.place_kind === 'location' ? window.locationId : undefined, query.q)
  return dashboardHomesCalendar(event, { ...window, priceLabels: paged || query.view === 'all_homes',
    ...(paged ? { page: { after: homesCursor(query.cursor), size: ALL_HOMES_PAGE_SIZE }, search: homeSearch(query.q) } : {}) },
  orgSlug, query.include_homes === 'true')
}

/** The setup link of an All Homes calendar with no homes reads the stored connection state; Airbnb Integrations verifies the channel. */
function calendarAirbnbSetupQuery(): BatchQuery {
  return {
    query: `SELECT EXISTS (
      SELECT 1 FROM channex_connections WHERE organization_id = workspace.id AND status <> 'not_connected'
    ) AS started
    FROM organization workspace
    WHERE workspace.id = ${BATCH_VIEWER.organization} AND workspace.vertical = 'lodging'
      AND ${roleMatchesSql(BATCH_VIEWER.role!, workspaceManagementRoles)}
      AND ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ integrations: ['update'] }))}`,
  }
}

export async function readCalendarPlacePresence(event: H3Event, query: CalendarScopeQuery, orgSlug?: string) {
  const scope = prepareCalendarPlacePresence(event, query, orgSlug, query.pagination === 'grid')
  const capabilities = prepareCalendarCapabilities({ query: BATCH_VIEWER.organization, params: [] }, { sql: BATCH_VIEWER.user }, applicationLocale(event))
  const source = await readDashboardMemberResources(event, { slug: scope.slug }, [...scope.statements, capabilities.query])
  return scope.read({ ...source, rows: source.rows.slice(0, -1) }, capabilities.read(source.rows.at(-1)!))
}

/** The homes grid's scope and first window as statements of the caller's membership batch; the calendar page's batch carries them too. */
export function prepareCalendarPlacePresence(event: H3Event, query: CalendarScopeQuery, orgSlug?: string, paged = false) {
  const slug = orgSlug ?? dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Choose a workspace', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  if (orgSlug && query.org !== undefined && query.org !== orgSlug) throw new HTTPError({ statusCode: 400, message: 'Choose one calendar workspace' })
  const { locationId } = calendarScope({ location_id: query.location_id })
  const named = query.from
  if (query.q !== undefined && (typeof query.q !== 'string' || query.q.length > 200)) throw new HTTPError({ statusCode: 422, message: 'Search for 1 to 200 characters' })
  const search = typeof query.q === 'string' ? query.q.trim() : ''
  if (named !== undefined && !isValidCalendarDate(named)) throw new HTTPError({ statusCode: 422, message: 'Choose a valid calendar date' })
  const ids = stayCalendarHomeIds({ productId: null, locationId })
  const location = locationId ? calendarLocationQuery(locationId) : null
  // Read the date envelope and all authorized home zones in the same batch, even when rows are paged.
  const now = requestNow(event)
  const desktop = desktopDashboardRequest(event)
  const visibleDays = desktop ? ALL_HOMES_VISIBLE_DESKTOP_DAYS : ALL_HOMES_VISIBLE_PHONE_DAYS
  const firstDays = (from: string | undefined) => paged ? visibleDays + (from ? 0 : 2) : desktop ? ALL_HOMES_FIRST_WINDOW_DAYS : ALL_HOMES_PHONE_FIRST_WINDOW_DAYS
  const datesFrom = (from: string) => ({ from, to: addLocalDays(from, firstDays(from)) })
  // Around a month change the business's day, known once the batch is read, decides whether a month's link opens at today: both openings are read.
  const dayAt = localDatesAt(now)
  const starts = named || !query.month ? [named] : [...new Set([-1, 0, 1].map(days => allHomesMonthStart(query.month, addLocalDays(dayAt('UTC'), days))))]
  const ranges = starts.map(from => from ? datesFrom(from) : allHomesFirstReadRange(now, firstDays(from)))
  const read = { from: ranges.map(range => range.from).sort()[0]!, to: ranges.map(range => range.to).sort().at(-1)! }
  const first = prepareHomesCalendar(event, { unit: 'nights', ...read, locationId, includeCancelled: false, priceLabels: true,
    ...(paged ? { page: { size: ALL_HOMES_PAGE_SIZE }, search } : {}) }, slug)
  const scopeQueries = [
    { query: `SELECT DISTINCT l.timezone FROM (${ids.query}) home
        JOIN product_stay_configs c ON c.product_id = home.id AND c.organization_id = ${BATCH_VIEWER.organization}
        LEFT JOIN business_locations l ON l.id = c.location_id AND l.organization_id = c.organization_id`, params: ids.params },
    location ?? calendarAirbnbSetupQuery(),
  ]
  return { slug, statements: [...scopeQueries, ...first.queries], read: async ({ env, organization, rows: all, session }: MemberResources, calendar: CalendarCapabilities) => {
    const rows = all.slice(0, scopeQueries.length)
    const principal = memberAccessPrincipal(organization, { env, event })
    const access = await stayAccessFor(principal, calendar.has_homes)
    const prices = await readsPrices(principal)
    if (location && !rows[0]!.results.length && !rows[1]!.results.length) {
      throw new HTTPError({ statusCode: 404, message: 'This location is not available in the workspace calendar' })
    }
    const base = { has_places: calendar.has_places, calendar }
    if (!calendar.modes.some(mode => mode.id === 'all_homes')) return { ...base, all_homes: undefined }
    const zones = rows[0]!.results.map(row => {
      if (!row || typeof row !== 'object' || !('timezone' in row) || typeof row.timezone !== 'string' || !isValidTimezone(row.timezone)) {
        throw new HTTPError({ statusCode: 409, message: 'The calendar home requires a valid timezone' })
      }
      return [row.timezone, dayAt(row.timezone)] as const
    }).sort(([aZone, a], [bZone, b]) => a.localeCompare(b) || aZone.localeCompare(bZone))
    // Each home's row marks its own date; the grid opens on, and its header marks, the business's.
    const timezone = organization.timezone
    if (!isValidTimezone(timezone)) throw new HTTPError({ statusCode: 409, message: 'The workspace calendar requires a valid timezone' })
    // The first window opens a day before the earliest date among the homes and the business, so every row's today and the anchor are in it.
    const today = dayAt(timezone)
    const earliest = zones[0] && zones[0][1] <= today ? zones[0][0] : timezone
    const from = named ?? allHomesMonthStart(query.month, today)
    const route = `/dashboard/${encodeURIComponent(slug)}/calendar`
    const filters: Record<string, string> = locationId ? { location_id: locationId } : {}
    const settings = new URLSearchParams({ ...filters, ...(from ? { from } : {}) })
    const locale = applicationLocale(event)
    const text = (key: string) => platformText(locale, `cms.${key}`)
    const airbnbSetup = !location && !zones.length ? rows.at(-1)!.results[0] as { started: 0 | 1 } | undefined : undefined
    const all_homes = {
      organization_id: organization.id,
      // The released iOS 1.9.6 (74) dashboard reads
      // `today` and the header zone's date from `today_by_timezone`, so both are always sent.
      timezone, locale, today,
      today_by_timezone: Object.fromEntries([...zones, [timezone, today]]),
      ...(search ? { search } : {}),
      booking_search: {
        endpoint: '/api/dashboard/bookings/search?' + new URLSearchParams({ org: slug }),
        label: text('search'), results_label: text('bookings_found'), loading_label: text('searching_bookings'),
        empty_label: platformText(locale, 'cms.no_results_for_value_1', { value_1: '{value_1}' }), empty_image: '/images/empty-states/search-empty.webp',
        error_label: text('bookings_could_not_be_searched'), more_label: text('more_bookings'),
      },
      ...(airbnbSetup ? { airbnb_setup: { to: `/dashboard/${encodeURIComponent(slug)}/integrations/airbnb`,
        label: text(airbnbSetup.started === 1 ? 'airbnb_sync' : 'continue_with_airbnb') } } : {}),
      viewport: {
        endpoint: BUSINESS_CALENDAR_ENDPOINT + '?' + new URLSearchParams({ org: slug, unit: 'nights', view: paged ? 'homes_page' : 'all_homes', ...filters }),
        anchor: from ?? today,
        max_days: paged ? visibleDays : STAY_CALENDAR_DAYS,
      },
      presentation: localizedCalendarPresentation(locale),
      labels: {
        previous: text('previous_day'), next: text('next_day'), today: text('today'), retry: text('try_again'),
        available: text('available'), unavailable: text('unavailable'), blocked: text('blocked'), held: text('reserved'), overbooked: text('overbooked'),
        payment_states: { unknown: text('payment_status_unavailable'), paid: text('paid_in_full'), paid_through: text('paid_through'), upcoming: text('payment_upcoming'), overdue: text('payment_overdue') }, edit_selection: text('edit_selected_nights'), select_nights_by_dates: text('select_nights_by_dates'),
        cancel: text('cancel'), loading: text('loading_calendar'), load_error: text('the_calendar_could_not_be_loaded'),
        empty: text('no_homes_yet'), no_price: prices ? text('no_price') : '', select_nights: text('select_nights'),
        search_homes: text('search_homes'), add_stay: text('add_stay'), close: text('close'),
        minimum_nights: prices ? platformText(locale, 'cms.min_value_1', { value_1: '{value_1}' }) : '',
        month: text('month'), previous_year: text('previous_year'), next_year: text('next_year'), view: text('view'), places: text('places'),
        empty_image: '/images/empty-states/homes.webp',
        selected: platformText(locale, 'cms.value_1_selected', { value_1: '{value_1}' }), one_night: text('1_night'), nights: platformText(locale, 'cms.value_1_nights', { value_1: '{value_1}' }),
        cannot_edit: platformText(locale, 'cms.only_owners_and_admins_can_change_these_value_1', { value_1: text('nights') }),
        change_minimum_nights: text('change_minimum_nights'), no_match: platformText(locale, 'cms.no_results_for_value_1', { value_1: '{value_1}' }),
      },
      ...(access.manage ? { settings_to: route + '/settings' + (settings.size ? '?' + settings : '') } : {}),
      ...(calendar.can_create_stay ? { add_stay_to: releasedApp(event) ? `/dashboard/${encodeURIComponent(slug)}/bookings/stay/new` : `${route}/stays/new` } : {}),
    } satisfies HomeCalendarViewport
    const window = first.read(all.slice(scopeQueries.length), calendar, access, prices,
      { ...(from ? datesFrom(from) : allHomesFirstWindow(now, earliest, firstDays(from))), anchor: all_homes.viewport.anchor })
    if (!('price_labels' in window)) throw new Error('The first All Homes window is not a nights window')
    for (const { home } of window.homes) homeCalendarToday(all_homes.today_by_timezone, home.timezone)
    return { ...base, all_homes, all_homes_window: window, session_id: session.session.id }
  } }
}

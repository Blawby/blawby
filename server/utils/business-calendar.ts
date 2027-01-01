import { parseDate } from '@internationalized/date'
import { allHomesMonthStart, BUSINESS_CALENDAR_ENDPOINT, BUSINESS_CALENDAR_QUERY, businessCalendarDefaultLink, businessCalendarLink, offeringCalendarLocation } from '~/shared/business-calendar'
import { presentProductSql, withCte, type BatchQuery } from '~/server/db'
import { HTTPError, type H3Event } from 'nitro'
import { mediaPlacementsQuery } from '~/server/utils/media-asset-manager'
import { ownerPicturesFromRows } from '~/server/notifications/hero'
import { calendarMonthCells } from '~/shared/account-calendar'
import { calendarSettingsLink } from '~/shared/calendar-settings'
import type { BusinessCalendarScreen, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { calendarReservationPath } from '~/shared/messages-contract'
import { platformText } from '~/shared/platform-locales'
import { UPCOMING_RESERVATION_DAYS } from '~/shared/dashboard-today'
import { PRODUCT_KINDS } from '~/shared/product-kinds'
import { closureOnDate, datedHours, getDateIntervals, parseOpeningHours, parseSpecialHours } from '~/shared/reservation-hours'
import { matchesSearch } from '~/shared/search'
import { calendarLocationAccessSql } from '~/server/domain/places'
import { prepareMemberSchedulingList } from '~/server/domain/member-scheduling'
import { homeCalendarMemberScope } from '~/server/domain/stays'
import { rolesAllowing, roleMatchesSql } from '~/utils/organization-access'
import { addLocalDays, formatCalendarDate, formatCalendarRange, formatTimestamp, isValidCalendarDate, isValidTimezone, localDateAt } from '~/utils/timezone'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { resolveAggregateBookingPresentation, resolveBookingPresentation } from '~/server/utils/booking-presentation'
import { agendaStaff, prepareAgenda, prepareAgendaDays, type AgendaItem, type AgendaKind } from './dashboard-agenda'
import { requestNow } from './request-scope'
import { prepareCalendarPlacePresence, prepareDashboardBookingSearch } from './dashboard-bookings'
import { readDashboardCalendarSettings } from './dashboard-calendar-settings'
import { readMemberPane, type MemberPane, type MemberResources } from './dashboard-context'
import { localizedCalendarPresentation, prepareCalendarCapabilities } from './dashboard-context-service'
import { applicationLocale } from './localization'
import { assignedOfferingCondition, BATCH_VIEWER, bookingOperationsScope, locationAccessSql, memberAccessPrincipal, roleAllows } from './member-access'
import { scheduleSessions, sessionBlocked, slotCalendars, slotReadQueries } from './availability'
import { prepareEditorCatalog } from './product-management'

type View = BusinessCalendarScreen['view']
const views = {
  list: ['list', 'i-lucide-list', 'list.bullet'], month: ['month', 'i-lucide-layout-grid', 'calendar'],
  year: ['year', 'i-lucide-grid-3x3', 'calendar.circle'], homes: ['homes', 'i-lucide-rows-3', 'house'],
  places: ['places', 'i-lucide-rows-4', 'mappin.and.ellipse'], availability: ['bookable_times', 'i-lucide-calendar-clock', 'calendar.badge.clock'],
} as const
const member = BATCH_VIEWER
const organizationScope = { sql: member.organization }
const sentinel = '__all__'
const shortWeekdays = (locale: string, weekday: 'short' | 'narrow' = 'short') => Array.from({ length: 7 }, (_, index) =>
  formatCalendarDate(addLocalDays('2026-01-04', index), locale, { weekday }))
const dateLabel = { weekday: 'long', month: 'long', day: 'numeric' } as const

interface CalendarLocation {
  id: string; title: string; status: string; updated_at: string; opening_hours: string | null; special_hours: string | null; can_edit_hours: number
}
interface CalendarProduct { id: string; kind: 'experience' | 'service'; name: string }
/** A stay is on All Homes, so the agenda lists the business's timed bookings and posts. */
const CALENDAR_KINDS = ['booking', 'post'] as const satisfies readonly AgendaKind[]

function readRoute(path: unknown, org?: unknown) {
  if (typeof path !== 'string' || path.includes('#') || path.includes('\\')) throw new HTTPError({ statusCode: 404, message: 'Calendar not found' })
  const [pathname, query, extra] = path.split('?')
  const match = pathname?.match(/^\/dashboard\/([a-zA-Z0-9_-]+)\/calendar(?:\/([^/]+))?$/)
  if (!match) throw new HTTPError({ statusCode: 404, message: 'Calendar not found' })
  const [, slug, day] = match as unknown as [string, string, string?]
  if (org !== undefined && org !== slug) throw new HTTPError({ statusCode: 400, message: 'Choose one calendar workspace' })
  const entries = [...new URLSearchParams(query)]
  if (extra !== undefined || new Set(entries.map(([key]) => key)).size !== entries.length ||
    entries.some(([key, value]) => !BUSINESS_CALENDAR_QUERY.some(allowed => key === allowed) || !value.trim())) {
    throw new HTTPError({ statusCode: 400, message: 'Choose one valid calendar scope' })
  }
  const params = Object.fromEntries(entries)
  const incoming = params.view === 'all_homes' ? 'homes' : params.view === 'bookings' ? 'month' : params.view
  if (incoming && !Object.hasOwn(views, incoming)) throw new HTTPError({ statusCode: 400, message: 'Choose one calendar view' })
  if ((day && !isValidCalendarDate(day)) || (params.date && !isValidCalendarDate(params.date)) ||
    (params.from && !isValidCalendarDate(params.from)) || (params.month && !isValidCalendarDate(params.month + '-01'))) {
    throw new HTTPError({ statusCode: 400, message: 'Choose a valid calendar date' })
  }
  if (params.status && (incoming !== 'list' || !['pending', 'confirmed'].includes(params.status))) {
    throw new HTTPError({ statusCode: 400, message: 'Choose a valid booking status' })
  }
  if (params.to && (!params.from || !isValidCalendarDate(params.to) || params.to <= params.from)) {
    throw new HTTPError({ statusCode: 400, message: 'Choose a valid calendar end date' })
  }
  const kinds = params.kinds?.split(',').map(kind => kind.trim())
  if (kinds?.some(kind => !CALENDAR_KINDS.some(allowed => kind === allowed))) throw new HTTPError({ statusCode: 400, message: 'Choose a valid booking kind' })
  return { slug, day, params, view: incoming as View | undefined, kinds: kinds as (typeof CALENDAR_KINDS)[number][] | undefined }
}

function rangeFor(view: View, month: string) {
  const first = parseDate((view === 'year' ? month.slice(0, 4) + '-01' : month) + '-01')
  const grids = view === 'year' || view === 'month' ? Array.from({ length: view === 'year' ? 12 : 1 }, (_, offset) => {
    const date = first.add({ months: offset })
    return { date, cells: calendarMonthCells(date) }
  }) : []
  return {
    first, grids, from: grids[0]?.cells[0]?.key ?? first.toString(),
    to: grids.at(-1)?.cells.at(-1)?.key ?? first.add({ months: 1 }).subtract({ days: 1 }).toString(),
  }
}

function productScope(productId: string) {
  const manages = roleMatchesSql(member.role!, rolesAllowing({ operations: ['update'] }))
  const edits = roleMatchesSql(member.role!, rolesAllowing({ products: ['update'] }))
  const assigned = roleMatchesSql(member.role!, rolesAllowing({ products: ['assigned'] }))
  const offering = assignedOfferingCondition({ user: member.user, unrestricted: edits })
  return {
    query: `SELECT p.id, p.kind, p.name FROM products p
      LEFT JOIN product_booking_configs b ON b.organization_id = p.organization_id AND b.product_id = p.id
      LEFT JOIN product_stay_configs h ON h.organization_id = p.organization_id AND h.product_id = p.id
      WHERE p.organization_id = ${member.organization} AND p.id = ? AND ${presentProductSql('p')}
        AND ((p.kind = 'stay' AND h.product_id IS NOT NULL AND (${manages} OR ${homeCalendarMemberScope('h', member.member, member.role!)}))
          OR (p.kind IN ('experience', 'service') AND b.product_id IS NOT NULL AND (${edits} OR (${assigned} AND (${offering.sql})))))`,
    params: [productId],
  }
}

/** Where an offering is placed and how its online times are held: the locations that filter its calendar and whether it takes bookable times from its provider. */
function productPlacement(productId: string) {
  return [
    { query: `SELECT location_id FROM product_locations WHERE organization_id = ${member.organization} AND product_id = ?`, params: [productId] },
    { query: `SELECT held_online, assigned_member_id FROM product_booking_configs WHERE organization_id = ${member.organization} AND product_id = ?`, params: [productId] },
  ]
}

type CalendarItem = Pick<AgendaItem, 'id' | 'day_key' | 'title' | 'subtitle' | 'location_title' | 'starts_at' | 'timezone' | 'to' | 'guest_image_url' | 'resource_image_url' | 'kind' | 'status' | 'name' | 'booking_id' | 'product_kind'> & { blocked?: boolean }

/** The calendar endpoint's documents by its query: a settings screen, or the calendar screen. Undefined for a query that reads dates, not a document. */
export async function readCalendarDocument(event: H3Event, query: Record<string, unknown>): Promise<CatalogScreenDocument | undefined> {
  if (query.view === 'settings' || typeof query.path === 'string' && query.path.includes('/calendar/settings')) {
    if (typeof query.path !== 'string') throw new HTTPError({ statusCode: 400, message: 'A calendar settings path is required' })
    return (await readDashboardCalendarSettings(event, query.path, query.org)).document
  }
  return query.view === 'screen' ? readMemberPane(event, businessCalendarPane(event, query.path, query.org, query.pagination === 'grid')) : undefined
}

/** The calendar screen's statements, read under the viewer's membership, and what reading them needs. */
function prepareBusinessCalendar(event: H3Event, path: unknown, requestedOrg: unknown, paged: boolean) {
  const { slug, day, params, view: requestedView, kinds } = readRoute(path, requestedOrg)
  const locale = applicationLocale(event)
  const text = (key: string, values: Record<string, string | number> = {}) => platformText(locale, `cms.${key}`, values)
  const now = requestNow(event)
  const utcDate = localDateAt(now, 'UTC')
  // All Homes takes a home as where the grid opens; every other view takes an offering as whose schedule it is. A link that names no view may name either.
  const offeringId = requestedView === 'homes' ? undefined : params.product_id
  const pivot = (day ?? params.date ?? params.from ?? utcDate).slice(0, 7)
  const approximateMonth = day?.slice(0, 7) ?? params.month ?? pivot
  const approximate = rangeFor(requestedView ?? 'month', approximateMonth)
  // Around a UTC month boundary the authorized workspace can already be in the next month or still in the last.
  const implicit = !day && !params.month && !params.date && !params.from
  const earliestMonth = implicit ? addLocalDays(utcDate, -1).slice(0, 7) : approximateMonth
  const latestMonth = implicit ? addLocalDays(utcDate, 1).slice(0, 7) : approximateMonth
  const first = earliestMonth === approximateMonth ? approximate.from : rangeFor(requestedView ?? 'month', earliestMonth).from
  const last = latestMonth === approximateMonth ? approximate.to : rangeFor(requestedView ?? 'month', latestMonth).to
  const calendar = prepareCalendarCapabilities({ query: member.organization, params: [] }, { sql: member.user }, locale)
  // An unqualified URL still decides its default from membership in this batch.
  const itemsWhen = !offeringId && !day && requestedView === undefined
    ? { query: `SELECT 1 WHERE NOT EXISTS (${calendar.homesDefault.query})`, params: calendar.homesDefault.params } : undefined
  const onlyWithAgenda = (statement: BatchQuery) => itemsWhen ? withCte('calendar_agenda', itemsWhen, {
    query: `SELECT detail.* FROM calendar_agenda CROSS JOIN (${statement.query}) detail`, params: statement.params,
  }, true) : statement
  const gridOnly = !day && requestedView === 'homes'
  // A workspace's year marks which days hold a booking: the days are aggregated by the agenda's records in SQL, not read as rows.
  const yearView = !offeringId && !day && requestedView === 'year'
  const yearDays = yearView ? prepareAgendaDays({ from: first, to: last, locationId: params.location_id, assignedMemberId: params.assigned_member_id, kinds, q: params.q }) : null
  const pending = params.status === 'pending'
  // Today anchors the view in the workspace but counts bookings on each booking's own local day.
  const reservationRange = !day && params.status === 'confirmed' && (params.date || params.to)
    ? { range: params.to ? 'upcoming' : 'today', now } as const : undefined
  const reservationEnd = reservationRange?.range === 'upcoming' ? addLocalDays(utcDate, UPCOMING_RESERVATION_DAYS + 1) : utcDate
  const agenda = !yearView && !offeringId && !gridOnly && (day || params.location_id || !['availability', 'homes', 'places'].includes(requestedView ?? '')) ? prepareAgenda({ organizationId: organizationScope }, {
    from: day ?? (reservationRange ? utcDate : pending ? params.date ?? first : first),
    to: day ?? (reservationRange ? reservationEnd : last),
    reservationRange,
    ...params.status && { bookingStatus: pending ? 'pending' as const : 'confirmed' as const },
    ...pending && { reviewAt: now },
    organizationSlug: slug, locationId: params.location_id, assignedMemberId: params.assigned_member_id, kinds: pending ? ['booking'] : kinds ?? CALENDAR_KINDS,
  }, null, {}) : null
  const operations = !day && requestedView === 'availability' && !offeringId ? prepareEditorCatalog({
    organizationId: organizationScope, assignedUserId: { user: member.user, unrestricted: roleMatchesSql(member.role!, rolesAllowing({ products: ['read'] })) },
    locationId: params.location_id,
  }) : null
  // The homes grid searches bookings from its own document; the calendar's copy would draw a second, hidden set of results.
  const search = !pending && !offeringId && requestedView !== 'availability' && requestedView !== 'homes' && params.q ? prepareDashboardBookingSearch({ q: params.q, offset: params.offset }) : null
  const people = !offeringId && !day && !['availability', 'homes', 'places'].includes(requestedView ?? '') ? prepareMemberSchedulingList(organizationScope, member) : null
  // Whether the page draws the homes grid is known once the batch has read the capabilities and what the link names, so the grid's scope and
  // first window ride in the same batch whenever the page may draw it.
  const homes = !day && (requestedView === undefined || requestedView === 'homes') ? prepareCalendarPlacePresence(event, {
    org: slug, from: params.from ?? params.date, month: params.month, q: params.q,
  }, slug, paged) : null
  // An offering's scheduled times over every window the page may draw.
  const slots = offeringId ? {
    organization: { query: member.organization, params: [] }, scope: 'editor' as const, now: now.toISOString(),
    products: { query: `SELECT id FROM products WHERE organization_id = ${member.organization} AND id = ? AND kind <> 'stay'`, params: [offeringId] },
    fromInstant: addLocalDays(first, -1) + 'T00:00:00.000Z', toInstant: addLocalDays(last, 2) + 'T00:00:00.000Z',
  } : null
  const slotStatements = slots ? slotReadQueries(slots) : []
  // All Homes has no location picker. A link naming a location still requires the same access check.
  const locationScope = `FROM business_locations l WHERE l.organization_id = ${member.organization} AND ${calendarLocationAccessSql('l', member.user)}`
  const locations = gridOnly
    ? params.location_id ? [{ query: `SELECT l.id ${locationScope} AND l.id = ?`, params: [params.location_id] }] : []
    : [
        { query: `SELECT l.id, l.title, l.status, l.updated_at, l.opening_hours, l.special_hours, ${locationAccessSql(member, 'l')} AS can_edit_hours
          ${locationScope} ORDER BY l.title, l.id`, params: [] },
        mediaPlacementsQuery({ organizationId: { sql: member.organization }, ownerType: 'business_location',
          owners: { sql: `SELECT id FROM business_locations WHERE organization_id = ${member.organization}` }, includeOrganizationFallback: true }),
      ]
  const page: BatchQuery[] = [
    calendar.query, ...locations,
    ...(offeringId ? [productScope(offeringId), ...productPlacement(offeringId)] : []),
    ...(agenda?.queries.map(onlyWithAgenda) ?? []), ...(yearDays ? [yearDays.query] : []),
    ...(people?.queries.map(onlyWithAgenda) ?? []), ...(search ? [search.query] : []), ...(operations?.queries ?? []),
  ]
  return { slug, day, params, offeringId, requestedView, kinds, locale, text, now, agenda, yearDays, calendar, locationCount: locations.length, operations, search, people, homes, slots, pages: page.length, slotCount: slotStatements.length,
    statements: [...page, ...slotStatements, ...(homes?.statements ?? [])] }
}

/** The calendar screen as a pane: the dashboard page's batch carries its statements. */
export function businessCalendarPane(event: H3Event, path: unknown, requestedOrg?: unknown, paged = false): MemberPane<CatalogScreenDocument> {
  const prepared = prepareBusinessCalendar(event, path, requestedOrg, paged)
  return { slug: prepared.slug, statements: prepared.statements, read: source => presentBusinessCalendar(event, prepared, source) }
}

async function presentBusinessCalendar(event: H3Event, { slug, day, params: requestedParams, offeringId, requestedView, kinds, locale, text, now, agenda, yearDays, calendar, locationCount, operations, search, people, homes, slots, pages, slotCount }: ReturnType<typeof prepareBusinessCalendar>,
  source: MemberResources): Promise<CatalogScreenDocument> {
  const params = { ...requestedParams }
  const { env, organization } = source
  const rows = source.rows.slice(0, pages)
  if (!isValidTimezone(organization.timezone)) throw new HTTPError({ statusCode: 409, message: 'The workspace calendar requires a valid timezone' })
  const principal = memberAccessPrincipal(organization, { env, event })
  const capabilities = calendar.read(rows[0]!)
  if (!capabilities.modes.length && !offeringId) throw new HTTPError({ statusCode: 403, message: 'The workspace does not grant access to Calendar' })
  let cursor = 1 + locationCount
  const named = offeringId ? rows[cursor++]!.results[0] as CalendarProduct | { kind: 'stay' } | undefined : undefined
  const home = named?.kind === 'stay'
  const product = named?.kind === 'stay' ? undefined : named
  const placementRows = offeringId ? rows.slice(cursor, cursor += 2) : []
  const placement = product ? { locations: new Set((placementRows[0]!.results as Array<{ location_id: string }>).map(row => row.location_id)),
    config: placementRows[1]!.results[0] as { held_online: number; assigned_member_id: string | null } | undefined } : undefined
  if (offeringId && !product && !(home && homes)) throw new HTTPError({ statusCode: 404, message: 'This offering calendar is not available in this workspace' })
  const allHomes = capabilities.default_mode === 'all_homes'
  // All Homes is the one calendar of homes. A business that takes other bookings too keeps its agenda beside it; one that only lets homes has no other view.
  const agendaViews = !allHomes || capabilities.has_places
  const pending = params.status === 'pending'
  if (!product && (!agendaViews && !pending && (day || requestedView && requestedView !== 'homes') || requestedView === 'homes' && !allHomes) ||
    requestedView === 'places' && !capabilities.has_places) throw new HTTPError({ statusCode: 404, message: 'This calendar view is unavailable for the workspace' })
  const view: View = requestedView ?? (allHomes && !product && !day ? 'homes' : 'month')
  const timezone = organization.timezone
  // Today is the business's day in every view; a home's nights mark that home's.
  const today = localDateAt(now, timezone)
  const month = day?.slice(0, 7) ?? params.month ?? (params.date ?? params.from ?? today).slice(0, 7)
  const anchor = day ?? params.date ?? params.from ?? (params.month && month !== today.slice(0, 7) ? month + '-01' : today)
  const window = rangeFor(view, month)
  const staff = await agendaStaff({ env, membership: organization })
  const take = (count: number) => {
    const range = rows.slice(cursor, cursor + count)
    cursor += count
    return range
  }
  // The times the window draws, from the slots the batch read over every window the page may draw.
  const offeringSessions = (productId: string) => {
    const offering = slotCalendars(slots!, source.rows.slice(pages, pages + slotCount)).get(productId)
    if (!offering) throw new HTTPError({ statusCode: 404, statusMessage: 'This product does not take bookings' })
    const from = addLocalDays(window.from, -1) + 'T00:00:00.000Z', to = addLocalDays(window.to, 2) + 'T00:00:00.000Z'
    return scheduleSessions(offering, offering.places(), { now: slots!.now }).filter(session => session.starts_at >= from && session.starts_at < to)
  }
  const agendaRows = agenda ? take(agenda.queries.length) : []
  const payload = agenda && view !== 'homes' ? await agenda.read(agendaRows, Boolean(staff)) : null
  const occupancy = yearDays ? yearDays.read(rows[cursor++]!, Boolean(staff)) : null
  const offeredKinds = (payload?.available_kinds ?? occupancy?.available_kinds)?.filter(kind => kind !== 'stay')
  const sessions = product ? offeringSessions(product.id) : null
  const bookingScope = await bookingOperationsScope(principal)
  const peopleRows = people ? take(people.queries.length) : []
  const team = people && bookingScope ? people.read(peopleRows).members : []
  const searchRows = search ? rows[cursor++] : undefined
  const found = search && bookingScope ? search.read(searchRows!, { manage: bookingScope === 'manage', slug, locale, organizationId: organization.id }) : null
  const results = view === 'homes' ? null : found
  const offeringChoices = operations?.read(rows.slice(cursor)).products ?? []
  const locationRows = locationCount ? rows[1]!.results as Array<{ id: string }> : []
  const calendarLocations = view === 'homes' ? [] : (locationRows as CalendarLocation[]).filter(row => !placement || placement.locations.has(row.id))
  const locationPictures = view === 'homes' ? undefined : ownerPicturesFromRows(organization.id, 'business_location', calendarLocations.map(row => row.id), rows[2]!.results)
  const availableLocations = [...new Map<string, { id: string; title: string; image_url: string | null }>([
    ...calendarLocations.map(({ id, title }) => [id, { id, title, image_url: locationPictures?.get(id)?.imageUrl ?? null }] as const),
    ...(payload?.locations ?? []).map(location => [location.id, location] as const),
  ]).values()]
  if (params.location_id) {
    if (product) {
      if (!offeringCalendarLocation(params.location_id, placement?.config?.held_online === 1, availableLocations)) delete params.location_id
    } else if (!(view === 'homes' ? locationRows : availableLocations).some(location => location.id === params.location_id)) {
      throw new HTTPError({ statusCode: 404, message: 'This location is not available in the workspace calendar' })
    }
  }
  const locationId = params.location_id ?? (availableLocations.length === 1 ? availableLocations[0]!.id : undefined)
  const location = calendarLocations.find(row => row.id === locationId)
  const canSetDates = location && (location.can_edit_hours === 1 || await roleAllows({ ...principal, permissions: { operations: ['update'] } }))
  const hours = location?.opening_hours ? parseOpeningHours(JSON.parse(location.opening_hours)) : null
  const special = location?.special_hours ? parseSpecialHours(JSON.parse(location.special_hours)) : null
  const isClosed = (date: string) => Boolean(location && (location.status !== 'active' || getDateIntervals(hours, special, date)?.length === 0))
  const to = (patch: Record<string, string | undefined> = {}, target: string | null | undefined = day) => businessCalendarLink(slug, {
    ...params, view, month, ...patch,
    ...(patch.view && patch.view !== 'list' ? { status: undefined } : {}),
    ...('from' in patch || 'month' in patch ? { to: undefined } : {}),
  }, target ?? undefined)
  const root = (patch: Record<string, string | undefined> = {}) => to(patch, null)
  // A reservation opens under the Calendar with the Calendar's own query, so Back and Close return to the same month, view and filters.
  const reservation = (id: string, patch: Record<string, string | undefined> = {}) => calendarReservationPath(slug, id) + (root(patch).to.match(/\?.*$/)?.[0] ?? '')
  const dateTo = (date: string) => to({ month: date.slice(0, 7), q: undefined, offset: undefined }, date)
  const standardViews: View[] = ['list', 'month', 'year']
  const viewChoices = [...standardViews,
    ...(!product && allHomes ? ['homes' as const] : []),
    ...(!product && capabilities.has_places ? ['places' as const] : []),
    ...(!product && capabilities.modes.some(mode => mode.id === 'availability') ? ['availability' as const] : []),
  ]
  // All Homes is the shared Expo screen and reads its own window from the scope document.
  const bookingOperation = (mode: 'homes' | 'places') => {
    const query = mode === 'homes' ? new URLSearchParams({ view: 'scope', org: slug })
      : new URLSearchParams({ org: slug, from: anchor, to: addLocalDays(anchor, 14), unit: 'slot' })
    const homesFrom = params.from ?? params.date ?? allHomesMonthStart(params.month, today)
    if (mode === 'homes' && homesFrom) query.set('from', homesFrom)
    if (mode === 'places' && params.location_id) {
      query.set('location_id', params.location_id)
      query.set('place_kind', 'location')
    }
    if (mode === 'places' && params.q) query.set('q', params.q)
    return BUSINESS_CALENDAR_ENDPOINT + '?' + query
  }
  const homesScope = view === 'homes' ? bookingOperation('homes') : undefined
  // The grid's scope and first dates are part of this document, so the calendar is drawn from the one read.
  if (homesScope && !homes) throw new Error('The homes grid was drawn without its scope in the calendar batch')
  const read = homesScope ? await homes!.read({ ...source, rows: source.rows.slice(pages + slotCount) }, capabilities) : undefined
  const scope = read?.all_homes === undefined ? undefined : read
  // A month before or after the grid's first day, the day clamped to that month's length.
  const monthFrom = (months: -1 | 1) => { const from = parseDate(anchor).add({ months }).toString(); return root({ from, date: undefined, month: from.slice(0, 7) }).to }
  const operation: BusinessCalendarScreen['operation'] = homesScope || !day && view === 'places'
    ? { kind: 'inventory', mode: view === 'places' ? 'places' : 'homes', endpoint: bookingOperation(view === 'places' ? 'places' : 'homes'),
        location_id: params.location_id, ...(scope ? { scope } : {}),
        ...(view === 'places' ? { labels: { blocked: text('blocked'), available: text('available') }, places: {
          labels: { previous: text('previous_week'), next: text('next_week'), previous_month: text('previous_month'), next_month: text('next_month'), today: text('today'), blocked: text('blocked'), closed: platformText(locale, 'cms_semantics.business_closed'), free: platformText(locale, 'cms.value_1_free', { value_1: '{value_1}' }),
            booked: platformText(locale, 'cms.value_1_booked', { value_1: '{value_1}' }), edit: text('edit_selected_nights'), cancel: text('cancel'), loading: text('loading_calendar'),
            empty: params.q ? text('no_results_for_value_1', { value_1: params.q }) : text('no_places_yet'), empty_image: params.q ? '/images/empty-states/search-empty.webp' : '/images/empty-states/locations.webp', retry: text('try_again'), load_error: text('the_calendar_could_not_be_loaded'), grid: text('places'), selected: platformText(locale, 'cms.value_1_selected', { value_1: '{value_1}' }), one_day: text('1_day'), days: platformText(locale, 'cms.value_1_days', { value_1: '{value_1}' }) },
          locale,
          step: { previous: root({ from: addLocalDays(anchor, -7), date: undefined, month: addLocalDays(anchor, -7).slice(0, 7) }).to, next: root({ from: addLocalDays(anchor, 7), date: undefined, month: addLocalDays(anchor, 7).slice(0, 7) }).to,
            previous_month: monthFrom(-1), next_month: monthFrom(1), today: root({ from: today, date: undefined, month: today.slice(0, 7) }).to },
          edit_to: `/dashboard/${encodeURIComponent(slug)}/calendar/dates`, presentation: localizedCalendarPresentation(locale) } } : {}) }
    : undefined
  const kindLabels = { booking: text('bookings'), post: text('posts') }
  const activeHere = calendarLocations.filter(row => row.status === 'active')
  const providerHours = Boolean(placement?.config?.held_online === 1 && (params.location_id === 'online' || !params.location_id && !activeHere.length))
  const canCreate = Boolean(product && !providerHours && (location ? location.status === 'active' : !params.location_id && activeHere.length))
  const office = product?.kind === 'service'
  const creationHint = product && !canCreate && !providerHours ? (location
    ? text('value_1_is_inactive', { value_1: location.title })
    : text('no_active_value_1_is_assigned_to_this_value_2', { value_1: text(office ? 'office_5cc3f8' : 'location_e6eaea'), value_2: text(office ? 'consultation' : 'experience') })) : undefined
  const sessionItems: CalendarItem[] = (sessions ?? []).flatMap(session => {
    if (params.location_id === 'online' ? session.location_id !== null : params.location_id && session.location_id !== params.location_id) return []
    const dayKey = localDateAt(new Date(session.starts_at), session.timezone)
    const place = session.location_id ? calendarLocations.find(row => row.id === session.location_id) : undefined
    return [{ id: session.id, day_key: dayKey, title: product!.name, name: null, booking_id: null,
      subtitle: text('value_1_reserved_value_2', { value_1: `${session.claimed}`, value_2: session.capacity === null ? '' : ` · ${session.capacity}` }),
      location_title: session.location_id ? place?.title ?? null : text('online'), starts_at: session.starts_at, timezone: session.timezone, guest_image_url: null, resource_image_url: null,
      kind: 'booking', product_kind: product!.kind, status: session.status, blocked: sessionBlocked(session),
      to: `/dashboard/${encodeURIComponent(slug)}/calendar/sessions/${encodeURIComponent(session.id)}?${new URLSearchParams({
        view, month: dayKey.slice(0, 7), date: dayKey, ...(params.location_id ? { location_id: params.location_id } : {}), product_id: product!.id })}` }]
  })
  const weekdays = shortWeekdays(locale)
  const monthLabel = formatCalendarDate(month + '-01', locale, { month: 'long', year: 'numeric' })
  // A year steps and is named by its year, so the header names what the grid shows.
  const stepsByYear = view === 'year'
  const periodTitle = stepsByYear ? new Intl.NumberFormat(locale, { useGrouping: false }).format(window.first.year) : monthLabel
  const status = (value: string) => value === 'cancelled' || value === 'pending' || value === 'confirmed' ? text(value) : undefined
  const agendaFilters = !product && !day && standardViews.includes(view)
  // A year carries, for each month, the days of it with a timed booking or post, and unavailable; every day's date, label
  // and address follow from its month.
  const yearGrid = (scheduled: ReadonlySet<string>): NonNullable<CatalogScreenDocument['year_grid']> => ({
    title: periodTitle, locale, weekdays: shortWeekdays(locale, 'narrow'), today,
    day_to: root({ view: 'month', month: 'YYYY-MM', date: 'YYYY-MM-DD', from: undefined }).to,
    labels: { booked: platformText(locale, 'cms_metadata.stay.booked'), scheduled: text('scheduled'), blocked: text('blocked') },
    months: window.grids.map(({ date, cells }) => {
      const key = date.toString().slice(0, 7)
      const days = cells.filter(cell => cell.inMonth)
      return { key, label: formatCalendarDate(date.toString(), locale, { month: 'long' }), ...root({ view: 'month', month: key, date: undefined, from: undefined }),
        booked: [], scheduled: days.filter(cell => scheduled.has(cell.key)).map(cell => cell.number),
        unavailable: days.filter(cell => isClosed(cell.key)).map(cell => cell.number) }
    }),
  })
  const control: BusinessCalendarScreen = {
    // A month or year beside an open day rings that day: the route reads it as the month's `date`.
    organization_id: organization.id, view, month, date: anchor, timezone, day: day ?? (window.grids.length ? params.date : undefined), operation,
    // A phone's header names a month in its short form ("Dec 2026"), whole beside the five header buttons; a year is already short.
    ...(!day ? { header: { period: periodTitle, short_period: stepsByYear ? periodTitle : formatCalendarDate(month + '-01', locale, { month: 'short', year: 'numeric' }), locale, filters_label: text('filters'), close_label: text('close'),
      previous_year: text('previous_year'), next_year: text('next_year') } } : {}),
    ...(view !== 'homes' ? { location_filter: {
      label: text(organization.vertical === 'service' ? 'office' : 'location'), value: params.location_id ?? sentinel,
      choices: [{ value: sentinel, label: text(organization.vertical === 'service' ? 'all_offices' : 'all_locations'), ...to({ location_id: undefined }) },
        ...availableLocations.map(row => ({ value: row.id, image: row.image_url, ...to({ location_id: row.id }),
          label: product && calendarLocations.some(place => place.id === row.id && place.status !== 'active') ? text('value_1_inactive_60c3bf', { value_1: row.title }) : row.title })),
        ...(placement?.config?.held_online === 1 ? [{ value: 'online', label: text('online'), ...to({ location_id: 'online' }) }] : [])],
    } } : {}),
    ...(creationHint ? { location_hint: creationHint }
      : !product && day && !location && availableLocations.length > 1 ? { location_hint: text('choose_a_location_above_to_manage_availability') } : {}),
    ...(!day && view !== 'availability' && view !== 'places' ? { date_picker: { label: text('month'), value: month + '-01',
      input_key: 'month', path_parameter: 'path', ...root({ month: undefined, date: undefined, from: undefined }) } } : {}),
    ...(offeredKinds && offeredKinds.length > 1 && agendaFilters ? { kind_filter: {
      label: text('activity'), value: params.kinds ?? sentinel, choices: [
        { value: sentinel, label: text('all_activity'), ...to({ kinds: undefined }) },
        ...(kinds && kinds.length > 1 ? [{ value: params.kinds!, label: kinds.map(kind => kindLabels[kind]).join(' · '), ...to() }] : []),
        ...offeredKinds.map(kind => ({ value: kind, label: kindLabels[kind], ...to({ kinds: kind }) })),
      ],
    } } : {}),
    ...(team.length > 0 && agendaFilters ? { assignee_filter: {
      label: getVerticalCopy(organization.vertical, locale).assigneeLabel, value: params.assigned_member_id ?? sentinel, choices: [
        { value: sentinel, label: text('everyone'), ...to({ assigned_member_id: undefined }) },
        ...team.map(person => ({ value: person.id, label: person.name, image: person.image, ...to({ assigned_member_id: person.id }) })),
      ],
    } } : {}),
    ...(agendaFilters && (params.kinds || params.assigned_member_id || params.location_id) ? {
      clear_filters: { label: text('clear'), ...to({ kinds: undefined, assigned_member_id: undefined, location_id: undefined }) },
    } : {}),
    ...(!pending && !day && view !== 'availability' && view !== 'homes' ? { search: { label: text(view === 'places' ? 'search_places' : 'search_bookings'), empty_label: text('no_results_for_value_1', { value_1: params.q ?? '' }),
      value: params.q ?? '', input_key: 'q', path_parameter: 'path', ...root({ q: undefined, offset: undefined }) } } : {}),
  }

  const title = product?.name ?? (day ? formatCalendarDate(day, locale, dateLabel) : view === 'availability' ? text('bookable_times') : text(pending ? 'requests' : 'calendar'))
  const screen: CatalogScreenDocument = {
    title, rows: [], fields: [], presentation: dashboardPresentation, image_size: 60, business_calendar: control,
    ...requestedParams.location_id !== params.location_id && { redirect_to: businessCalendarLink(slug, params, day).to },
    ...(day ? { back_to: root({ month, q: undefined, offset: undefined }).to, back_label: text('back') }
      : product ? { back_to: businessCalendarDefaultLink(slug, capabilities.default_mode).to, back_label: text('calendar'), back_style: 'button' as const } : {}),
    ...(!day && agendaViews ? { filter_label: text('view'), active_filter: view, filters: viewChoices.map(value => ({
      value, label: text(views[value][0]), icon: views[value][1], ...root({ view: value, ...(product ? {} : { product_id: undefined }), q: undefined, offset: undefined }),
    })) } : {}),
  }
  const toolbar: CatalogRow[] = []
  screen.toolbar = toolbar
  // The places grid steps its own weeks and months under its dates, as Vue's did, so the document draws no second stepper over it.
  // A day opens as a sheet over its month: it has no pager of its own.
  if (!pending && !operation && view !== 'availability' && !day) {
    const step = (delta: -1 | 1) => root({ month: window.first.add(stepsByYear ? { years: delta } : { months: delta }).toString().slice(0, 7), date: undefined, from: undefined })
    const unit = stepsByYear ? 'year' : 'month'
    toolbar.push(
      { id: 'previous', label: text(`previous_${unit}`), icon: 'i-lucide-chevron-left', symbol: 'chevron.left', replace: true, ...step(-1) },
      { id: 'today', label: text('today'), replace: true, ...root({ month: today.slice(0, 7), date: undefined, from: undefined }) },
      { id: 'next', label: text(`next_${unit}`), icon: 'i-lucide-chevron-right', symbol: 'chevron.right', replace: true, ...step(1) },
    )
  }
  // The offering's one primary action stands beside its title. It carries the location only when the owner filtered by one, so the form asks which place, as Vue's did.
  if (creationHint) toolbar.push({ id: 'edit-locations', label: text(office ? 'edit_offices' : 'edit_locations'), to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(product!.id)}/locations` })
  if (canCreate) screen.header_actions = [{ id: 'add-availability', label: text('add_availability'), icon: 'i-lucide-plus', symbol: 'plus',
    to: `/dashboard/${encodeURIComponent(slug)}/calendar/sessions/new?${new URLSearchParams({ view, month, ...(day ? { date: day } : {}), ...(params.location_id && location ? { location_id: location.id } : {}), product_id: product!.id })}` }]
  else if (providerHours) toolbar.push({ id: 'bookable-times', label: text('bookable_times'), icon: 'i-lucide-clock', symbol: 'clock',
    to: placement?.config?.assigned_member_id ? `/dashboard/${encodeURIComponent(slug)}/team/${encodeURIComponent(placement.config.assigned_member_id)}/hours` : `/dashboard/${encodeURIComponent(slug)}/team` })
  if (product && location) toolbar.push({ id: 'schedule-settings', label: text('schedule_settings'), icon: 'i-lucide-settings', symbol: 'gear',
    to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(product.id)}/booking/schedule?${new URLSearchParams({ location_id: location.id })}` })
  // A business takes timed bookings itself too: the offering, an open time and the guest.
  if (!product && !day && capabilities.modes.some(mode => mode.id === 'availability')) toolbar.push({ id: 'add-booking', icon: 'i-lucide-calendar-plus', symbol: 'calendar.badge.plus',
    label: text('add_value_1', { value_1: resolveBookingPresentation(organization.vertical === 'service' ? 'service' : 'experience', organization.vertical, locale).noun }),
    to: `/dashboard/${encodeURIComponent(slug)}/bookings/new`, document: { kind: 'catalog_screen', endpoint: '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'booking_new' }) } })
  if (bookingScope && !product && !day && view !== 'homes') toolbar.push({ id: 'settings', label: text('settings'), icon: 'i-lucide-settings', symbol: 'gear',
    ...calendarSettingsLink(slug, { ...params, view, month, settings_location_id: location?.id }) })
  if (location && !product) {
    if (!location.updated_at) throw new Error('The calendar location revision could not be read')
    const datePath = `/api/dashboard/places/location/${encodeURIComponent(location.id)}/dates?${new URLSearchParams({ org: slug })}`
    if (!day && view === 'month' && canSetDates && location.status === 'active') control.selection = {
      label: text('select_dates'), path: datePath, method: 'PUT', location_id: location.id, updated_at: location.updated_at,
      locale, labels: { cancel: text('cancel'), block: text('block'), open: text('open_dates'), block_days: text('block_value_1', { value_1: '{value_1}' }), open_days: text('open_value_1', { value_1: '{value_1}' }),
        selected: text('select_dates'), one_day: text('1_day'), days: text('value_1_days', { value_1: '{value_1}' }), choose_start: text('choose_a_start_date'), start_hint: text('tap_a_day_to_start'),
        choose_end: text('value_1_choose_an_end_date_or_block_this_day', { value_1: '{value_1}' }), selected_days: text('value_1_selected', { value_1: '{value_1}' }) },
    }
    if (day) {
      const closed = isClosed(day)
      const closure = closureOnDate(special, day)
      const override = datedHours(special, day)
      const manual = Boolean(closure || (override?.kind === 'hours' && !override.periods.length))
      const open = location.status !== 'active' ? text('this_location_is_not_active') : closed
        ? closure?.note || override?.note || text(manual ? 'you_blocked_this_date' : 'closed_in_your_regular_hours') : undefined
      // The office's availability counts its own consultations. The day agenda also shows online consultations.
      const booked = (payload?.items ?? []).filter(item => item.day_key === day && item.kind === 'booking' && item.status !== 'cancelled'
        && (organization.vertical !== 'service' || item.location_id === location.id))
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
      const bookedNoun = booked.length ? resolveAggregateBookingPresentation(booked.map(({ id, product_kind: kind }) => {
        if (!kind || !PRODUCT_KINDS.includes(kind)) throw new Error(`Calendar booking ${id} has no valid product kind`)
        return { kind, vertical: organization.vertical }
      }), locale) : undefined
      const availability: NonNullable<BusinessCalendarScreen['availability']> = {
        status: closed ? 'blocked' : 'available',
        ...(bookedNoun ? {
          title: `${new Intl.NumberFormat(locale).format(booked.length)} ${booked.length === 1 ? bookedNoun.noun : bookedNoun.nounPlural}`,
          detail: [text('first_at_value_1', { value_1: formatTimestamp(booked[0]!.starts_at, locale, booked[0]!.timezone, { hour: 'numeric', minute: '2-digit' }) }),
            open ?? text('other_times_are_open')].join(' · '),
        } : { title: text(closed ? 'blocked' : 'available'), detail: open ?? text('this_date_is_open_in_your_calendar') }),
      }
      if (location.status === 'active' && closed && !manual && location.can_edit_hours === 1) {
        availability.action = { kind: 'route', label: text('edit_hours'), ...calendarSettingsLink(slug, { ...params, view, month, calendar_day: day, settings_location_id: location.id }, '/availability/hours') }
      }
      if (location.status === 'active' && canSetDates && (!closed || manual)) {
        availability.action = { kind: 'submit', label: text(closed ? 'open_date' : 'block_date'), method: 'PUT', path: datePath, location_id: location.id,
          body: { from: day, to: addLocalDays(day, 1), closed: !closed, updated_at: location.updated_at } }
      }
      control.availability = availability
    }
  }
  if (view === 'availability' && !product && !day) {
    screen.empty_title = text('no_offerings_take_bookings_yet')
    // An offering opens on its own places: the workspace's place filter may name one it is not held at.
    screen.rows = offeringChoices.flatMap(item => item.booking && (item.kind === 'experience' || item.kind === 'service') ? [
      { id: item.id, label: item.name, summary: item.booking.held_online ? text('online') : undefined, icon: 'i-lucide-calendar-clock',
        symbol: 'calendar.badge.clock', ...root({ product_id: item.id, location_id: undefined, kind: 'offering', view: 'month' }) },
    ] : [])
    if (!await roleAllows({ ...principal, permissions: { products: ['read'] } })) {
      if (!await roleAllows({ ...principal, permissions: { products: ['assigned'] } })) throw new HTTPError({ statusCode: 403, message: 'The workspace does not grant access to bookable times' })
    }
  }
  const groups: NonNullable<CatalogScreenDocument['groups']> = []
  screen.groups = groups
  if (results) {
    groups.push({ id: 'booking-search', label: text('bookings_found'), empty_illustration: '/images/empty-states/search-empty.webp' })
    screen.rows.push(...results.bookings.map(booking => ({
      id: `search:${booking.booking_id}`, group: 'booking-search', label: booking.guest_name ?? booking.product_name, image: booking.image_url, image_fit: 'cover' as const,
      summary: [booking.guest_name ? booking.product_name : undefined,
        booking.end_day ? formatCalendarRange(booking.day, booking.end_day, locale) : formatCalendarDate(booking.day, locale), booking.status_label].filter(Boolean).join('\n'),
      to: reservation(booking.booking_id, { q: undefined, offset: undefined, date: booking.day, month: booking.day.slice(0, 7) }),
    })))
    if (results.pagination.next_offset !== null) toolbar.push({ id: 'search-more', label: text('more_bookings'), append: true, append_group: 'booking-search', ...root({ offset: String(results.pagination.next_offset) }) })
  }
  const items = (payload?.items ?? sessionItems).filter(item => !params.q || matchesSearch(params.q, [item.title, item.subtitle, item.location_title, item.name])) ?? []
  const byDay = Map.groupBy(items, item => item.day_key)
  const row = (item: CalendarItem): CatalogRow => {
    const time = item.starts_at.length === 10 ? platformText(locale, 'stay.all_day')
      : formatTimestamp(item.starts_at, locale, item.timezone, { hour: 'numeric', minute: '2-digit' })
    const state = item.blocked ? text('blocked') : item.kind === 'post' ? undefined : status(item.status)
    const summary = [item.subtitle, item.location_title].filter(Boolean).join(' · ')
    const facts = [time, state].filter(Boolean).join(' · ')
    // The agenda only supplies a destination for readable bookings. Open those under Calendar, even when the viewer can also read their conversation.
    const to = item.booking_id && item.to ? reservation(item.booking_id, day ? { date: day } : {}) : item.to
    // A booking the viewer reads is its client's: their picture or initial, or the person icon where the client gave no name; never the business's
    // logo. A booking the viewer cannot read keeps the resource's own picture.
    const client = item.kind === 'booking' && Boolean(item.booking_id && item.to)
    const picture = client && item.title.trim() ? { image: item.guest_image_url, avatar: true as const }
      : client ? { image: null, icon: 'i-lucide-user' }
      : { image: item.resource_image_url, image_fit: 'cover' as const, icon: item.kind === 'post' ? 'i-lucide-newspaper' : 'i-lucide-ticket' }
    // A day's card draws its lines, not a summary: its place is its first line, beside the photo, then its times.
    return { id: item.id, group: item.day_key, label: item.title, ...day ? { lines: [summary, facts].filter(Boolean) } : { summary, lines: [facts] },
      to: to ?? undefined, ...picture,
    }
  }
  if (view === 'year' && (occupancy || sessions) && !operation && !day) {
    // An offering's year marks the days of its scheduled times, as its month lists them.
    screen.year_grid = yearGrid(occupancy?.scheduled ?? new Set(items.filter(item => item.status !== 'cancelled').map(item => item.day_key)))
  } else if ((payload || sessions) && !operation && !day && window.grids.length) {
    const number = new Intl.NumberFormat(locale)
    screen.date_grid = {
      title: periodTitle, weekdays, today,
      months: window.grids.map(({ date, cells }) => {
        const key = date.toString().slice(0, 7)
        return { key, label: formatCalendarDate(date.toString(), locale, { month: 'long' }), ...root({ view: 'month', month: key, date: undefined, from: undefined }),
          days: cells.map(cell => {
            const scheduled = byDay.get(cell.key) ?? []
            const cancelled = scheduled.flatMap((item, index) => item.status === 'cancelled' ? [index] : [])
            const bookings = scheduled.filter(item => item.status !== 'cancelled')
            const entries = bookings.map(item => item.title)
            const bookedKinds = bookings.filter(item => item.kind === 'booking').map(({ id, product_kind: kind }) => {
              if (!kind || !PRODUCT_KINDS.includes(kind)) throw new Error(`Calendar booking ${id} has no valid product kind`)
              return { kind, vertical: organization.vertical }
            })
            const noun = bookedKinds.length ? resolveAggregateBookingPresentation(bookedKinds, locale) : undefined
            const booking_count = noun ? { value: number.format(bookedKinds.length), noun: bookedKinds.length === 1 ? noun.noun : noun.nounPlural } : undefined
            return { date: cell.key, label: String(cell.number), in_month: cell.inMonth, unavailable: isClosed(cell.key),
              entries, booking_count, ...(cancelled.length ? { cancelled_entry_indexes: cancelled } : {}),
              accessibility_label: [formatCalendarDate(cell.key, locale, dateLabel), booking_count && `${booking_count.value} ${booking_count.noun}`, ...entries, ...(cancelled.length ? [text('cancelled')] : []), ...(isClosed(cell.key) ? [text('blocked')] : [])].filter(Boolean).join(', '), to: dateTo(cell.key).to }
          }) }
      }),
    }
  } else if ((payload || sessions) && !operation && (day || view === 'list')) {
    if (day) screen.row_style = 'cards'
    const visible = [...byDay].filter(([key]) => day ? key === day : params.status === 'pending' || params.status === 'confirmed' && params.date || params.to || key.startsWith(month))
    for (const [key, values] of visible) {
      // A day's own title is its date, unless it is an offering's, titled with the offering's name.
      groups.push({ id: key, label: day && !product ? '' : formatCalendarDate(key, locale, dateLabel), ...(day ? {} : { to: dateTo(key).to }) })
      screen.rows.push(...values.map(row))
    }
    if (!screen.rows.length && !results) {
      screen.empty_title = day ? text('nothing_scheduled') : text('nothing_scheduled_in_value_1', { value_1: periodTitle })
      screen.empty_illustration = '/images/empty-states/calendar.webp'
      screen.empty_image_size = 112
    }
  }
  if (results && !results.bookings.length && !screen.rows.length) screen.empty_title = control.search?.empty_label
  if (!groups.length) delete screen.groups
  return screen
}

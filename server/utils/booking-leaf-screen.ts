import { moneyRequestRefusalText, openInvoicesQuery, paidAtCheckout, type OpenInvoice } from '~/server/domain/unpaid'
import { rentReviewKey, rentSettings } from '~/server/domain/rent-settings'
import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { childAddress, workspaceTodayBack } from '~/shared/dashboard-route'
import { bookingEditorPath } from '~/shared/messages-contract'
import { applicationLocale } from '~/server/utils/localization'
import { bookingChangeSessionsFrom, bookingChangeSlotRead, type BookingChangeFacts, type BookingChangeSlots } from '~/server/utils/dashboard-booking-details'
import { prepareStayHomeCores, stayAccessFor, stayExtension, stayExtensionNightsFrom, stayExtensionNightsQueries, stayMoveDate, stayMoveOptionsFrom, stayMoveOptionsQuery, stayMoveRefusal, type StayHomeCore, type StayMoveOption } from '~/server/domain/stays'
import { listingGrantSql } from '~/server/domain/listing-access'
import { phoneFieldWords, platformText } from '~/shared/platform-locales'
import { LONG_TERM_STAY_NIGHTS } from '~/shared/stay-cancellation'
import { isValidCalendarDate } from '~/shared/calendar-date'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { prepareDashboardBookingChangeRead, prepareDashboardBookingDatesRead } from '~/server/utils/dashboard-bookings'
import { bookingGuestReviewPane } from '~/server/utils/guest-review-screen'
import { bookingPane, bookingScreenBase, moneyRequestFrom, moneyRequestQueries, type BookingDraw } from '~/server/utils/booking-detail-screen'
import type { MemberPane } from '~/server/utils/dashboard-context'
import type { BatchQuery } from '~/server/db'
import { currencySymbol } from '~/server/utils/offering-setup'
import { BOOKING_HORIZON_DAYS, MAX_STAY_NIGHTS, STAY_PAYMENT_METHODS, isChannelManagedStay, stayGuestFirstName, stayPaymentMethodLabels } from '~/shared/bookings'
import { isCurrencyCode, currencyFractionDigits, type CurrencyCode } from '~/shared/currencies'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { resolveBookingPresentation } from '~/server/utils/booking-presentation'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { paymentHistoryMoney, paymentMoney } from '~/shared/payment-display'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { bookingScreenEndpoint } from '~/shared/catalog-routes'
import { agreementStatusLine } from '~/shared/agreements'
import { depositPaymentsQuery, depositReturnPath, type DepositReturnBarrier } from '~/server/domain/deposit-changes'
import type { RequestedCover } from '~/server/domain/rent-settings'
import { DEPOSIT_ENTRY_KINDS, depositLabel, type DepositEntryKind } from '~/shared/deposits'
import { addLocalDays, dateTimeFormat, formatCalendarDate, formatCalendarRange, formatTimestamp, localDateAt, localNow } from '~/utils/timezone'
import { isBookingDay } from '~/server/domain/requests'
import { BATCH_VIEWER, bookingListingScopeSql, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { keepsBookedMember } from '~/server/utils/provider-allocation'
import { BOOKABLE_PERSON_SQL, MEMBER_NAME_SQL } from '~/shared/member-scheduling'
import { bookableSessions, slotCalendars, slotReadQueries } from '~/server/utils/availability'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import type { ProductKind } from '~/shared/product-details'

type Text = (key: string, values?: Record<string, string | number>) => string
type BookingDatesFacts = Awaited<ReturnType<ReturnType<typeof prepareDashboardBookingDatesRead>['read']>>

const notFound = (message: string) => new HTTPError({ statusCode: 404, message })

/**
 * The small forms of a reservation — its dates, guest, private note, a payment recorded or a refund sent — as panes of the business's page.
 * First paint shares its reservation read with the visible detail pane. Standalone date and time forms read only their own fields.
 */
export function bookingLeafPane(event: H3Event, slug: string, bookingId: string, leaf: string, readMode: 'page' | 'standalone' = 'page'): MemberPane<CatalogScreenDocument> {
  if (leaf === 'guest-review') return bookingGuestReviewPane(event, slug, bookingId)
  if (leaf === 'person') return bookingPersonPane(event, slug, bookingId)
  const query = new URLSearchParams(Object.entries(getQuery(event)).flatMap(([key, value]) => typeof value === 'string' ? [[key, value]] : []))
  if (leaf === 'dates' && readMode === 'standalone') {
    const booking = prepareDashboardBookingDatesRead(bookingId)
    return { slug, statements: booking.queries, read: async member =>
      bookingLeafDocument(event, slug, bookingId, leaf, await booking.read(event, member, member.rows), query, null) }
  }
  // The days a change offers are thirty from the booking's own day, or from a later day the address names (`from`), never before today;
  // local midnight anywhere falls within two days of an instant in UTC.
  const later = leaf === 'change' ? changeWindowStart(getQuery(event).from) : null
  const starts = `max((SELECT starts_at FROM bookings WHERE organization_id = ${BATCH_VIEWER.organization} AND id = ?), ?)`
  const change = leaf === 'change' ? bookingChangeSlotRead({ query: BATCH_VIEWER.organization, params: [] }, bookingId, {
    from: { query: `strftime('%Y-%m-%dT00:00:00.000Z', max(${starts}, ?), '-2 days')`, params: [bookingId, later ?? '', new Date().toISOString()] },
    to: { query: `strftime('%Y-%m-%dT00:00:00.000Z', ${starts}, '+32 days')`, params: [bookingId, later ?? ''] },
  }, [{ query: `SELECT (${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ operations: ['update'] }))}) OR EXISTS (SELECT 1 FROM bookings b WHERE b.organization_id = ${BATCH_VIEWER.organization} AND b.id = ?
      AND ${bookingListingScopeSql('b.organization_id', 'b.product_id', BATCH_VIEWER.member, BATCH_VIEWER.role!, 'update', 'b')}) AS may_move`, params: [bookingId] }]) : null
  if (change && readMode === 'standalone') {
    const booking = prepareDashboardBookingChangeRead(bookingId)
    return { slug, statements: [...booking.queries, change.query], read: async member =>
      bookingLeafDocument(event, slug, bookingId, leaf, { booking: await booking.read(event, member, member.rows.slice(0, -1)) }, query, change.read(member.rows.at(-1)!)) }
  }
  // The homes a stay can move to are read beside it: whoever changes stays, or holds a listing grant to change the home.
  const homes = leaf === 'home' ? stayMoveOptionsQuery({ query: BATCH_VIEWER.organization, params: [] }, bookingId, {
    sql: `(${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ operations: ['update'] }))} OR ${listingGrantSql('c.organization_id', 'c.product_id', BATCH_VIEWER.member, 'update', BATCH_VIEWER.role!)})`, params: [] }) : null
  // What a later check-out added is read beside the stay: its home and the nights the address names, [from, to).
  const added = leaf === 'extension' ? extensionRange(getQuery(event)) : null
  const nights = added ? stayExtensionNightsQueries({ query: BATCH_VIEWER.organization, params: [] }, bookingId, added.from, added.to) : null
  const rent = leaf === 'payment' || leaf === 'dates' ? [{ query: `SELECT rent_settings_json FROM bookings WHERE organization_id=${BATCH_VIEWER.organization} AND id=?`, params: [bookingId] },
    ...leaf === 'payment' ? [openInvoicesQuery(BATCH_VIEWER.organization, bookingId), ...moneyRequestQueries(bookingId)] : []] : null
  const returning = ['deposit', 'deposit-return', 'deposit-entry-returned'].includes(leaf) ? [depositPaymentsQuery({ booking: { sql: '?', params: [bookingId] }, organization: { sql: BATCH_VIEWER.organization, params: [] } })] : null
  return bookingPane(event, slug, bookingId, async ({ read, query, rows, member }) => bookingLeafDocument(event, slug, bookingId, leaf, read, query, change ? change.read(rows[0]!) : null, homes ? stayMoveOptionsFrom(rows[0]!.results) : null,
    added && { ...added, rows }, rent ? (rows[0]?.results[0] as { rent_settings_json: string | null } | undefined)?.rent_settings_json ?? null : null, leaf === 'payment' ? await moneyRequestFrom(event, slug, bookingId, workspaceTodayBack(slug, query.get('back')) ?? bookingScreenBase(event, slug, bookingId, query.get('back')), member, rows.slice(2)) : undefined, returning ? rows[0]!.results : [], leaf === 'payment' ? rows[1]!.results as OpenInvoice[] : []),
  change ? [change.query] : homes ? [homes] : nights ?? rent ?? returning ?? [], change ? 'change' : 'document')
}

/** Who an upcoming consultation or experience is with, and the members who can hold it instead: a booking manager's choice, read in the booking's batch. */
function bookingPersonPane(event: H3Event, slug: string, bookingId: string): MemberPane<CatalogScreenDocument> {
  const people: BatchQuery = { query: `SELECT m.id, ${MEMBER_NAME_SQL} AS name FROM bookings b
    JOIN products p ON p.id = b.product_id AND p.organization_id = b.organization_id
    JOIN member m ON m.organizationId = b.organization_id JOIN user u ON u.id = m.userId
    LEFT JOIN member_scheduling ms ON ms.member_id = m.id AND ms.organization_id = m.organizationId
    WHERE b.organization_id = ${BATCH_VIEWER.organization} AND b.id = ? AND ${BOOKABLE_PERSON_SQL('p.kind')} ORDER BY lower(${MEMBER_NAME_SQL}), m.id`, params: [bookingId] }
  return bookingPane(event, slug, bookingId, async ({ read, query, rows, member }) => {
    const locale = applicationLocale(event)
    const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
    const timed = read.booking.unit === 'slot' && read.booking.type === 'booking' ? read.booking : null
    if (!timed?.product_kind || !keepsBookedMember(timed.product_kind) || !timed.available_actions.includes('move') || timed.version === null
      || !await roleAllows({ organizationId: member.organization.id, role: member.organization.role, permissions: { operations: ['update'] } })) throw notFound('This booking cannot be given to someone else')
    const back = bookingScreenBase(event, slug, bookingId, query.get('back'))
    const title = timed.vertical === 'service' ? t('booking_attorney') : platformText(locale, 'vertical.host')
    const choices = (rows[0]!.results as Array<{ id: string; name: string }>).map(person => ({ value: person.id, label: person.name }))
    return { title, presentation: dashboardPresentation, rows: [], save_label: t('save'), cancel_label: t('cancel'), back_to: back, allow_unchanged: false,
      fields: [{ key: 'assigned_member_id', label: title, kind: 'radio', value: timed.assigned_member_id ?? '', choices, hide_label: true }],
      commit: { kind: 'submit_request', path: `/api/dashboard/bookings/${encodeURIComponent(bookingId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH', base: { version: timed.version }, return_to: back } }
  }, [people])
}

/** The nights an extension added, [from, to), and the version the dates save made, as that save names them; anything else asks nothing. */
function extensionRange({ from, to, version }: Record<string, unknown>) {
  const saved = typeof version === 'string' && /^[1-9]\d{0,9}$/.test(version) ? Number(version) : null
  if (saved === null || !isValidCalendarDate(from) || !isValidCalendarDate(to) || to <= from || to > addLocalDays(from, MAX_STAY_NIGHTS)) return null
  return { from, to, version: saved }
}

/** A later window's first day, from the change form's address, as an instant at UTC midnight: a day within the booking horizon, or refused. */
function changeWindowStart(from: unknown) {
  if (from === undefined) return null
  // Any timezone's today is within a day of UTC's, so a day past this is past the horizon everywhere; the document checks the booking's own.
  if (!isValidCalendarDate(from) || from > addLocalDays(new Date().toISOString().slice(0, 10), BOOKING_HORIZON_DAYS + 1)) throw refuseWindow()
  return `${from}T00:00:00.000Z`
}

const refuseWindow = () => new HTTPError({ statusCode: 400, message: `Choose a day within ${BOOKING_HORIZON_DAYS} days of today`, data: { code: 'CHANGE_WINDOW_OUT_OF_RANGE', field: 'from' } })

async function bookingLeafDocument(event: H3Event, slug: string, bookingId: string, leaf: string, read: BookingDraw['read'] | BookingDatesFacts | { booking: BookingChangeFacts | null }, query: URLSearchParams, change: { parts: D1Result[]; slots: BookingChangeSlots } | null, homes: StayMoveOption[] | null = null,
  added: { from: string; to: string; version: number; rows: D1Result[] } | null = null, rentData: string | null = null, asking?: Awaited<ReturnType<typeof moneyRequestFrom>>, depositPayments: unknown[] = [], invoices: OpenInvoice[] = []): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const org = encodeURIComponent(slug)
  const path = `/api/dashboard/bookings/${encodeURIComponent(bookingId)}`
  const requestedBack = query.get('back')
  const todayBack = workspaceTodayBack(slug, requestedBack)
  const back = todayBack ?? bookingScreenBase(event, slug, bookingId, requestedBack)
  const bookingAddress = todayBack ? bookingEditorPath(slug, bookingId) : back
  const bookingOrigin: Record<string, string> = todayBack ? { back: todayBack } : {}
  const bookingChild = (leaf: string, options: Record<string, string> = {}) =>
    childAddress(bookingAddress, leaf, { ...options, ...bookingOrigin })
  const form = (title: string, fields: CatalogField[], commit: Extract<NonNullable<CatalogScreenDocument['commit']>, { kind: 'submit_request' }>, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument =>
    ({ title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), back_to: back, commit, ...extra })
  const text = (key: string, label: string, value: string, more: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'text', value, trim: true, ...more })
  if (leaf === 'change' && change) {
    const timed = read.booking?.unit === 'slot' && read.booking.type === 'booking' ? read.booking : null
    const { parts: [moves], slots } = change
    // A visit that has ended is not moved, as its detail offers no change and the move refuses it: by its end time, so a request still pending
    // after its visit is refused too (complete is only a confirmed visit's).
    if (!timed || (timed.ends_at !== null && timed.ends_at <= new Date().toISOString()) || !timed.booking_id || timed.version === null || !timed.product_id || !timed.available_actions.includes('move')) throw notFound('This booking cannot be changed')
    // Moving a booking is for whoever may change it: an operations role, or the member its listing names for updates.
    if (!(moves!.results[0] as { may_move: number } | undefined)?.may_move) throw new HTTPError({ statusCode: 404, message: 'Conversation not found or access denied', data: { code: 'THREAD_NOT_FOUND', field: 'bookingId' } })
    // Thirty days at a time from the booking's own day to the booking horizon: Later times opens the next thirty, Earlier times the thirty before.
    const horizon = addLocalDays(localNow(timed.timezone).date, BOOKING_HORIZON_DAYS)
    const requested = query.get('from')
    if (requested !== null && (requested < timed.booking_date || requested >= horizon)) throw refuseWindow()
    const from = requested ?? timed.booking_date
    const window = { from, to: addLocalDays(from, 30) < horizon ? addLocalDays(from, 30) : horizon }
    const changeAt = (day: string) => bookingChild('change', { change_from: day })
    const earlier = addLocalDays(from, -30) > timed.booking_date ? addLocalDays(from, -30) : timed.booking_date
    const booked = { product_id: timed.product_id, location_id: timed.location_id, timezone: timed.timezone, location_title: timed.location_title, product_session_id: timed.product_session_id, party_size: timed.party_size }
    const here = bookingChangeSessionsFrom(slots, booked, window)
    // A table may move to the business's tables at another of its locations.
    const elsewhere = timed.product_kind === 'table' ? timed.locations!.filter(location => location.id !== timed.location_id) : []
    const others = elsewhere.map(location => bookingChangeSessionsFrom(slots, booked, { ...window, locationId: location.id }))
    const sessions = [...here, ...others.flat()]
    const choices = sessions.map(row => {
      const day = formatTimestamp(row.starts_at, locale, row.timezone, { weekday: 'long', month: 'long', day: 'numeric' })
      return { value: row.id, label: formatTimestamp(row.starts_at, locale, row.timezone, { hour: 'numeric', minute: '2-digit' }),
        group: elsewhere.length ? `${row.location_title} · ${day}` : day, body: { product_session_id: row.id, product_id: row.product_id } }
    })
    const noun = resolveBookingPresentation(timed.product_kind!, timed.vertical, locale).noun
    const cancellation = timed.policy?.items.find(item => item.id === 'cancellation')?.text
    // A consultation changes only when the client accepts; any other booking moves when the business moves it.
    const apply = timed.product_kind !== 'service'
    return form(t('what_do_you_want_to_change'), [
      { key: 'product_session_id', label: t('time'), kind: 'radio', value: timed.product_session_id ?? '', choices, empty_label: t('no_open_times_on_this_day') },
      { key: 'party_size', label: getVerticalCopy(timed.vertical, locale).guestsLabelPlural.replace(/^./u, letter => letter.toUpperCase()), kind: 'number', value: String(timed.party_size ?? 1), min: 1, max: 99 },
    ], { kind: 'submit_request', path: `${path}/move?org=${org}`, method: 'POST', base: { apply, version: timed.version }, idempotency_key: 'idempotency_key', return_to: back },
    { rows: [
      ...from > timed.booking_date ? [{ id: 'earlier', label: t('earlier_times'), summary: formatCalendarRange(earlier, addLocalDays(from, -1), locale), icon: 'i-lucide-chevron-left', to: changeAt(earlier) }] : [],
      ...window.to < horizon ? [{ id: 'later', label: t('later_times'), icon: 'i-lucide-chevron-right', to: changeAt(window.to),
        summary: formatCalendarRange(window.to, addLocalDays(window.to, 30) < horizon ? addLocalDays(window.to, 29) : addLocalDays(horizon, -1), locale) }] : []],
      save_label: t(apply ? 'move' : 'send_request'), allow_unchanged: false, intro: { title: t('value_1_details', { value_1: noun.replace(/^./u, letter => letter.toUpperCase()) }), rows: [{ id: 'booked', label: timed.name, image: timed.resource_photo_urls[0] ?? timed.locations!.find(location => location.id === timed.location_id)?.image_url ?? null }] },
      lead: [apply ? '' : (guestFirst => guestFirst ? t('nothing_changes_until_value_1_accepts', { value_1: guestFirst }) : t('nothing_changes_until_they_accept'))(stayGuestFirstName(timed.guest_name)), cancellation].filter(Boolean).join(' ') })
  }

  if (leaf === 'dates') {
    if (!('may_overbook' in read) || read.may_overbook === undefined) throw notFound('This reservation has no dates to change')
    const night = read.booking
    if (night.unit !== 'nights' || !('version' in night)) throw notFound('This reservation has no dates to change')
    const currency = night.currency
    if (!isCurrencyCode(currency)) throw new Error(t('unsupported_stay_currency_value_1', { value_1: currency }))
    const recordedArrival = isBookingDay(night.starts_at) ? '' : dateTimeFormat('en-GB', { timeZone: night.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(night.starts_at))
    const total = 'total_minor' in night ? night.total_minor : undefined
    const rate = 'monthly_rate_minor' in night ? night.monthly_rate_minor ?? null : null
    const schedule = rentSettings('rent_settings_json' in read ? read.rent_settings_json : rentData).rent_schedule
    const mayPrice = total !== undefined && !schedule
    return form(t(mayPrice ? 'change_dates_guests_and_price' : 'what_do_you_want_to_change'), [
      { key: 'check_in_date', label: t('check_in'), kind: 'date', value: night.check_in_date, today: localDateAt(new Date(), night.timezone) },
      { key: 'check_out_date', label: t(schedule?.last_due_on === null ? 'rent_calendar_block_ends' : 'checkout'), kind: 'date', value: night.check_out_date, not_before: { field: 'check_in_date', days: 1 }, today: localDateAt(new Date(), night.timezone) },
      { key: 'adults', label: t('adults'), kind: 'number', value: String(night.adults), min: 1 },
      { key: 'children', label: t('children'), kind: 'number', value: String(night.children), min: 0 },
      { key: 'infants', label: t('infants'), kind: 'number', value: String(night.infants), min: 0, max: 99 },
      // The arrival a host recorded, blank while the guest arrives at the home's check-in time.
      { key: 'arrival_time', label: t('arrival_time'), kind: 'time', value: recordedArrival === (read.home?.check_in_time ?? null) ? '' : recordedArrival, optional: true, empty_as_null: true,
        placeholder: read.home?.check_in_time ? t('at_check_in_value_1', { value_1: clockLabel(locale, read.home.check_in_time) }) : t('at_check_in') },
      ...(mayPrice ? stayPrice(t, currency, total, rate) : []),
    // A reader who prices the stay is asked next what a later check-out adds to it: the save names that screen, or the stay's page.
    ], { kind: 'submit_request', path: `${path}/move?${new URLSearchParams({ org: slug, back })}`, method: 'POST', base: { version: night.version }, ...(total === undefined ? { return_to: back } : { return_key: 'to' }),
      override: overlapOverride(t, read.may_overbook === true && t('save_anyway')) }, { allow_unchanged: false })
  }

  if (!('manage' in read)) throw notFound('Booking screen not found')
  // The business's own stay, or its timed booking: the two reads a reservation has for the people who run it.
  const record = read.booking
  const night = record.unit === 'nights' && 'available_actions' in record && 'version' in record ? record : null
  const timed = record.unit === 'slot' && record.type === 'booking' ? record : null

  // Every other home of the business: one that can take the stay is chosen; one that cannot says why, and a smaller one says how many it sleeps.
  if (leaf === 'home') {
    if (!night || !homes || !night.available_actions.includes('move_home')) throw notFound('This stay cannot move to another home')
    const guest = stayGuestFirstName(night.guest_name)
    return form(t('change_home'), [{ key: 'product_id', label: t('home'), kind: 'radio', value: '', choice_layout: 'cards', empty_label: t('this_business_has_no_other_home'),
      choices: homes.map(home => {
        const refusal = stayMoveRefusal(home, locale, true)
        return { value: home.product_id, label: home.internal_name, ...refusal ? { description: refusal, disabled: true as const }
          : home.max_guests < home.party ? { description: t('sleeps_value_1_this_stay_has_value_2_guests', { value_1: home.max_guests, value_2: home.party }) } : {} }
      }) }],
    { kind: 'submit_request', path: `${path}/home?org=${org}`, method: 'POST', base: { version: night.version }, return_to: back },
    { save_label: t('move_guest'), allow_unchanged: false, require_valid_save: true,
      lead: t('move_value_2_for_value_1_the_total_stays_the_same_and_they_are_not_sent_a_message', { value_1: formatCalendarRange(stayMoveDate(night), night.check_out_date, locale),
        value_2: guest ?? platformText(locale, 'cms_metadata.today.the_guest') }) })
  }

  if (leaf === 'guest') {
    if (night && night.channel === 'direct' && night.status !== 'cancelled' && !(night.status === 'pending' && night.respond_by)) {
      return form(t('guest'), [
        text('guest_name', t('name'), night.guest_name ?? '', { max_length: 200 }),
        { key: 'guest_email', label: t('email'), kind: 'text', value: night.guest_email ?? '', trim: true, optional: true, empty_as_null: true, max_length: 254, ...(night.guest_email ? {} : { hint: t('optional') }) },
        // The number is dialled from the home's country until the host picks another.
        ...('guest_phone' in night ? [{ key: 'guest_phone', label: t('phone'), kind: 'phone', phone: phoneFieldWords(locale, 'home' in read && read.manage ? read.home?.location?.address?.regionCode : null), value: night.guest_phone ?? '', trim: true, optional: true, empty_as_null: true, max_length: 40, hint: t('optional') } satisfies CatalogField] : []),
      ], { kind: 'submit_request', path: `${path}?org=${org}`, method: 'PATCH', base: { version: night.version }, return_to: back },
      { ...(night.guest_email ? {} : { lead: t('add_the_guest_s_email_to_message_them_from_blawby') }) })
    }
    // A timed booking's guest gave their own details: read here, with the ways to reach them.
    const guest = timed ?? night
    if (!guest) throw notFound('This reservation has no guest')
    const email = 'guest_email' in guest ? guest.guest_email : null
    const phone = 'guest_phone' in guest ? guest.guest_phone : null
    const conversation = 'conversation_id' in guest && typeof guest.conversation_id === 'string' ? guest.conversation_id : null
    const rows: CatalogRow[] = [
      ...(email ? [{ id: 'email', label: t('email'), value: email, copy_value: email }] : []),
      ...(phone ? [{ id: 'phone', label: t('phone'), value: phone, external_url: `tel:${phone}`, copy_value: phone }] : []),
      ...(conversation ? [{ id: 'message', label: t('message'), icon: 'i-lucide-message-circle', to: `/dashboard/${org}/messages/${encodeURIComponent(conversation)}` }] : []),
    ]
    return { title: guest.guest_name ?? '', presentation: dashboardPresentation, rows, fields: [], back_to: back }
  }

  if (leaf === 'private-note') {
    const editable = timed ? timed.booking_id && timed.version !== null : night && !(night.status === 'pending' && night.respond_by)
    const noted = timed ?? night
    if (!editable || !noted || noted.version === null) throw notFound('This reservation has no private note editor')
    return form(t('private_note'), [
      { key: 'private_notes', label: t('private_note'), kind: 'textarea', value: ('private_notes' in noted ? noted.private_notes : null) ?? '', max_length: 2000, remaining_label: t('available'), optional: true, trim: true },
    ], { kind: 'submit_request', path: `${path}?org=${org}`, method: 'PATCH', base: { version: noted.version }, return_to: back }, { lead: t('only_your_team_can_see_this_note') })
  }

  if (leaf === 'payment') {
    const stay = night?.total_minor !== undefined && !isChannelManagedStay(night) ? night : null
    const session = timed?.balance ? timed : null
    const rentAction = query.get('rent_action')
    const paymentAddress = (options?: Record<string, string>) => bookingChild('payment', options)
    const { row: owing, ask = null, asked = null } = asking ?? {}
    const guest = stayGuestFirstName(night?.guest_name ?? null) ?? platformText(locale, 'cms_metadata.today.the_guest')
    const requestFrom: CatalogScreenDocument['intro'] = night && 'home' in read ? { title: t('request_money'), rows: [{ id: 'guest', ...(night.guest_name ? { avatar: true as const, avatar_name: night.guest_name } : {}), image: ('guest_image_url' in night ? night.guest_image_url : null) ?? null, label: guest,
      summary: [`${formatCalendarRange(night.check_in_date, night.check_out_date, locale)} • ${platformText(locale, 'cms_metadata.stay.value_guest_value_guests', { count: night.adults + night.children + night.infants, value: night.adults + night.children + night.infants })}`, read.home?.internal_name ?? read.home?.name].filter(Boolean).join('\n') }] } : undefined
    // A stay whose guest cannot be asked for money says why, over the one thing that would change it.
    if (rentAction === 'request' && night?.total_minor !== undefined && asking?.refusal) {
      return { title: t('request_money'), presentation: dashboardPresentation, fields: [], back_to: back, intro: requestFrom,
        rows: [{ id: 'request-money-refused', label: moneyRequestRefusalText(asking.refusal, locale) }, ...asking.action ? [asking.action] : []] }
    }
    const currency = stay?.currency ?? session?.balance?.currency
    const timezone = stay?.timezone ?? session?.timezone
    if (!isCurrencyCode(currency) || !timezone) throw notFound(t('this_stay_records_no_payments_here'))
    const periods = stay?.installments ?? null
    const open = (period: { amount_minor: number; paid_minor: number }) => Math.max(period.amount_minor - period.paid_minor, 0)
    const outstanding = periods?.reduce((sum, period) => sum + open(period), 0) ?? 0
    const today = localDateAt(new Date(), timezone)
    const selected = query.get('period_start')
    const first = selected ? periods?.find(period => period.period_start === selected) : periods?.find(period => open(period) > 0)
    const overdue = first && first.due_on <= today && open(first) > 0 ? first : undefined
    const settings = rentSettings(rentData)
    const autopayOn = Boolean(settings.autopay?.activated_at || settings.autopay?.stopping_at)
    const lease = Boolean(stay && periods && stay.online_payments && !paidAtCheckout(stay.online_payments))
    const canConfirm = stay && stay.status === 'confirmed' && stay.online_payments && !paidAtCheckout(stay.online_payments)
      && (lease || (Date.parse(stay.check_out_date) - Date.parse(stay.check_in_date)) / 86_400_000 >= LONG_TERM_STAY_NIGHTS)
    const endpoint = `${path}/rent-link?org=${org}`
    const request = (id: string, label: string, body: Record<string, unknown>, options: { success_label?: string; copy_response_value?: string } = {}): CatalogRow =>
      ({ id, label, action: { kind: 'request', label, requests: [{ path: endpoint, method: 'POST', body }], ...options } })
    const future = periods?.filter(period => period.due_on > today && open(period) > 0) ?? []
    // A request stays the one way to pay while it is open, even when its message did not reach the guest.
    const requestOpen = asking?.refusal === 'requested'
    const cancels = (id: string, label: string, row: Partial<CatalogRow> = {}, payment?: string): CatalogRow => ({ id, label, ...row, action: { kind: 'request', label: t('cancel_request'),
      requests: [{ path: endpoint, method: 'POST', body: { operation: 'cancel_request', ...(payment ? { payment_id: payment } : {}) } }],
      confirm: { title: t('cancel_request'), detail: t('cancel_request_help'), confirm_label: t('cancel_request'), cancel_label: t('back') }, return_to: paymentAddress({ rent_action: 'history' }) } })
    // An invoice Stripe would not close when the stay was cancelled, or its month's receipts changed, still collects what it was made for.
    const stale = invoices.filter(({ requested, amount, period_start: month }) => {
      if (stay?.status === 'cancelled') return true
      const period = periods?.find(entry => entry.period_start === month)
      return !requested && (!period || open(period) !== amount)
    })
    if (rentAction === 'request') {
      if (!stay || !ask) throw notFound(t('no_future_rent_to_collect'))
      // With the deposit still to be received the request is for the move-in costs: rent, the deposit and any one-time charges, as the lines of one charge.
      const moveIn = ask.deposit
      const title = t(moveIn ? 'move_in_costs' : 'request_money')
      const amountLabel = t('amount_value_1', { value_1: currency })
      const digits = currencyFractionDigits(currency)
      const least = moveIn ? 0 : ask.minimum_minor
      const rentLabel = periods ? t('rent') : t('balance')
      const amountField: CatalogField = { key: 'amount_minor', ...(moveIn ? { label: rentLabel, hint: ask.due.map(due => due.label).join(', ') }
        : { section_heading: t('how_much_would_you_like_to_request_from_value_1', { value_1: guest }), hide_label: true as const, label: amountLabel }), placeholder: amountLabel,
      kind: 'money', prefix: currencySymbol(currency), minor_digits: digits, value: minorAmountToMajor(ask.due_minor, currency),
      min: least, max: ask.owed_minor, // Less owed than the minimum charge leaves no amount that can be sent: the refusal names the minimum, not the amount owed.
      invalid_label: !moveIn && ask.owed_minor < ask.minimum_minor ? t('request_money_minimum_help', { value_1: formatMinorAmount(ask.minimum_minor, currency, locale) }) : t('request_money_amount_help', { value_1: formatMinorAmount(ask.owed_minor, currency, locale) }),
      ...(ask.step_minor > 1 ? { amount_step: { minor: ask.step_minor, label: t('request_money_multiple_of', { value_1: formatMinorAmount(ask.step_minor, currency, locale) }) } } : {}),
      excluded_ranges: ask.gaps.map(({ from, to, below, above }) => { const from_above = formatMinorAmount(above, currency, locale); return { from, to,
        label: below ? t('request_money_up_to_or_at_least', { value_1: formatMinorAmount(below, currency, locale), value_2: from_above }) : t('request_money_at_least', { value_1: from_above }) } }) }
      const noteField: CatalogField = { key: 'note', label: t('note'), hint: t('let_value_1_know_why_youre_requesting_money', { value_1: guest }), kind: 'textarea', value: '', rows: 5, max_length: 1000,
        character_count: { label: t('value_1_characters_available', { value_1: '{remaining}' }), locale }, trim: true, optional: true, omit_empty: true }
      const commit = { kind: 'submit_request' as const, path: endpoint, method: 'POST' as const, base: { operation: 'request_money' }, idempotency_key: 'idempotency_key', return_to: paymentAddress({ rent_action: 'history' }) }
      if (moveIn) return form(title, [
        { key: 'deposit', label: `${moveIn.label} · ${formatMinorAmount(moveIn.owed_minor, currency, locale)}`, kind: 'toggle', inline_toggle: true, value: 'true',
          hint: t('move_in_deposit_due_on', { date: formatCalendarDate(moveIn.due_on, locale, { month: 'short', day: 'numeric', year: 'numeric' }) }) },
        ...(ask.owed_minor ? [amountField] : []),
        { key: 'charges', label: t('one_time_charges'), kind: 'records', optional: true,
          value: '[]',
          records: { item_label: t('charge_value_1'), remove_label: t('remove_value_1'), add_label: t('add_a_charge'), columns: [
            { key: 'label', label: t('what_it_s_for'), kind: 'text' }, { key: 'amount_minor', label: t('amount'), kind: 'money', minor_digits: digits, suffix: currency },
            { key: 'note', label: t('note'), kind: 'text', optional: true, hint: t('optional') },
          ] } },
        noteField,
      ], commit, { save_label: t('send'), cancel_label: t('back'), intro: requestFrom, form_total: { label: t('total'), invalid_label: t('request_money_amount_help', { value_1: formatMinorAmount(Number.MAX_SAFE_INTEGER, currency, locale) }), currency, locale, parts: [
        { field: 'deposit', amount_minor: moveIn.owed_minor }, ...(ask.owed_minor ? [{ field: 'amount_minor' }] : []), { field: 'charges', column: 'amount_minor' }] } })
      return form(title, [amountField, noteField], commit,
      { save_label: t('send'), cancel_label: t('back'), back_step_label: t('back'), intro: requestFrom, steps: [
        { id: 'request', title, progress: '', fields: ['amount_minor', 'note'], next_label: t('next') },
        { id: 'review', title, progress: '', back_label: t('back'), fields: [], review: {
          edit_label: t('edit'), apply_label: t('apply'), cancel_label: t('back'), close_label: t('close'),
          rows: [{ id: 'amount', label: amountLabel, step: 'request', value: { field: 'amount_minor' } },
            { id: 'note', label: t('note'), step: 'request', value: { field: 'note' } }],
        } },
      ] })
    }
    if (canConfirm && stay && rentAction === 'terms') {
      const contractual = { field: 'rent_full_installments', values: ['true'] }
      const schedule = settings.rent_schedule
      const fixed = { field: 'rent_ongoing', values: ['false'] }
      return form(t('confirm_lease_terms'), [
        { key: 'monthly_rate_minor', label: t('monthly_rent'), kind: 'money', suffix: currency, minor_digits: currencyFractionDigits(currency),
          value: stay.monthly_rate_minor ? String(minorAmountToMajor(stay.monthly_rate_minor, currency)) : '' },
        { key: 'rent_due_day', label: t('rent_due_day'), kind: 'number', value: settings.rent_due_day ? String(settings.rent_due_day) : '', min: 1, max: 31 },
        { key: 'rent_full_installments', label: t('rent_full_installments'), kind: 'toggle', value: String(Boolean(schedule)) },
        { key: 'rent_ongoing', label: t('rent_month_to_month'), kind: 'toggle', value: String(schedule?.last_due_on === null), visible_when: [contractual] },
        { key: 'rent_first_due_on', label: t('rent_first_full_due_date'), kind: 'date', value: schedule?.first_due_on ?? '', visible_when: [contractual] },
        { key: 'rent_last_due_on', label: t('rent_last_full_due_date'), kind: 'date', value: schedule?.last_due_on ?? '', visible_when: [contractual, fixed] },
        { key: 'rent_second_due_day', label: t('rent_second_due_day'), kind: 'number', value: schedule?.second_due_day ? String(schedule.second_due_day) : '',
          min: 2, max: 31, optional: true, omit_empty: true, visible_when: [contractual] },
        { key: 'rent_second_amount_minor', label: t('rent_second_amount'), kind: 'money', suffix: currency, minor_digits: currencyFractionDigits(currency),
          value: schedule?.second_amount_minor ? minorAmountToMajor(schedule.second_amount_minor, currency) : '', optional: true, omit_empty: true, visible_when: [contractual] },
      ], { kind: 'submit_request', path: `${path}?org=${org}`, method: 'PATCH', base: { version: stay.version }, return_to: paymentAddress() },
      { lead: t('confirm_lease_terms_help') })
    }
    if (lease && stay && periods && (rentAction === 'autopay' || rentAction === 'collection')) {
      const autopay = rentAction === 'autopay'
      const eligible = autopay && settings.autopay && !settings.autopay.activated_at && !settings.autopay.requested_minor
        ? future.filter(period => period.period_start === settings.autopay?.period_start)
        : autopay ? future : periods.filter(period => open(period) > 0)
      if (!eligible.length || settings.rent_schedule?.stopped_on || (autopay && settings.autopay?.activated_at)) throw notFound(t('no_future_rent_to_collect'))
      const amount = (value: number) => formatMinorAmount(value, currency, locale)
      const date = (value: string) => formatCalendarDate(value, locale, { month: 'short', day: 'numeric', year: 'numeric' })
      const title = t(autopay ? 'invite_rent_autopay' : 'collect_rent_in_blawby')
      const credit = Math.max(0, (stay.paid_minor ?? 0) - periods.reduce((sum, period) => sum + period.paid_minor, 0))
      return form(title, [{
        key: 'period_start', label: t('first_rent_collection'), kind: 'select', value: eligible[0]!.period_start,
        choices: eligible.map(period => {
          const due = date(period.due_on)
          const collection = !autopay && period.due_on < today ? `${date(today)} · ${t('due_value_1', { value_1: due })}` : due
          return { value: period.period_start, label: t('value_1_value_2_left', { value_1: collection, value_2: amount(open(period)) }) }
        }),
      }, { key: 'reviewed', label: t('rent_reviewed'), kind: 'toggle', value: 'false', accepted_value: 'true' }],
      { kind: 'submit_request', path: endpoint, method: 'POST', base: { operation: autopay ? 'invite_autopay' : 'collect_in_blawby',
        review_key: await rentReviewKey(stay.version, periods) }, idempotency_key: 'idempotency_key', return_to: paymentAddress() },
      { lead: t(autopay ? 'rent_autopay_invitation_help' : 'collect_rent_in_blawby_help'), save_label: title, rows: [
        ...periods.map(period => ({
          id: period.period_start, label: date(period.due_on),
          value: t('rent_review_amounts', { value_1: amount(period.paid_minor), value_2: amount(open(period)) }),
          lines: period.proposed_paid_minor > 0 ? [t('rent_review_proposed_allocation', { value_1: amount(period.proposed_paid_minor) })] : undefined,
        })),
        { id: 'balance', label: t('rent_review_outstanding'), value: amount(stay.ongoing_rent ? stay.balance_minor ?? 0 : outstanding) },
        ...(credit ? [{ id: 'credit', label: t('rent_review_credit'), value: amount(credit) }] : []),
      ] })
    }
    const actions: CatalogRow[] = stale.map(invoice => cancels(`open-invoice-${invoice.id}`, t('payment_still_open'), { value: formatMinorAmount(invoice.amount, invoice.currency, locale),
      summary: invoice.period_start ? formatCalendarDate(invoice.period_start, locale, { month: 'long', year: 'numeric' }) : undefined }, invoice.id))
    if (stay && owing) {
      // Show the open request and its action before the payments that answered earlier requests.
      const day = (at: string) => formatCalendarDate(localDateAt(new Date(at), timezone), locale, { month: 'short', day: 'numeric' })
      const requested = (id: string, amount: number, to: string, covers: RequestedCover[], { failure, ...state }: Pick<CatalogRow, 'note' | 'value_detail'> & { failure?: string | null }): CatalogRow => ({ id, avatar: true, avatar_name: stay.guest_name ?? undefined, image_size: 48, image: stay.guest_image_url ?? null,
        label: t('you_requested_value_1_from_value_2', { value_1: paymentHistoryMoney(amount, currency, locale), value_2: stayGuestFirstName(stay.guest_name) ?? platformText(locale, 'cms_metadata.today.the_guest') }), summary: t(covers.some(line => line.kind === 'deposit') ? 'move_in_costs' : periods ? 'rent' : 'balance'),
        lines: [...(failure ? [failure] : []), ...costs(covers) ?? [], `${stay.channel_booking_id ?? bookingId.slice(0, 8).toUpperCase()} · ${formatCalendarRange(stay.check_in_date, stay.check_out_date, locale)}`, owing.product_name], ...state, to, open_label: t('review_details') })
      // A request for more than rent names each of its lines.
      const costs = (covers: RequestedCover[]) => covers.some(line => line.kind === 'deposit' || line.kind === 'fee') ? covers.map(line => [line.label, formatMinorAmount(line.amount_minor!, currency, locale), line.note].filter(Boolean).join(' · ')) : null
      if (asked && owing.conversation_id) actions.push(requested('money-request', asked.amount_minor, `/dashboard/${org}/messages/${encodeURIComponent(owing.conversation_id)}`, asked.lines,
        { failure: asked.failure, note: asked.state === 'failed' ? { label: t('payment_failed'), status: 'warning' } : asked.state === 'scheduled' ? { label: t('charged_on_value_1', { value_1: formatCalendarDate(asked.due_on, locale, { month: 'short', day: 'numeric' }) }), status: 'neutral' }
          : { label: t('awaiting_payment_since_value_1', { value_1: day(asked.sent_at) }), status: 'warning' } }))
      if (requestOpen) actions.push(cancels('cancel-request', t('cancel_request')))
      else if (asking?.action) actions.push(asking.action)
      for (const paid of stay.online_payments?.filter(payment => payment.requested) ?? []) actions.push(requested(paid.payment_id, paid.captured_minor, `/dashboard/${org}/bookings/payment/${encodeURIComponent(paid.payment_id)}`, paid.covers ?? [],
        { value_detail: t('paid_on_value_1', { value_1: day(paid.created_at) }) }))
    }
    if (rentAction === 'history') {
      return { title: t('payments'), presentation: dashboardPresentation, fields: [], rows: actions, back_to: back, empty_title: t('nothing_recorded_yet') }
    }
    if (lease && overdue && !requestOpen) {
      actions.push(request('copy-rent-link', t('copy_link'), { operation: 'payment_link', period_start: overdue.period_start }, { copy_response_value: 'pay_url', success_label: t('payment_link_copied') }))
    }
    if (lease && !selected) {
      const enabled = Boolean(settings.reminders_enabled_at)
      actions.push(request('rent-reminders', enabled ? t('turn_off_rent_reminders') : t('turn_on_rent_reminders'), { operation: 'reminders', enabled: !enabled }))
      if (settings.rent_schedule?.last_due_on === null && !settings.rent_schedule.stopped_on) {
        actions.push({ id: 'end-ongoing-rent', label: t('rent_end_collection'), action: {
          kind: 'request', label: t('rent_end_collection'), requests: [{ path: endpoint, method: 'POST', body: { operation: 'end_ongoing_rent' } }],
          confirm: { title: t('rent_end_collection'), detail: t('rent_end_collection_help'), confirm_label: t('rent_end_collection'), cancel_label: t('cancel') },
        } })
      }
      if (settings.collection_start) {
        actions.push(request('rent-collect-outside', t('collect_rent_outside_blawby'), { operation: 'collect_outside_blawby' }))
      } else if (!settings.rent_schedule?.stopped_on && stay?.monthly_rate_minor && periods?.some(period => open(period) > 0)) {
        const setupQuery = { rent_action: 'collection' }
        actions.push({ id: 'rent-collect-blawby', label: t('collect_rent_in_blawby'),
          to: paymentAddress(setupQuery), document: { kind: 'catalog_screen', endpoint: bookingScreenEndpoint(slug, bookingId, 'payment', { ...setupQuery, ...bookingOrigin }) } })
      }
      if (!settings.rent_schedule?.stopped_on && stay?.monthly_rate_minor && future.length && !settings.autopay?.activated_at && !requestOpen) {
        const setupQuery = { rent_action: 'autopay' }
        actions.push({ id: 'rent-autopay-invite', label: t('invite_rent_autopay'), ...(settings.autopay?.failure ? { value: t('payment_failed'), summary: settings.autopay.failure } : { value: settings.autopay ? t('rent_autopay_invitation_pending') : undefined }),
          to: paymentAddress(setupQuery), document: { kind: 'catalog_screen', endpoint: bookingScreenEndpoint(slug, bookingId, 'payment', { ...setupQuery, ...bookingOrigin }) } })
      }
      if (autopayOn || settings.autopay && !settings.autopay.requested_minor) actions.push(request('rent-autopay-stop', t('stop_rent_autopay'), { operation: 'stop_autopay' }))
    }
    if (canConfirm && !selected && !autopayOn && !settings.rent_schedule?.stopped_on) {
      const termsQuery = { rent_action: 'terms' }
      actions.push({ id: 'rent-lease-terms', label: t('confirm_lease_terms'),
        to: paymentAddress(termsQuery), document: { kind: 'catalog_screen', endpoint: bookingScreenEndpoint(slug, bookingId, 'payment', { ...termsQuery, ...bookingOrigin }) } })
    }
    const months = periods ? [
      ...periods.map(period => ({ value: period.period_start, label: t('value_1_value_2_left', { value_1: formatCalendarDate(period.due_on, locale), value_2: formatMinorAmount(open(period), currency, locale) }),
        sets: { amount_minor: minorAmountToMajor(open(period), currency) }, body: { period_start: period.period_start } })),
      // One transfer covering several months pays the oldest months first: it names no month.
      { value: 'whole-stay', label: t('whole_stay_oldest_months_first_value_1_left', { value_1: formatMinorAmount(outstanding, currency, locale) }), sets: { amount_minor: minorAmountToMajor(outstanding, currency) }, body: {} },
    ] : null
    const labels = stayPaymentMethodLabels(locale)
    return form(overdue ? t('rent_payment') : t('record_a_payment'), [
      ...(months ? [{ key: 'period_start', label: t('for'), kind: 'select' as const, value: first?.period_start ?? 'whole-stay', choices: months }] : []),
      { key: 'amount_minor', label: t('amount'), kind: 'money', suffix: currency, value: first ? minorAmountToMajor(open(first), currency) : '', min: 1, minor_digits: currencyFractionDigits(currency) },
      { key: 'method', label: t('method'), kind: 'select', value: 'cash', choices: STAY_PAYMENT_METHODS.map(value => ({ value, label: labels[value] })) },
      { key: 'paid_on', label: t('date'), kind: 'date', value: localDateAt(new Date(), timezone), today: localDateAt(new Date(), timezone) },
      { key: 'reference', label: t('reference'), kind: 'text', value: '', trim: true, optional: true, omit_empty: true },
    ], { kind: 'submit_request', path: `${path}/payments?org=${org}`, method: 'POST', idempotency_key: 'idempotency_key', return_to: back },
    { rows: actions, save_label: t('record_payment'), lead: overdue ? t('value_1_value_2_left', { value_1: formatCalendarDate(overdue.due_on, locale, { month: 'long', day: 'numeric', year: 'numeric' }),
      value_2: formatMinorAmount(open(overdue), currency, locale) }) : t('record_money_you_received_outside_blawby_this_does_not_charge_your_guest') })
  }

  if (leaf === 'refund') {
    const paymentId = query.get('payment')
    if (!timed) throw notFound(t('payment_not_found_on_this_booking'))
    const paid = typeof paymentId !== 'string' ? null : timed.payments?.find(entry => entry.payment.id === paymentId)
    if (!paid) throw notFound(t('payment_not_found_on_this_booking'))
    return refundScreen(locale, slug, back, { ...paid.payment, refundable_minor: paid.payment.captured_amount - paid.payment.refunded_amount }, {
      name: timed.guest_name, image: timed.guest_image_url, listing: timed.name,
      trip: [formatCalendarDate(timed.booking_date, locale, { dateStyle: 'medium' }), timed.party_size === null ? null : resolveBookingPresentation(timed.product_kind!, timed.vertical, locale).formatCount(timed.party_size)].filter(Boolean).join(' • '),
    })
  }

  // The agreement the booking carries now: its file, who signed and what the viewer can do with it. Preparing one is its own screen.
  if (leaf === 'agreement') {
    const agreement = 'agreement' in record ? record.agreement : undefined
    const conversation = 'conversation_id' in record ? record.conversation_id : null
    if (!agreement || typeof conversation !== 'string') throw notFound(t('this_booking_has_no_agreement_you_can_manage'))
    const agreementPath = `/api/messages/${encodeURIComponent(conversation)}/agreement`
    // A booking's document is a private link to the media route, which saves it when asked; the listing's own agreement is a public file.
    const download = new URL(agreement.signed_url ?? agreement.url)
    if (download.pathname.startsWith('/api/media/')) download.searchParams.set('download', '1')
    const rows: CatalogRow[] = [{ id: 'file', group: 'file', label: agreement.file_name, icon: 'i-lucide-file-text', external_url: agreement.url,
      summary: agreement.source === 'listing' ? t('agreement_from_listing') : agreement.status === 'stored' ? t('agreement_signed_copy') : t('agreement_for_booking') }]
    for (const signer of agreement.signers) rows.push({ id: signer.key, group: 'signers', label: signer.key === agreement.viewer_signer_key ? t('you_08b041') : signer.name, avatar: true,
      summary: signer.signed_at ? t('agreement_signed_at', { at: formatTimestamp(signer.signed_at, locale, agreement.timezone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }) : t('agreement_not_signed'),
      ...(signer.signed_at ? { status: 'success' as const } : {}) })
    if (agreement.can_sign) rows.push({ id: 'sign', group: 'actions', label: t('sign'), icon: 'i-lucide-pen-line', to: bookingChild('agreement/sign') })
    if (agreement.can_manage && agreement.status !== 'signed') {
      rows.push({ id: 'replace', group: 'actions', label: agreement.source === 'listing' ? t('send_a_document_for_this_booking') : t('replace_document'), icon: 'i-lucide-send', to: bookingChild('agreement/prepare') },
        { id: 'store', group: 'actions', label: t('add_a_signed_copy'), icon: 'i-lucide-upload', to: bookingChild('agreement/prepare', { intent: 'store' }) })
      if (agreement.source === 'booking') {
        const label = agreement.status === 'stored' ? t('remove_signed_copy') : t('cancel_signing_request')
        rows.push({ id: 'cancel', group: 'actions', label, icon: 'i-lucide-circle-x',
          action: { kind: 'request', label, requests: [{ path: `${agreementPath}/cancel`, method: 'POST', body: {} }], confirm: { title: label, detail: t('this_cannot_be_undone'), confirm_label: label, cancel_label: t('cancel') } } })
      }
    }
    rows.push({ id: 'download', group: 'actions', label: agreement.signed_url ? t('download_signed_pdf') : t('download'), icon: 'i-lucide-download', external_url: download.href })
    return { title: agreement.label, lead: agreementStatusLine(agreement, locale), presentation: dashboardPresentation, fields: [], rows, back_to: back,
      groups: [{ id: 'file', label: '' }, { id: 'signers', label: t('signers') }, { id: 'actions', label: '' }] }
  }

  // What a later check-out added, asked once the dates are saved: the dates form's price, the total suggested with the added nights' worth.
  if (leaf === 'extension') {
    const stay = night?.total_minor !== undefined && night.available_actions.includes('edit') && !isChannelManagedStay(night) ? night : null
    // The question is asked once, of the stay as the dates save left it: answered, changed again, or never asked, the page it came from opens.
    const leave: CatalogScreenDocument = { title: '', presentation: dashboardPresentation, rows: [], fields: [], redirect_to: back }
    if (!stay || !added || stay.version !== added.version || stay.check_out_date !== added.to || added.from <= stay.check_in_date) return leave
    const currency = stay.currency
    if (!isCurrencyCode(currency)) throw new Error(t('unsupported_stay_currency_value_1', { value_1: currency }))
    const rate = stay.monthly_rate_minor ?? null
    const extension = stayExtension({ ...stay, check_out_date: added.from }, { ...stay, monthly_rate_minor: rate }, stayExtensionNightsFrom(added.rows, added.from, added.to))!
    const money = (minor: number) => formatMinorAmount(minor, currency, locale)
    const commit = { kind: 'submit_request' as const, path: `${path}?org=${org}`, method: 'PATCH' as const, base: { version: stay.version }, return_to: back }
    const desktop_cancel = true as const
    if (extension.amount_minor === 0) return leave
    // A night with no price on the home leaves the amount to the host: the total as it is, saved once they change it.
    if (extension.amount_minor === null) {
      return form(t('add_an_amount_for_this_extension'), stayPrice(t, currency, stay.total_minor!, rate), commit,
        { cancel_label: t('not_now'), desktop_cancel, save_label: t('save'), allow_unchanged: false, lead: t('extension_nights_unpriced', { count: extension.nights }) })
    }
    const amount = money(extension.amount_minor)
    // At a monthly rate the total already followed the dates, which the screen states; the host may still change the rate or price by a total.
    if (rate !== null) {
      return form(t('this_extension_adds_value_1', { value_1: amount }), stayPrice(t, currency, stay.total_minor!, rate), commit,
        { cancel_label: t('done'), desktop_cancel, save_label: t('save'), allow_unchanged: false,
          lead: t('extension_monthly_total_now', { rate: money(rate), total: money(stay.total_minor!), amount, count: extension.nights }) })
    }
    // A total is suggested with what the added nights cost.
    return form(t('add_value_1_for_this_extension', { value_1: amount }), stayPrice(t, currency, stay.total_minor! + extension.amount_minor, rate), commit,
      { cancel_label: t('not_now'), desktop_cancel, save_label: t('add_value_1', { value_1: amount }), allow_unchanged: true,
        lead: t('extension_total_before', { total: money(stay.total_minor!), count: extension.nights }) })
  }

  // A deposit: what the business asks for and what it holds, then one form for each thing it can record.
  const deposit = 'deposit' in record ? record.deposit ?? null : null
  if (leaf === 'deposit' || leaf === 'deposit-required' || leaf === 'deposit-return' || leaf.startsWith('deposit-entry-')) {
    const kind = timed?.product_kind ?? (night ? 'stay' : null)
    const timezone = night?.timezone ?? timed?.timezone
    if (!deposit || !kind) throw notFound(t('this_booking_has_no_price_so_it_has_no_deposit'))
    if (!timezone) throw new Error(t('a_booking_with_a_deposit_has_no_timezone_to_date_its_entries'))
    if (!isCurrencyCode(deposit.currency)) throw new Error(t('unsupported_deposit_currency_value_1', { value_1: deposit.currency }))
    const currency = deposit.currency
    const label = depositLabel(kind, locale)
    const money = (minor: number) => formatMinorAmount(minor, currency, locale)
    const link = (next: string): Pick<CatalogRow, 'to' | 'document'> => ({ to: bookingChild(next), document: { kind: 'catalog_screen', endpoint: bookingScreenEndpoint(slug, bookingId, next.replace('/', '-'), bookingOrigin) } })
    const methods = { ...stayPaymentMethodLabels(locale), blawby_payment: t('through_blawby') }
    const kinds: Record<DepositEntryKind, { entry: string; action: string; icon: string }> = {
      received: { entry: t('received'), action: t('record_money_received'), icon: 'i-lucide-arrow-down-left' },
      returned: { entry: t('returned'), action: t('record_money_returned'), icon: 'i-lucide-arrow-up-right' },
      withheld: { entry: t('kept'), action: t('keep_part_of_it'), icon: 'i-lucide-hand-coins' },
    }
    const index = bookingChild('deposit')
    const { refund, barrier } = depositReturnPath(depositPayments, deposit)
    const disputed = barrier === 'disputed'
    if (leaf === 'deposit') {
      const available = deposit.held_minor > deposit.returning_minor
      // Once nothing is left to decide, the guest can be sent what became of it.
      const settled = !available && night && (deposit.nonrefundable_minor > 0 || deposit.entries.some(entry => entry.kind !== 'received'))
      return { title: label, presentation: dashboardPresentation, fields: [], back_to: back,
        groups: [{ id: 'summary', label: '' }, { id: 'recorded', label: t('recorded') }, { id: 'record', label: t('record') }],
        empty_group: 'recorded', empty_title: t('nothing_recorded_yet'), empty_illustration: '/images/empty-states/payments.webp',
        rows: [
          ...(deposit.cancelled ? [] : [{ id: 'required', group: 'summary', label: t('amount_you_ask_for'), value: deposit.required_minor === null ? platformText(locale, 'cms_semantics.no_deposit') : money(deposit.required_minor), ...link('deposit/required') }]),
          ...(deposit.deposit_nonrefundable_minor || deposit.nonrefundable_minor ? [{ id: 'nonrefundable', group: 'summary', label: t('nonrefundable_part'), value: money(deposit.entries.length ? deposit.nonrefundable_minor : deposit.deposit_nonrefundable_minor!) }] : []),
          { id: 'held', group: 'summary', label: t(deposit.held_minor < 0 ? 'deposit_amount_owed' : 'held_now'), value: paymentMoney(Math.abs(deposit.held_minor), currency, locale) },
          ...(disputed ? [{ id: 'disputed', group: 'summary', label: t('deposit_return_wait_for_dispute') }] : []),
          ...(deposit.returning_minor ? [{ id: 'returning', group: 'summary', label: t('on_its_way_back'), value: money(deposit.returning_minor) }] : []),
          ...deposit.entries.map((entry): CatalogRow => ({ id: entry.id, group: 'recorded', label: `${kinds[entry.kind].entry} · ${money(entry.amount_minor)}`,
            summary: [formatCalendarDate(entry.paid_on, locale), entry.kind === 'withheld' ? null : methods[entry.method], entry.reference, entry.note].filter(Boolean).join(' · '),
            // What was paid or refunded through Blawby stays on the record.
            ...(entry.payment_id ? { to: `/dashboard/${org}/bookings/payment/${encodeURIComponent(entry.payment_id)}` } : { action: { kind: 'request', label: t('remove_value_1_of_value_2', { value_1: kinds[entry.kind].entry.toLowerCase(), value_2: money(entry.amount_minor) }),
              requests: [{ path: `${path}/deposit/entries/${encodeURIComponent(entry.id)}?org=${org}`, method: 'DELETE' }],
              confirm: { title: t('remove_value_1_of_value_2', { value_1: kinds[entry.kind].entry.toLowerCase(), value_2: money(entry.amount_minor) }), detail: t('this_cannot_be_undone'), confirm_label: t('remove_value_1_of_value_2', { value_1: kinds[entry.kind].entry.toLowerCase(), value_2: money(entry.amount_minor) }), cancel_label: t('cancel') } } }) })),
          ...(['received', ...(available ? ['withheld'] : [])] as DepositEntryKind[]).map((entry): CatalogRow => ({ id: entry, group: 'record', label: kinds[entry].action, icon: kinds[entry].icon, ...link(`deposit/${entry}`) })),
          ...(available && !disputed ? [{ id: 'return', group: 'record', label: t('return_deposit'), icon: 'i-lucide-arrow-up-right', ...link('deposit/return') }] : []),
          ...(settled ? [{ id: 'statement', group: 'record', label: t('send_deposit_statement'), icon: 'i-lucide-send', action: { kind: 'request' as const, label: t('send_deposit_statement'), success_label: t('deposit_statement_sent'),
            requests: [{ path: `${path}/deposit/statement?org=${org}`, method: 'POST' as const }] } }] : []),
        ] }
    }
    if (disputed && (leaf === 'deposit-return' || leaf === 'deposit-entry-returned')) {
      return { title: t('return_deposit'), lead: t('deposit_return_wait_for_dispute'), presentation: dashboardPresentation, rows: [], fields: [], back_to: index }
    }
    // Giving it back: what was received, each amount kept, and the one way what is left can go back, decided from how it was paid before anything is confirmed.
    if (leaf === 'deposit-return') {
      const amount = deposit.held_minor - deposit.returning_minor
      if (amount <= 0) throw notFound(t('nothing_is_held_of_this_deposit'))
      const received = deposit.entries.reduce((sum, entry) => sum + (entry.kind === 'received' ? entry.amount_minor : 0), 0)
      const returned = deposit.returned_minor + deposit.returning_minor
      const row = (id: string, rowLabel: string, value: string, more: Partial<CatalogRow> = {}): CatalogRow => ({ id, group: 'statement', label: rowLabel, value, value_align: 'end', ...more })
      const barriers: Record<DepositReturnBarrier, string> = { recorded: 'deposit_return_recorded', late: 'deposit_return_late', method: 'deposit_return_method', disputed: 'deposit_return_wait_for_dispute' }
      const today = localDateAt(new Date(), timezone)
      const note: CatalogField = { key: 'note', label: t('note'), kind: 'textarea', value: '', rows: 3, max_length: 1000, trim: true, optional: true, omit_empty: true, hint: t('optional') }
      const rows: CatalogRow[] = [row('received', label, money(received)),
        ...(deposit.nonrefundable_minor ? [row('nonrefundable', t('nonrefundable_part'), `-${money(deposit.nonrefundable_minor)}`)] : []),
        ...deposit.entries.flatMap(entry => entry.kind === 'withheld' ? [row(entry.id, t('kept'), `-${money(entry.amount_minor)}`, entry.note ? { summary: entry.note } : {})] : []),
        ...(returned ? [row('returned', t('returned'), `-${money(returned)}`)] : []),
        row('total', t('to_return'), money(amount), { ledger: 'total' }),
        { id: 'keep', group: 'statement', label: kinds.withheld.action, icon: kinds.withheld.icon, ...link('deposit/withheld') },
        { id: 'path', group: 'path', label: deposit.returning_minor ? t('deposit_return_on_its_way', { amount: money(deposit.returning_minor) }) : refund ? refund.until ? t('deposit_return_refund_until', { amount: money(refund.amount_minor), date: formatTimestamp(refund.until, locale, timezone, { dateStyle: 'medium' }) }) : t('deposit_return_refund', { amount: money(refund.amount_minor) }) : t(barriers[barrier!]) },
        ...(refund ? [{ id: 'other-way', group: 'path', label: t('record_money_returned_another_way'), ...link('deposit/returned') }] : [])]
      const extra = { rows, groups: [{ id: 'statement', label: '' }, { id: 'path', label: '' }], back_to: index }
      // One refund at a time: the next is offered once Stripe has finished the one on its way.
      if (refund && deposit.returning_minor) return { title: t('return_deposit'), presentation: dashboardPresentation, fields: [], ...extra }
      if (refund) return form(t('return_deposit'), [note], { kind: 'submit_request', path: `${path}/deposit/return?org=${org}`, method: 'POST', id_key: 'authorization_id', return_to: `/dashboard/${org}/earnings/refunds/approve?id={id}` }, { ...extra, save_label: t('next') })
      return form(t('return_deposit'), [
        { key: 'method', label: t('how'), kind: 'select', value: 'bank_transfer', choices: STAY_PAYMENT_METHODS.map(value => ({ value, label: methods[value] })) },
        { key: 'paid_on', label: t('date'), kind: 'date', value: today, today },
        { key: 'reference', label: t('reference'), kind: 'text', value: '', trim: true, optional: true, empty_as_null: true, hint: t('optional') }, note,
      ], { kind: 'submit_request', path: `${path}/deposit/entries?org=${org}`, method: 'POST', base: { kind: 'returned', amount_minor: amount }, idempotency_key: 'idempotency_key', return_to: index }, { ...extra, save_label: t('record') })
    }
    if (leaf === 'deposit-required') {
      return form(t('amount_you_ask_for'), [{ key: 'deposit_minor', label: t('amount'), kind: 'money', suffix: currency, value: deposit.required_minor === null ? '' : minorAmountToMajor(deposit.required_minor, currency), optional: true,
        minor_digits: currencyFractionDigits(currency), hint: kind === 'stay' ? t('deposit_match_lease') : platformText(locale, 'cms_semantics.no_deposit') },
        { key: 'deposit_nonrefundable_minor', label: t('nonrefundable_part'), kind: 'money', suffix: currency, value: deposit.deposit_nonrefundable_minor === null ? '' : minorAmountToMajor(deposit.deposit_nonrefundable_minor, currency), optional: true,
          minor_digits: currencyFractionDigits(currency), hint: kind === 'stay' ? t('deposit_nonrefundable_help') : t('optional') }],
      { kind: 'submit_request', path: `${path}/deposit?org=${org}`, method: 'PUT', return_to: index }, { title: label, back_to: index })
    }
    const entry = leaf.slice('deposit-entry-'.length)
    if (!DEPOSIT_ENTRY_KINDS.some(value => value === entry)) throw notFound('Deposit screen not found')
    const kindOfEntry = entry as DepositEntryKind
    // Received opens with what is still owed; returned with what is held.
    const suggested = kindOfEntry === 'received' ? Math.max((deposit.required_minor ?? 0) - deposit.held_minor - deposit.nonrefundable_minor - deposit.returned_minor - deposit.withheld_minor, 0) : kindOfEntry === 'returned' ? deposit.held_minor - deposit.returning_minor : 0
    const kept = kindOfEntry === 'withheld'
    const available = deposit.held_minor - deposit.returning_minor
    const fields: CatalogField[] = [{ key: 'amount_minor', label: t('amount'), kind: 'money', suffix: currency, value: suggested > 0 ? minorAmountToMajor(suggested, currency) : '', minor_digits: currencyFractionDigits(currency),
      ...(kindOfEntry === 'received' ? {} : { hint: available < 0 ? `${t('deposit_amount_owed')} · ${money(-available)}` : t('value_1_held', { value_1: money(available) }) }) }]
    if (!kept) fields.push({ key: 'method', label: t('how'), kind: 'select', value: 'bank_transfer', choices: STAY_PAYMENT_METHODS.map(value => ({ value, label: methods[value] })) })
    fields.push({ key: 'paid_on', label: t('date'), kind: 'date', value: localDateAt(new Date(), timezone), today: localDateAt(new Date(), timezone) })
    if (!kept) fields.push({ key: 'reference', label: t('reference'), kind: 'text', value: '', trim: true, optional: true, empty_as_null: true, hint: t('optional') })
    fields.push({ key: 'note', label: kept ? t('what_it_was_kept_for') : t('note'), kind: 'textarea', value: '', trim: true, empty_as_null: true, ...(kept ? {} : { optional: true, hint: t('optional') }) })
    return form(kinds[kindOfEntry].action, fields, { kind: 'submit_request', path: `${path}/deposit/entries?org=${org}`, method: 'POST', base: { kind: kindOfEntry }, idempotency_key: 'idempotency_key', return_to: index },
    { save_label: t('record'), back_to: index })
  }

  // An appointment's change request: the sessions it can move to, grouped by day, and the party; nothing moves until the guest accepts.
  // Cancelling states what follows and lets the business say why; the note travels with the notification the guest receives.
  if (leaf === 'cancel') {
    // Back after cancelling lands here again: the screen says so.
    if ((night?.status ?? timed?.status) === 'cancelled') {
      return { title: night ? platformText(locale, 'stay.phase_cancelled') : t('cancelled'), presentation: dashboardPresentation, rows: [], fields: [], back_to: back }
    }
    const version = night?.version ?? timed?.version
    const guestName = night?.guest_name ?? timed?.guest_name ?? ''
    const first = guestName.trim().split(/\s+/)[0] || guestName
    if (version === null || version === undefined || !(night?.available_actions ?? timed?.available_actions)?.includes('cancel')) throw notFound('This booking cannot be cancelled')
    let title: string
    let lead: string
    let cancelLabel: string
    let keepLabel: string
    if (night) {
      if (!isCurrencyCode(night.currency)) throw new Error(t('unsupported_stay_currency_value_1', { value_1: String(night.currency) }))
      const held = night.online_payments?.reduce((sum, online) => sum + online.captured_minor - (online.deposit_minor ?? 0) - online.refunded_minor + (online.deposit_refunded_minor ?? 0), 0) ?? null
      title = guestName ? t('cancel_value_1_s_stay', { value_1: guestName }) : t('cancel_this_stay')
      lead = held !== null && held > 0 ? t('cancel_stay_refund_details', { guest: guestName || platformText(locale, 'cms_metadata.today.the_guest'), amount: formatMinorAmount(held, night.currency, locale) })
        : night.request_status ? t('cancel_stay_request_details') : t('cancel_stay_details')
      cancelLabel = t('cancel_stay')
      keepLabel = t('keep_stay')
    } else {
      if (!timed?.product_kind) throw notFound('This booking cannot be cancelled')
      const noun = resolveBookingPresentation(timed.product_kind, timed.vertical, locale).noun
      const refundable = (timed.payments ?? []).reduce((sum, entry) => sum + entry.payment.captured_amount - entry.payment.refunded_amount, 0)
      const currency = timed.payments?.[0]?.payment.currency
      title = t('cancel_value_1', { value_1: noun })
      lead = [t('value_1_is_told_the_value_2_was_cancelled_value_3', { value_1: first, value_2: noun, value_3: '' }).trim(),
        refundable > 0 && currency ? t('their_value_1_payment_is_refunded_in_full_you_approve_that_next', { value_1: paymentMoney(refundable, currency, locale) }) : '',
        t('this_cannot_be_undone')].filter(Boolean).join(' ')
      cancelLabel = title
      keepLabel = t('keep_value_1', { value_1: noun })
    }
    return form(title, [{ key: 'reason', label: t('add_a_note_for_value_1', { value_1: first }), kind: 'textarea', value: '', max_length: 500, trim: true, optional: true, omit_empty: true,
      hint: t('optional') }],
    { kind: 'submit_request', path: `${path}/cancel?org=${org}`, method: 'POST', base: { version }, idempotency_key: 'idempotency_key', return_to: back },
    { save_label: cancelLabel, cancel_label: keepLabel, lead, desktop_cancel: true, save_destructive: true, fit_sheet: true })
  }


  throw notFound('Booking screen not found')
}

/** Recording a stay the business took itself: its home, dates, guest, total and, optionally, a payment already received. */
export function stayNewPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const plan = prepareStayHomeCores()
  // The country each place is in, so the guest's phone opens on the chosen home's country code.
  const countries = { query: `SELECT l.id, l.address ->> '$.regionCode' AS country FROM business_locations l WHERE l.organization_id = ${BATCH_VIEWER.organization} AND l.address IS NOT NULL`, params: [] }
  return { slug, statements: [...plan.queries, countries], read: async ({ env, organization, rows }) => {
    const locale = applicationLocale(event)
    const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
    const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
    if (!access.manage) throw new HTTPError({ statusCode: 403, message: t('only_owners_and_admins_can_add_stays') })
    const places = new Map((rows.at(-1)!.results as Array<{ id: string; country: string }>).map(place => [place.id, place.country]))
    return stayNewDocument(locale, t, slug, query, plan.read(rows.slice(0, -1)), !access.operationalOnly, places)
  } }
}

/** A stay refused on held nights names the stays holding them; an owner or admin may save it overbooked. */
const overlapOverride = (t: Text, label: string | false) => ({ code: 'STAY_OVERLAP', detail: t('these_nights_are_already_held_by_this_stay_would_be_overbooked'), items_key: 'conflicts', item_name: 'name', item_dates: ['check_in_date', 'check_out_date'] as [string, string],
  ...(label ? { label } : {}), base: { overbooking: true } })

/** A home's check-in time, as `15:00`, in the reader's clock. */
const clockLabel = (locale: string, time: string) => dateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(`1970-01-01T${time}:00Z`))

/** How a stay the host enters is priced: a total, or for a stay of 28 nights or more a monthly rate whose total is computed. */
function stayPricing(t: Text, value: 'total' | 'monthly'): CatalogField[] {
  return [{ key: 'pricing', label: t('priced_by'), kind: 'radio', value, display_only: true, choice_layout: 'tiles',
    choices: [{ value: 'total', label: t('stay_total') }, { value: 'monthly', label: t('monthly_rate') }] }]
}

/** A saved stay's price as its host changes it: how it is priced, then its total or its monthly rate. */
function stayPrice(t: Text, currency: CurrencyCode, total: number, rate: number | null): CatalogField[] {
  const minor = { kind: 'money' as const, suffix: currency, minor_digits: currencyFractionDigits(currency) }
  return [...stayPricing(t, rate === null ? 'total' : 'monthly'),
    { key: 'total_minor', label: t('stay_total'), ...minor, value: minorAmountToMajor(total, currency), visible_when: [{ field: 'pricing', values: ['total'] }] },
    { key: 'monthly_rate_minor', label: t('monthly_rate'), ...minor, value: rate === null ? '' : minorAmountToMajor(rate, currency), hint: t('monthly_rate_due_on_the_1st'), visible_when: [{ field: 'pricing', values: ['monthly'] }] }]
}

function stayNewDocument(locale: string, t: Text, slug: string, query: Record<string, unknown>, homes: StayHomeCore[], mayOverbook: boolean, countries: ReadonlyMap<string, string>): CatalogScreenDocument {
  const supplied = typeof query.product_id === 'string' ? query.product_id : ''
  // A stay added from the Calendar opens under it once saved; its Back follows its route, to the Calendar or to Today.
  const root = query.from === 'calendar' ? `/dashboard/${encodeURIComponent(slug)}/calendar/reservation` : `/dashboard/${encodeURIComponent(slug)}/bookings`
  if (supplied && !homes.some(home => home.product_id === supplied)) throw notFound(t('that_home_is_not_available_in_this_organization'))
  if (!homes.length) throw notFound(t('add_a_home_in_catalog_before_recording_a_stay'))
  const chosen = homes.find(home => home.product_id === supplied) ?? homes[0]!
  // Only a real day comes through from the link: 2026-13-01 leaves the field empty.
  const date = (key: string) => isValidCalendarDate(query[key]) ? query[key] : ''
  const labels = stayPaymentMethodLabels(locale)
  const paid = { field: 'record_payment', values: ['true'] }
  // A stay's days are its home's: today follows the home chosen, each in its own zone.
  const now = new Date()
  const homeDay = { today: localDateAt(now, chosen.timezone), ...(supplied ? {} : { per_choice: { field: 'product_id', values: Object.fromEntries(homes.map(home => [home.product_id, { today: localDateAt(now, home.timezone) }])) } }) }
  // A home's price is in its own currency, so each currency in use gets its own total and payment amount, shown for its homes.
  const currencies = [...new Set(homes.map(home => home.currency))]
  const priced = (key: string, label: string, extra: Partial<CatalogField> = {}) => currencies.map((currency): CatalogField => ({
    key, label, kind: 'money', suffix: currency, value: '', minor_digits: currencyFractionDigits(currency), ...extra,
    visible_when: [{ field: 'product_id', values: homes.filter(home => home.currency === currency).map(home => home.product_id) }, ...(extra.visible_when ?? [])],
  }))
  // A party counts against the chosen home's beds, so each capacity in use gets its own counts, shown for its homes.
  const capacities = [...new Set(homes.map(home => home.max_guests))]
  const counted = (key: string, label: string, value: string, min: number, sleeps = false) => capacities.map((max): CatalogField => ({
    key, label, kind: 'number', value, min, max, ...(sleeps ? { hint: t('sleeps_up_to_value_1_guests_excluding_infants', { value_1: max }) } : {}),
    visible_when: [{ field: 'product_id', values: homes.filter(home => home.max_guests === max).map(home => home.product_id) }],
  }))
  return {
    title: t('new_stay'), presentation: dashboardPresentation, rows: [], save_label: t('create_stay'), cancel_label: t('cancel'), require_valid_save: true,
    // Dates, then the home and the guest, then what the stay costs; a payment already received comes last.
    fields: [
      { key: 'check_in_date', label: t('check_in'), kind: 'date', value: date('check_in_date'), section_heading: t('dates'), ...homeDay },
      { key: 'check_out_date', label: t('checkout'), kind: 'date', value: date('check_out_date'), not_before: { field: 'check_in_date', days: 1 }, ...homeDay },
      { key: 'arrival_time', label: t('arrival_time'), kind: 'time', value: '', optional: true, empty_as_null: true, placeholder: t('at_check_in') },
      supplied ? { key: 'product_id', label: t('home'), kind: 'text', value: supplied, display_only: true, disabled: true, display_value: chosen.internal_name }
        : { key: 'product_id', label: t('home'), kind: 'select', value: chosen.product_id, choices: homes.map(home => ({ value: home.product_id, label: home.internal_name })) },
      { key: 'guest_name', label: t('name'), kind: 'text', value: '', trim: true, max_length: 200, section_heading: t('guest') },
      { key: 'guest_email', label: t('email'), kind: 'text', value: '', trim: true, optional: true, empty_as_null: true, max_length: 254, hint: t('optional') },
      { key: 'guest_phone', label: t('phone'), kind: 'phone', phone: phoneFieldWords(locale, countries.get(chosen.location_id)), value: '', trim: true, optional: true, empty_as_null: true, max_length: 40 },
      ...counted('adults', t('adults'), '1', 1),
      ...counted('children', t('children'), '0', 0, true),
      { key: 'infants', label: t('infants'), kind: 'number', value: '0', min: 0, max: 99 },
      ...stayPricing(t, 'total').map((field, index) => index ? field : { ...field, section_heading: t('price') }),
      ...priced('total_minor', t('stay_total'), { visible_when: [{ field: 'pricing', values: ['total'] }] }),
      ...priced('monthly_rate_minor', t('monthly_rate'), { visible_when: [{ field: 'pricing', values: ['monthly'] }], hint: t('monthly_rate_due_on_the_1st') }),
      { key: 'record_payment', label: t('record_a_payment_already_received'), kind: 'toggle', value: 'false', display_only: true, inline_toggle: true, section_heading: t('payment') },
      ...priced('payment.amount_minor', t('amount_received'), { visible_when: [paid], hint: t('record_money_you_received_outside_blawby_this_does_not_charge_your_guest') }),
      { key: 'payment.method', label: t('method'), kind: 'select', value: 'cash', choices: STAY_PAYMENT_METHODS.map(value => ({ value, label: labels[value] })), visible_when: [paid] },
      { key: 'payment.paid_on', label: t('date_received'), kind: 'date', value: localDateAt(new Date(), chosen.timezone), ...homeDay, visible_when: [paid] },
      { key: 'payment.reference', label: t('reference'), kind: 'text', value: '', trim: true, optional: true, omit_empty: true, max_length: 200, visible_when: [paid] },
      { key: 'private_notes', label: t('private_note'), kind: 'textarea', value: '', max_length: 2000, optional: true, trim: true, empty_as_null: true, hint: t('only_your_team_sees_this') },
    ],
    // A home the link supplied is shown, not edited, so the write carries it.
    commit: { kind: 'submit_request', path: `/api/dashboard/bookings?org=${encodeURIComponent(slug)}`, method: 'POST', ...(supplied ? { base: { product_id: supplied } } : {}), idempotency_key: 'idempotency_key', id_key: 'booking.booking_id',
      return_to: `${root}/{id}`, override: overlapOverride(t, mayOverbook && t('add_anyway')) },
  }
}

/** The refund is for the booking guest. Stripe sends the money back to the payer shown at approval. */
export function refundScreen(locale: string, slug: string, back: string, payment: { id: string; currency: string; /** What can still be refunded; a deposit in the payment is returned on its own. */ refundable_minor: number }, guest?: { name: string | null; image: string | null; listing?: string | null; trip?: string }): CatalogScreenDocument {
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  if (!isCurrencyCode(payment.currency)) throw notFound(t('payment_not_found_on_this_booking'))
  const org = encodeURIComponent(slug)
  const firstName = stayGuestFirstName(guest?.name ?? null)
  const currency = payment.currency
  const max = payment.refundable_minor
  const amountLabel = t('amount_value_1', { value_1: currency })
  return { title: t('send_a_refund'), presentation: dashboardPresentation, rows: [],
    ...(guest && firstName ? { intro: { rows_label: t('send_to'), rows: [{ id: 'guest', label: firstName, avatar: true as const, image: guest.image,
      summary: [guest.trip, guest.listing].filter(Boolean).join('\n') }] } } : {}),
    save_label: t('next'), cancel_label: t('back'), back_to: back,
    fields: [
      { key: 'amount', section_heading: firstName ? t('send_money_to_guest_amount', { guest: firstName }) : amountLabel, hide_label: true, label: amountLabel, kind: 'money',
        placeholder: amountLabel, prefix: currencySymbol(currency), value: '', minor_digits: currencyFractionDigits(currency), max,
        invalid_label: t('send_money_maximum', { amount: paymentMoney(max, currency, locale) }) },
      { key: 'note', label: firstName ? t('send_money_to_guest_note', { guest: firstName }) : t('note'), kind: 'textarea', value: '', rows: 5, max_length: 1000,
        character_count: { label: t('value_1_characters_available', { value_1: '{remaining}' }), locale }, trim: true, optional: true,
        ...(!firstName ? { hint: t('tell_them_why_you_re_sending_this_refund') } : {}) },
    ],
    commit: { kind: 'submit_request', path: `/api/dashboard/payments/refund?org=${org}`, method: 'POST', base: { action: 'prepare', payment_id: payment.id }, id_key: 'authorization_id',
      return_to: `/dashboard/${org}/earnings/refunds/approve?id={id}` } }
}

/** Adding a timed booking the business took itself: its offering, one open time in the next two weeks, the party and the guest. */
export function bookingNewPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const productId = typeof query.product_id === 'string' && query.product_id ? query.product_id : null
  const operate = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ operations: ['update'] }))
  // The open times are the next two weeks', read by the slot reader in the same batch.
  const now = new Date()
  const window = { fromInstant: now.toISOString(), toInstant: new Date(now.getTime() + 14 * 86_400_000).toISOString(), scope: 'bookable' as const, now: now.toISOString() }
  const slots = productId ? slotReadQueries({ organization: { query: BATCH_VIEWER.organization, params: [] }, products: { query: 'SELECT ?', params: [productId] }, ...window }) : []
  return { slug, statements: [
    { query: `SELECT p.id, p.name, p.kind FROM products p JOIN product_booking_configs cfg ON cfg.organization_id = p.organization_id AND cfg.product_id = p.id
      WHERE p.organization_id = ${BATCH_VIEWER.organization} AND p.active = 1 AND cfg.unit = 'slot'
        AND EXISTS (SELECT 1 FROM product_publications pub WHERE pub.organization_id = p.organization_id AND pub.product_id = p.id AND pub.published = 1)
        AND (${operate} OR ${bookingListingScopeSql('p.organization_id', 'p.id', BATCH_VIEWER.member, BATCH_VIEWER.role!, 'update')})
      ORDER BY p.name, p.id`, params: [] },
    { query: `SELECT l.id, l.title, l.address ->> '$.regionCode' AS country FROM product_locations pl JOIN business_locations l ON l.organization_id = pl.organization_id AND l.id = pl.location_id
      WHERE pl.organization_id = ${BATCH_VIEWER.organization} AND pl.product_id = ? AND pl.active = 1`, params: [productId] },
    ...slots,
  ], read: async ({ organization, rows: [offerings, places, ...slotRows] }) => {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const list = offerings!.results as Array<{ id: string; name: string; kind: ProductKind }>
  const org = encodeURIComponent(slug)
  const here = `/dashboard/${org}/bookings/new`
  const reference = (id: string) => ({ kind: 'catalog_screen' as const, endpoint: '/api/dashboard/catalog?' + new URLSearchParams({ org: slug, document: 'true', view: 'booking_new', product_id: id }) })
  if (!productId) {
    return { title: t('offering'), presentation: dashboardPresentation, fields: [], back_to: `/dashboard/${org}/calendar`,
      rows: list.map(offering => ({ id: offering.id, label: offering.name, summary: resolveBookingPresentation(offering.kind, organization.vertical, locale).label,
        to: `${here}?${new URLSearchParams({ product_id: offering.id })}`, document: reference(offering.id) })),
      ...(list.length ? {} : { empty_title: t('no_offerings_take_bookings_yet'), empty_illustration: '/images/empty-states/tasks.webp' }) }
  }
  const offering = list.find(entry => entry.id === productId)
  if (!offering) throw notFound(t('that_offering_cannot_take_bookings_here'))
  const words = resolveBookingPresentation(offering.kind, organization.vertical, locale)
  const titles = new Map((places!.results as Array<{ id: string; title: string }>).map(place => [place.id, place.title]))
  // The guest's phone opens on the country code of where the offering takes place, when its places share one country.
  const placeCountries = new Set((places!.results as Array<{ country: string | null }>).map(place => place.country))
  const country = placeCountries.size === 1 ? [...placeCountries][0] : null
  const calendar = slotCalendars(window, slotRows).get(productId)
  if (!calendar) throw notFound('This product does not take bookings')
  const sessions = bookableSessions(calendar.schedule, calendar.places().sessions, window.now)
  const choices = sessions.filter(session => !session.is_full).map(session => {
    const day = formatTimestamp(session.starts_at, locale, session.timezone, { weekday: 'long', month: 'long', day: 'numeric' })
    const place = session.location_id ? titles.get(session.location_id) : undefined
    return { value: session.id, label: formatTimestamp(session.starts_at, locale, session.timezone, { hour: 'numeric', minute: '2-digit' }), group: titles.size > 1 && place ? `${place} · ${day}` : day }
  })
  return {
    title: t('add_value_1', { value_1: words.noun }), presentation: dashboardPresentation, rows: [], save_label: t('add_value_1', { value_1: words.noun }), cancel_label: t('cancel'),
    back_to: here, intro: { title: t('offering'), rows: [{ id: 'offering', label: offering.name }] },
    fields: [
      { key: 'product_session_id', label: t('time'), kind: 'radio', value: '', choices, empty_label: t('no_open_times_on_this_day') },
      { key: 'party_size', label: words.partyLabel, kind: 'number', value: '1', min: 1, max: 99 },
      { key: 'guest_name', label: t('name'), kind: 'text', value: '', trim: true, max_length: 100 },
      { key: 'guest_email', label: t('email'), kind: 'text', value: '', trim: true, max_length: 254 },
      { key: 'guest_phone', label: t('phone'), kind: 'phone', phone: phoneFieldWords(locale, country), value: '', trim: true, max_length: 30, ...(offering.kind === 'table' ? {} : { optional: true, omit_empty: true }) },
      { key: 'notes', label: t('note'), kind: 'textarea', value: '', trim: true, max_length: 1000, optional: true, omit_empty: true },
      { key: 'guest_acknowledgement', label: t('send_the_value_1_a_confirmation_email', { value_1: words.counterpartyNoun }), kind: 'toggle', value: 'true' },
    ],
    commit: { kind: 'submit_request', path: `/api/dashboard/bookings?org=${org}`, method: 'POST', base: { product_id: productId }, idempotency_key: 'idempotency_key', id_key: 'booking.booking_id',
      return_to: `/dashboard/${org}/bookings/{id}` },
  }
  } }
}

import { moneyRequest, moneyRequested, paidAtCheckout, unpaidQuery, type UnpaidRow } from '~/server/domain/unpaid'
import { checkoutSellerFromRows, checkoutSellerQuery } from '~/server/utils/billing-access'
import { paymentsNextStep, readStripeCheckoutSetup } from '~/server/utils/stripe-connect'
import { BATCH_VIEWER, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { keepsBookedMember } from '~/server/utils/provider-allocation'
import { offersPayments } from '~/shared/offers'
import { cancellationReasonText } from '~/server/domain/bookings'
import { cloudflareEnv } from '~/server/utils/api-response'
import { STAY_PRESENTATION } from '~/utils/product-presentation'
import { tenantOrganizationOrigin } from '~/utils/tenant-organization-origin'
import { calendarDayOffset } from '~/shared/calendar-date'
import { randomUUID } from 'node:crypto'
import { getQuery } from 'nitro/h3'
import { HTTPError, type H3Event } from 'nitro'
import { applicationLocale } from '~/server/utils/localization'
import type { BatchQuery } from '~/server/db'
import type { MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { dashboardBookingDetailsFrom, prepareDashboardBookingRead, type BookingHome, type StaffStayDetail, type TurnoverBookingHome } from '~/server/utils/dashboard-bookings'
import { platformText } from '~/shared/platform-locales'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { workspaceTodayBack, childAddress } from '~/shared/dashboard-route'
import { bookingEditorPath } from '~/shared/messages-contract'
import { agreementLabel, agreementStatusLine, isLeaseStay } from '~/shared/agreements'
import { depositLabel, depositStatusLine } from '~/shared/deposits'
import { isChannelManagedStay, stayPaymentMethodLabels, type StayPaymentMethod } from '~/shared/bookings'
import { STAY_CHANNEL_LABELS, stayChannelBadge } from '~/shared/stay-channels'
import { stayCheckInMethods } from '~/shared/stay-listing'
import type { pendingStayChangesFromRows } from '~/server/domain/guest-threads/stay-change-requests'
import type { DashboardBookingDetails } from '~/server/utils/dashboard-booking-details'
import { canManageStay, stayAccessFor, type StayDetail, type StayReservationHome, type StayTurnover } from '~/server/domain/stays'
import { bookedPolicyTerms } from '~/shared/stay-cancellation'
import { formatFormAnswer } from '~/shared/form-questions'
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { bookingPaidRows, paymentRows, paymentStateLabel, refundedBookingLabel } from '~/shared/payment-display'
import { bookingGuestReviewFrom, guestReviewTitle } from '~/server/utils/guest-review-screen'
import { requestNow } from '~/server/utils/request-scope'
import { isBookingDay } from '~/server/domain/requests'
import { formatPostalAddress } from '~/utils/postal-address'
import { resolveBookingPresentation } from '~/server/utils/booking-presentation'
import { dateTimeFormat, formatCalendarDate, formatCalendarRange, formatTime, formatTimestamp, formatTimestampWithZone, localDateAt, localDateTimeToInstant } from '~/utils/timezone'
import { guestGroup } from '~/shared/dashboard-today'
import { getVerticalCopy, normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import type { CatalogItinerary, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { bookingScreenEndpoint, purchaseScreenEndpoint } from '~/shared/catalog-routes'

type NightBooking<T> = Omit<T, 'id'> & { booking_id: string; unit: 'nights' }
type StayChange = ReturnType<typeof pendingStayChangesFromRows>[number]
type DashboardBooking =
  | { booking: NightBooking<StaffStayDetail> & { available_actions: string[]; pending_changes: StayChange[] }; manage: true; can_message_guest: boolean; can_open_guest_conversation: boolean; home: BookingHome }
  | { booking: NightBooking<StayTurnover> & Pick<StayDetail, 'readiness'>; manage: false; home: TurnoverBookingHome }
  | { booking: DashboardBookingDetails & { unit: 'slot' }; manage: boolean }

type Text = (key: string, values?: Record<string, string | number>) => string

/** Where a booking's money stands, under its total. */
export const PAYMENT_STATUS_KEYS = { unpaid: 'unpaid', partial: 'partly_paid', paid: 'paid', overpaid: 'paid' } as const

/** What was paid and what is left follow the total only once a payment makes them say more than its status does. */
export const paidInPart = (money: { total_minor: number; paid_minor: number; refunded_minor?: number }) =>
  (money.paid_minor !== 0 || Boolean(money.refunded_minor)) && money.paid_minor !== money.total_minor

/** Give a comparison's visible columns a single spoken label. */
export function bookingColumns(row: Omit<CatalogRow, 'label'> & { columns: NonNullable<CatalogRow['columns']> }): CatalogRow {
  return { ...row, label: row.columns.map(column => `${column.label}: ${column.value.replaceAll('\n', ', ')}`).join(' · ') }
}

/** An itinerary's money: the amount paid, and where some was refunded, the refund and the net after it. */
function itineraryMoney(money: Array<{ currency: string; paid: number; refunded: number }>): Pick<CatalogItinerary, 'paid' | 'refunded' | 'net'> {
  const refunded = money.filter(entry => entry.refunded > 0)
  return { paid: money.map(({ currency, paid }) => ({ currency, amount: paid })),
    ...refunded.length && { refunded: refunded.map(entry => ({ currency: entry.currency, amount: entry.refunded })), net: refunded.map(entry => ({ currency: entry.currency, amount: entry.paid - entry.refunded })) } }
}

/** What a confirmed stay prints on its travel itinerary. */
export function stayItinerary(stay: { check_in_date: string; check_out_date: string; adults: number; children: number; infants: number; paid_minor: number; refunded_minor: number; currency: string }, home: Pick<StayReservationHome, 'name' | 'organization_name' | 'location' | 'photo_urls' | 'host' | 'check_in_time' | 'check_out_time' | 'arrival_guide' | 'house_rules'>, code: string): CatalogItinerary {
  return { title: home.name, organization_name: home.organization_name, address: home.location?.address ? formatPostalAddress(home.location.address) : null, photo_url: home.photo_urls[0] ?? null,
    host_name: home.host?.name ?? null, party_size: stay.adults + stay.children, confirmation_code: code, ...itineraryMoney([{ currency: stay.currency, paid: stay.paid_minor + stay.refunded_minor, refunded: stay.refunded_minor }]),
    schedule: { unit: 'nights', check_in_date: stay.check_in_date, check_out_date: stay.check_out_date, check_in_time: home.check_in_time, check_out_time: home.check_out_time },
    house_manual: home.arrival_guide?.house_manual ?? null, house_rules: home.house_rules }
}

/** What a confirmed booking of something a person travels to prints on its itinerary. */
export function timedItinerary(record: DashboardBookingDetails, code: string): CatalogItinerary | null {
  if (record.type !== 'booking' || record.status !== 'confirmed' || !record.starts_at || !record.ends_at || record.party_size === null) return null
  const money = new Map<string, { currency: string; paid: number; refunded: number }>()
  for (const { payment } of record.payments ?? []) {
    if (payment.captured_amount <= 0) continue
    const sum = money.get(payment.currency) ?? { currency: payment.currency, paid: 0, refunded: 0 }
    money.set(payment.currency, { currency: sum.currency, paid: sum.paid + payment.captured_amount, refunded: sum.refunded + payment.refunded_amount })
  }
  return { title: record.product_kind === 'table' ? record.location_title : record.name, organization_name: record.organization_name, address: record.location_address, photo_url: record.resource_photo_urls[0] ?? null,
    host_name: record.host?.name ?? null, party_size: record.party_size, confirmation_code: code, ...itineraryMoney([...money.values()]),
    schedule: { unit: 'slot', starts_at: record.starts_at, ends_at: record.ends_at, timezone: record.timezone } }
}

/**
 * One reservation as the business reads it: a timed booking, a stay it manages or a turnover read of one. The same read the app decodes,
 * composed into a catalog document; every action is a row that sends the request its own endpoint takes.
 */
/** The page that rendered a screen, when it is one of this business's dashboard pages (the conversation's reservation panel, say); else the booking's own page. */
export function bookingScreenBase(event: H3Event, slug: string, bookingId: string, requested: unknown = getQuery(event).back) {
  const today = `/dashboard/${encodeURIComponent(slug)}`
  return requested === today || typeof requested === 'string' && requested.startsWith(today + '/') && !requested.includes('..') ? requested : bookingEditorPath(slug, bookingId)
}

export function bookingLeafLinks(event: H3Event, slug: string, bookingId: string, requested: unknown = getQuery(event).back) {
  const today = workspaceTodayBack(slug, typeof requested === 'string' ? requested : null)
  const back = today ?? bookingScreenBase(event, slug, bookingId, requested)
  const address = today ? bookingEditorPath(slug, bookingId) : back
  const bookingOrigin: Record<string, string> = today ? { back: today } : {}
  return { back, bookingOrigin, bookingChild: (leaf: string, options: Record<string, string> = {}) => childAddress(address, leaf, { ...options, ...bookingOrigin }) }
}

/** A reservation screen's address as `?from=` names the screen a sheet stands over: its path under the business's dashboard, `today` for Today. */
const openerOf = (slug: string, base: string) => base === `/dashboard/${encodeURIComponent(slug)}` ? 'today' : base.slice(`/dashboard/${encodeURIComponent(slug)}/`.length)

/** What a screen of a reservation draws from: the staff read of the booking, its Airbnb guest review for whoever writes it, the query of the document path it is drawn at and its own rows. */
export interface BookingDraw { read: Awaited<ReturnType<typeof dashboardBookingDetailsFrom>>; guidesLease: boolean; guestReview?: D1Result; query: URLSearchParams; rows: D1Result[]; member: Omit<MemberResources, 'rows'> }

/** What requesting money for a booking is decided from, read in the page's batch: what it owes, and whether the business takes payments. */
export const moneyRequestQueries = (bookingId: string): BatchQuery[] => [
  unpaidQuery({ sql: BATCH_VIEWER.organization }, { sql: '?', params: [bookingId] }),
  checkoutSellerQuery({ query: BATCH_VIEWER.organization, params: [] }),
]

/**
 * Whether this booking's guest can be asked for money, and the row the reservation ends in: Request money, Change the amount of one waiting, or the
 * one thing it waits for. No row when nothing the host does makes it possible.
 */
export async function moneyRequestFrom(event: H3Event, slug: string, bookingId: string, base: string, { env, db, organization }: BookingDraw['member'], [owes, seller]: D1Result[]) {
  const locale = applicationLocale(event)
  const row = owes!.results[0] as UnpaidRow | undefined
  const setup = await readStripeCheckoutSetup(db, organization.id, env, checkoutSellerFromRows(seller!.results))
  const { ask, refusal } = moneyRequest(row, setup.missing.length === 0, env, requestNow(event))
  const asked = row ? moneyRequested(row, requestNow(event)) : null
  const offer = refusal === 'payments' && offersPayments(normalizeVertical(organization.vertical) as OrganizationVertical)
  const today = workspaceTodayBack(slug, base)
  const booking = today ? bookingEditorPath(slug, bookingId) : base
  const opens = (leaf: string, query: Record<string, string> = {}) => {
    const scope = today ? { ...query, back: today } : query
    return { to: childAddress(booking, leaf, scope), document: { kind: 'catalog_screen' as const, endpoint: bookingScreenEndpoint(slug, bookingId, leaf, scope) } }
  }
  const action: CatalogRow | null = ask ? { id: 'request-money', label: platformText(locale, asked ? 'cms.change_the_amount' : 'cms.request_money'), icon: 'i-lucide-hand-coins', ...opens('payment', { rent_action: 'request' }) }
    : refusal === 'guest_email' ? { id: 'add-guest-email', label: platformText(locale, 'cms.add_guest_email'), icon: 'i-lucide-mail', ...opens('guest') }
      : offer ? { id: 'set-up-payments', icon: 'i-lucide-credit-card', ...paymentsNextStep(setup, locale, slug, today ? 'today' : openerOf(slug, base)) } : null
  return { row, ask, asked, refusal, action }
}

/**
 * A screen of one reservation as a pane of the business's page; `statements`
 * are the screen's own reads beside it. The detail and a leaf open together share the booking's statements, so the page's batch reads them once
 * and both draw from one staff read of those rows.
 */
export function bookingPane<T>(event: H3Event, slug: string, bookingId: string, draw: (screen: BookingDraw) => T | Promise<T>, statements: BatchQuery[] = [], surface: 'document' | 'change' = 'document'): MemberPane<T> {
  const plan = prepareDashboardBookingRead(bookingId, requestNow(event).toISOString(), surface)
  return { slug, statements: [...plan.queries, ...statements], read: async ({ rows, ...member }, at) => {
    const own = rows.slice(0, plan.queries.length)
    let read = staffReads.get(own[0]!)
    if (!read) {
      const results = plan.read(own)
      const viewer = results.access.results[0] as { can_open_conversation: number; manages: number; assigned: number; operates: number } | undefined
      if (!viewer) throw new HTTPError({ statusCode: 404, message: 'Booking not found' })
      // Whoever may change the booking and open its conversation reviews its guest, as guestReviewQuery decides for the review's own screen.
      const guestReview = viewer.can_open_conversation && (viewer.manages || viewer.assigned || viewer.operates) ? results.guestReview : undefined
      read = dashboardBookingDetailsFrom(event, member, bookingId, plan, results).then(details => ({ details, guestReview }))
      staffReads.set(own[0]!, read)
    }
    const { details, guestReview } = await read
    // Drawn at a page's document path, the screen reads that path's query, as the catalog read of that path does.
    const query = at === undefined ? new URLSearchParams(Object.entries(getQuery(event)).flatMap(([key, value]) => typeof value === 'string' ? [[key, value]] : []))
      : new URL(at, 'https://dashboard.local').searchParams
    const booking = details.booking
    const guidesLease = details.manage && booking.unit === 'nights' && 'check_in_date' in booking && booking.status === 'confirmed' && booking.channel === 'direct'
      && !isChannelManagedStay(booking) && isLeaseStay(booking) && 'agreement_signers' in booking && booking.agreement_signers !== undefined
      && canManageStay(await stayAccessFor(memberAccessPrincipal(member.organization, { env: member.env, event })))
    return draw({ read: details, guidesLease, guestReview, query, rows: rows.slice(plan.queries.length), member })
  } }
}
const staffReads = new WeakMap<D1Result, Promise<{ details: BookingDraw['read']; guestReview?: D1Result }>>()

/** A reservation's detail as a pane; it goes back to the page its document path names. */
export const bookingDetailPane = (event: H3Event, slug: string, bookingId: string, timedOnly = false, view: 'record' | 'manage' = 'record'): MemberPane<CatalogScreenDocument> =>
  bookingPane(event, slug, bookingId, async ({ read, guidesLease, guestReview, query, rows, member }) => {
    const back = query.get('back') ?? undefined
    const request = view === 'manage' ? await moneyRequestFrom(event, slug, bookingId, bookingScreenBase(event, slug, bookingId, back), member, rows) : undefined
    const reassigns = await roleAllows({ organizationId: member.organization.id, role: member.organization.role, permissions: { operations: ['update'] } })
    return bookingDetailDocument(event, slug, bookingId, read as DashboardBooking, back, view, view === 'record' ? bookingGuestReviewFrom(event, guestReview) : undefined, request?.action, reassigns, guidesLease)
  }, view === 'manage' ? moneyRequestQueries(bookingId) : [], timedOnly ? 'change' : 'document')

/** The reservation as the business reads it, or (`manage`) the one destination its changes and cancellation open from, as Airbnb's Manage reservation. */
function bookingDetailDocument(event: H3Event, slug: string, bookingId: string, read: DashboardBooking, back: unknown = getQuery(event).back, view: 'record' | 'manage' = 'record', guestReview?: ReturnType<typeof bookingGuestReviewFrom>, requestMoney?: CatalogRow | null, reassigns = false, guidesLease = false): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const org = encodeURIComponent(slug)
  const path = `/api/dashboard/bookings/${encodeURIComponent(bookingId)}`
  const base = bookingScreenBase(event, slug, bookingId, back)
  const link = (leaf: string, query: Record<string, string> = {}): Pick<CatalogRow, 'to' | 'document'> =>
    ({ to: childAddress(base, leaf.replace(/^(deposit|agreement)-/, '$1/'), query), document: { kind: 'catalog_screen', endpoint: bookingScreenEndpoint(slug, bookingId, leaf, query) } })
  const record = read.booking
  const managedRead = 'home' in read && read.manage ? read : null
  const managed = managedRead?.booking ?? null
  const withPayments = managed?.total_minor !== undefined ? managed as typeof managed & NightBooking<StayDetail> : null
  const stay = managed ?? ('home' in read ? read.booking : null)
  const timed = record.unit === 'slot' ? record : null
  const place = managedRead?.home ?? null
  if (!stay && !timed) throw new Error('The reservation has no screen')
  const bookingWords = timed ? resolveBookingPresentation(timed.product_kind!, timed.vertical, locale) : undefined
  const noun = bookingWords?.noun ?? ''
  const version = managed?.version ?? timed?.version ?? null
  const actions = managed?.available_actions ?? timed?.available_actions ?? []
  const requests = (...items: { path: string; body?: Record<string, unknown> }[]) => items.map(item => ({ ...item, method: 'POST' as const }))

  // What the team changes about it: one Manage destination on the record, as Airbnb's, holding each change and the cancellation.
  const manage: CatalogRow[] = []
  if (withPayments && isCurrencyCode(withPayments.currency) && !isChannelManagedStay(withPayments) && !withPayments.request_status) manage.push({ id: 'record_payment', label: t(withPayments.installments && !paidAtCheckout(withPayments.online_payments) ? 'rent_payment' : 'record_a_payment'), icon: 'i-lucide-receipt-text', ...link('payment') })
  if (withPayments && requestMoney) manage.unshift(requestMoney)
  if (managed && !isChannelManagedStay(managed)) {
    if (actions.includes('edit')) manage.push({ id: 'dates', label: t(withPayments ? 'change_dates_guests_and_price' : 'what_do_you_want_to_change'), icon: 'i-lucide-pencil', ...link('dates') })
  }
  // The home the guest sleeps in, and the other homes free on these nights they can be moved to. A channel's reservation stays on the listing it was booked on.
  if (managed && actions.includes('move_home')) manage.push({ id: 'home', label: t('change_home'), icon: 'i-lucide-house', value: place?.name ?? '',
    ...(managed.booked_home_name ? { summary: t('booked_on_value_1', { value_1: managed.booked_home_name }) } : {}), ...link('home') })
  if (managed && !isChannelManagedStay(managed) && actions.includes('cancel')) manage.push({ id: 'cancel', label: t('cancel_reservation'), icon: 'i-lucide-ban', ...link('cancel') })
  if (managed && actions.includes('release_nights')) manage.push({ id: 'release', label: t('release_remaining_nights'), icon: 'i-lucide-calendar-minus',
    action: { kind: 'request', label: t('release_remaining_nights'), requests: requests({ path: `${path}/early-checkout?org=${org}`, body: { version, actual_check_out_date: localDateAt(new Date(), managed.timezone) } }),
      confirm: { title: t('has_the_guest_checked_out'), detail: t('the_calendar_releases_the_remaining_nights_starting_today_the_airbnb_reservation_keeps'), confirm_label: t('release_remaining_nights'), cancel_label: t('keep_nights_blocked') }, return_to: base } })
  if (timed && !timed.complete) {
    if (actions.includes('move')) manage.push({ id: 'change', label: t('change_value_1', { value_1: noun }), icon: 'i-lucide-pencil', ...link('change') })
    if (timed.status === 'confirmed') manage.push({ id: 'cancel', label: t('cancel_value_1', { value_1: noun }), icon: 'i-lucide-ban', ...link('cancel') })
  }
  const manageLabel = timed ? t('manage_value_1', { value_1: noun }) : t('manage_reservation')
  const dates = manage.find(row => row.id === 'dates')?.to
  if (view === 'manage') {
    // With nothing left to change, the manage address opens the reservation itself.
    return { title: manageLabel, presentation: dashboardPresentation, fields: [], rows: manage, back_to: base,
      read_ahead: dates ? [dates] : [], ...!manage.length && { redirect_to: base } }
  }

  const tx: Text = (key, values) => platformText(locale, key, values)
  const day = (date: string) => formatCalendarDate(date, locale, { weekday: 'short', month: 'short', day: 'numeric' })
  // Someone who turns the home over reads its name, times, check-in and photo from the turnover read of it.
  const turnover = 'home' in read && !read.manage ? read.home : null
  const stayParty = stay ? stay.adults + stay.children : 0
  const currency = managed?.currency ?? (timed?.type === 'booking' ? timed.balance?.currency : null)
  const money = (minor: number) => {
    if (!isCurrencyCode(currency)) throw new Error(t('unsupported_stay_currency_value_1', { value_1: String(currency) }))
    return `${minor < 0 ? '−' : ''}${formatMinorAmount(Math.abs(minor), currency, locale)}`
  }
  const copy = timed ? getVerticalCopy(timed.vertical, locale) : null
  const legal = timed?.vertical === 'service'
  const guestName = timed?.guest_name ?? stay?.guest_name ?? ''
  const first = guestName.split(' ')[0] ?? ''
  const decide = (action: 'confirm' | 'reject' | 'cancel', label: string): CatalogRow['action'] => ({ kind: 'request', label,
    requests: requests({ path: `${path}/${action}?org=${org}`, body: { version, idempotency_key: randomUUID() } }),
    ...(managed && action === 'reject' ? { confirm: { title: label, detail: t('this_cannot_be_undone'), confirm_label: label, cancel_label: t('cancel') } } : {}) })
  const rows: CatalogRow[] = []
  const add = (row: CatalogRow) => { if (row.value === '') delete row.value; rows.push(row) }
  const home = place ?? turnover
  const title = stay ? home?.name ?? '' : timed?.product_kind === 'table' ? timed.location_title : timed?.name ?? ''

  // The status the guest and the team read first.
  const pending = (managed?.status ?? timed?.status) === 'pending'
  const statusLabel = managed ? managed.request_status === 'awaiting_payment' ? tx('stay.awaiting_payment') : managed.request_status === 'awaiting_approval' ? tx('stay.awaiting_approval') : managed.status === 'cancelled' ? t('cancelled') : pending ? t('awaiting_review') : null
    : timed ? timed.status === 'cancelled' ? t('cancelled') : pending ? t('awaiting_review') : null : null
  // The header leads with who is coming, as Airbnb's: their picture and the rest of the party, the group's name, then where the stay stands, or when and what was booked.
  const headerParty = managed?.party_size ?? timed?.party_size ?? stayParty
  const headerImage = timed?.guest_image_url ?? (managed && 'guest_image_url' in managed ? managed.guest_image_url : null)
  const checkoutDay = managed?.actual_check_out_date ?? stay?.check_out_date
  const ongoing = managed?.ongoing_rent === true && !managed.actual_check_out_date
  const nights = stay && checkoutDay ? calendarDayOffset(stay.check_in_date, checkoutDay) : 0
  let phase: string | undefined
  if (ongoing && managed?.status === 'confirmed') phase = t('rent_month_to_month')
  else if (managed && checkoutDay) {
    const today = localDateAt(requestNow(event), managed.timezone)
    phase = managed.status === 'cancelled' ? tx('stay.phase_cancelled')
      : pending ? managed.request_status ? statusLabel ?? tx('stay.phase_pending') : tx('stay.phase_pending')
        : today < managed.check_in_date ? tx('stay.phase_confirmed', { count: calendarDayOffset(today, managed.check_in_date) })
          : today === checkoutDay ? tx('stay.phase_checkout')
            : today > checkoutDay ? tx('stay.phase_past')
              : today === managed.check_in_date && (isBookingDay(managed.starts_at) || requestNow(event).getTime() < Date.parse(managed.starts_at)) ? tx('stay.phase_arrival')
                : tx('stay.phase_hosting', { count: calendarDayOffset(today, checkoutDay) })
  }
  // An appointment's times as one range, the shared half written once ("2:00 – 2:30 PM").
  const clock = (start: string, end: string) => {
    const at = (value: string) => new Date(`2000-01-01T${value.length === 5 ? `${value}:00` : value}Z`)
    return at(end) > at(start) ? dateTimeFormat(locale, { calendar: 'gregory', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).formatRange(at(start), at(end)).replace(/[\u00a0\u2009\u202f]/g, ' ')
      : `${formatTime(start, locale)} – ${formatTime(end, locale)}`
  }
  const when = stay ? (ongoing ? day(stay.check_in_date) : `${formatCalendarRange(stay.check_in_date, checkoutDay!, locale)} · ${nights === 1 ? tx('stay.one_night') : tx('stay.nights_count', { count: nights })}`)
    : timed ? [day(timed.booking_date), timed.booking_time ? timed.booking_end_time ? clock(timed.booking_time, timed.booking_end_time) : formatTime(timed.booking_time, locale) : null].filter(Boolean).join(' · ') : ''
  const headerName = timed?.guest_name ?? stay?.guest_name ?? ''
  // A legal consultation has clients, not a group: one client is their full name, several add the count of clients.
  const headerCount = Math.max(headerParty ?? 1, 1)
  const headerLabel = !headerName ? title : legal ? [headerName, ...headerCount > 1 ? [bookingWords!.formatCount(headerCount)] : []].join(' · ') : guestGroup(headerName, headerCount, locale)
  // A stay the business manages names its dates and home on their own row under the party, beside the home's photo, as Airbnb's reservation.
  add({ id: 'summary', group: 'summary', heading: true, portrait: true, label: headerLabel, summary: [...managed ? [phase] : [when, headerName ? title : null], phase ? null : statusLabel].filter(Boolean).join('\n') || undefined,
    ...(headerName ? { avatars: [{ label: headerName, image: headerImage ?? null }], ...(headerParty && headerParty > 1 ? { avatars_more: { label: `+${headerParty - 1}`,
      spoken: legal ? bookingWords!.formatCount(headerParty - 1) : t('count_more_guest_count_more_guests', { count: headerParty - 1 }) } } : {}) } : {}) })
  // The read of a stay the business manages always carries its home, so the dates and home are never dropped from the record.
  if (managedRead) {
    const env = cloudflareEnv(event)
    const { photo_urls: [cover], listing } = managedRead.home
    add({ id: 'stay-home', group: 'summary', label: when, summary: title, ...cover ? { image: cover, image_size: 56 } : {},
      ...listing ? { external_url: new URL(STAY_PRESENTATION.productPath('', listing.slug), tenantOrganizationOrigin({ platformDomain: env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '', freeOrganizationDomain: env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN ?? '', subdomain: listing.subdomain, canonicalDomain: listing.canonical_domain })).href } : {} })
  }
  if (guestReview && (guestReview.guest_review_submitted_at || guestReview.days_left !== null)) add({ id: 'guest-review', group: 'actions', label: guestReview.guest_review_submitted_at ? guestReviewTitle(locale, guestReview) : t('review_guest'), ...link('guest-review') })
  const conversation = managed?.conversation_id ?? timed?.conversation_id
  const canMessage = conversation && (!managed || managedRead?.can_message_guest)
  // A direct stay's conversation is useful even when the guest has no reply destination.
  const canOpenConversation = conversation && (managed?.channel === 'direct' ? managedRead?.can_open_guest_conversation : canMessage)
  // Beside its own conversation, the reservation does not offer to open it.
  if (canOpenConversation && (managed || !base.startsWith(`/dashboard/${org}/messages/${encodeURIComponent(conversation)}/`))) add({ id: 'message', group: managed ? 'contact' : 'summary', label: t('message'), pill_action: true, icon: 'i-lucide-message-circle', to: `/dashboard/${org}/messages/${encodeURIComponent(conversation)}` })
  const phone = timed?.guest_phone ?? managed?.guest_phone
  if (phone) add({ id: 'call', group: managed ? 'contact' : 'summary', label: t('call'), pill_action: true, icon: 'i-lucide-phone', external_url: `tel:${phone}` })
  const readiness = stay?.readiness ?? null
  if (readiness) add({ id: 'readiness', group: 'when', label: readiness.label, icon: readiness.state === 'ready' ? 'i-lucide-sparkles' : 'i-lucide-brush-cleaning',
    status: readiness.state === 'ready' ? readiness.shortage ? 'warning' : 'success' : readiness.urgent ? 'error' : 'neutral' })
  const channel = managed ? managed.channel === 'direct' ? t('you_08b041') : STAY_CHANNEL_LABELS[managed.channel] : ''
  const issues = [
    // A stay on nights an earlier stay holds is the host's to resolve: a channel's is cancelled where it was booked, one added here is changed or cancelled here.
    ...(managed?.overbooked ? [{ group: 'summary', title: t('overbooked'), detail: managed.owner === 'channel'
      ? t('value_1_confirmed_this_stay_on_nights_another_stay_holds_cancel_this', { value_1: channel, value_2: channel })
      : t('this_stay_is_on_nights_another_stay_holds_change_or_cancel') }] : []),
    // A stay made here always names its guest, so one without is missing data.
    ...(managed?.owner === 'app' && !managed.guest_name ? [{ group: 'party', title: t('guest_name_missing'), detail: t('this_reservation_requires_a_guest_name') }] : []),
  ]
  const partySize = managed?.party_size ?? timed?.party_size ?? stayParty
  const host = timed?.host
  // A booking manager gives an upcoming consultation or experience to someone else from its person.
  const handsOver = Boolean(reassigns && timed?.product_kind && keepsBookedMember(timed.product_kind) && actions.includes('move'))
  if (host || handsOver) add({ id: 'host', group: 'host', label: host?.name ?? t('unassigned'), avatar: true, image: host?.photo_url ?? null, ...(handsOver ? link('person') : {}) })
  // The guest's circle carries the channel the stay was booked through on its corner and the rest of the party beside it, as Vue's reservation.
  const others = partySize && partySize > 1 ? partySize - 1 : 0
  if (guestName) add({ id: 'guest', group: 'party', label: guestName, image: timed?.guest_image_url ?? (managed && 'guest_image_url' in managed ? managed.guest_image_url : null), avatar: true,
    ...(managed ? { avatar_mark: { url: stayChannelBadge(managed.channel), label: t('booked_through_value_1', { value_1: managed.channel === 'direct' ? 'Blawby' : STAY_CHANNEL_LABELS[managed.channel] }) } } : {}),
    ...(others ? { avatar_more: { text: `+${others}`, label: legal ? bookingWords!.formatCount(others) : t('count_more_guest_count_more_guests', { count: others }) } } : {}) })

  // A request waiting on the business, and a change a guest or the business proposed.
  if (managed?.request_status === 'awaiting_approval' && actions.includes('confirm')) {
    add({ id: 'approve', group: 'summary', label: tx('stay.approve_request'), icon: 'i-lucide-check', action: decide('confirm', tx('stay.approve_request')) })
    add({ id: 'decline', group: 'summary', label: tx('stay.decline_request'), icon: 'i-lucide-x', action: decide('reject', tx('stay.decline_request')) })
  }
  for (const change of managed ? managed.pending_changes : []) {
    const terms = (label: string, side: typeof change.before) => ({ label,
      value: [side.dates, `${tx('stay.guests')} · ${side.guests}`, ...(side.total ? [`${tx('booking.change_total')} · ${side.total}`] : [])].join('\n') })
    if (change.requested_by === 'guest') add({ id: `${change.id}-lead`, group: 'changes', label: tx('booking.change_requested_by_guest', { guest: managed?.guest_name ?? '', channel: 'Airbnb' }) })
    add(bookingColumns({ id: `${change.id}-terms`, group: 'changes', columns: [
      terms(tx('booking.change_before'), change.before),
      terms(tx('booking.change_proposed'), change.after),
    ] }))
    add({ id: `${change.id}-waiting`, group: 'changes', label: tx(change.requested_by === 'guest' ? 'booking.change_guest_waiting' : 'booking.change_host_waiting', { channel: 'Airbnb' }) })
    if (change.requested_by === 'guest') {
      for (const decision of ['accept', 'decline'] as const) add({ id: `${change.id}-${decision}`, group: 'changes', label: tx(`booking.change_${decision}`), icon: decision === 'accept' ? 'i-lucide-check' : 'i-lucide-x',
        action: { kind: 'request', label: tx(`booking.change_${decision}`), requests: requests({ path: `${path}/${decision}_change?org=${org}`, body: { message_id: change.id } }) } })
    }
  }
  const pendingChange = timed?.pending_change
  if (pendingChange) {
    const terms = (label: string, side: typeof pendingChange.before) => ({ label,
      value: [side.when_label, side.location_title, `${side.party_size} ${side.party_size === 1 ? copy?.guestLabel : copy?.guestsLabelPlural}`, side.assigned_member_name ?? tx('booking.change_unassigned')].join('\n') })
    add(bookingColumns({ id: 'pending-terms', group: 'changes', columns: [
      terms(tx('booking.change_before'), pendingChange.before),
      terms(tx('booking.change_proposed'), pendingChange.after),
    ] }))
    add({ id: 'pending-waiting', group: 'changes', label: t('waiting_for_value_1_to_respond', { value_1: first }) })
  }

  // When it happens.
  if (stay) {
    const when = (date: string, time?: string | null) => {
      if (!time) return day(date)
      return `${day(date)}\n${formatTimestampWithZone(localDateTimeToInstant(date, time, stay.timezone, 'compatible'), locale, stay.timezone, { hour: 'numeric', minute: '2-digit' })}`
    }
    // The dates open their own editor, as the Manage row that changes them does.
    const editsDates = Boolean(managed && !isChannelManagedStay(managed) && actions.includes('edit'))
    add(bookingColumns({ id: 'stay-dates', group: 'when', ...(editsDates ? link('dates') : {}), columns: [
      { label: t('check_in'), value: when(stay.check_in_date, home?.check_in_time) },
      { label: t(ongoing ? 'rent_calendar_block_ends' : 'checkout'), value: ongoing ? day(checkoutDay!) : when(checkoutDay!, home?.check_out_time) },
    ] }))
    // When the guest said they arrive, where that differs from the home's check-in clock.
    const arrival = isBookingDay(stay.starts_at) ? null : dateTimeFormat('en-GB', { timeZone: stay.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(stay.starts_at))
    if (arrival && arrival !== home?.check_in_time) add({ id: 'arrival', group: 'when', label: t('arriving_value_1', { value_1: formatTime(arrival, locale) }) })
    // What the guest reads to arrive and leave, as they see it: one row, not the guest's itinerary repeated on the host's record.
    if (managed) add({ id: 'arrival-guide', group: 'when', label: t('arrival_guide'), icon: 'i-lucide-book-open',
      to: `/dashboard/${org}/products/${encodeURIComponent(managed.product_id)}?${new URLSearchParams({ guide: 'arrival', editMode: 'preview', previewViewport: 'desktop' })}` })
  }

  if (timed && !timed.complete && timed.status === 'pending') {
    add({ id: 'confirm', group: 'summary', label: t('confirm_value_1', { value_1: noun }), icon: 'i-lucide-calendar-check', action: decide('confirm', t('confirm_value_1', { value_1: noun })) })
    add({ id: 'reject', group: 'summary', label: t('decline_value_1', { value_1: noun }), icon: 'i-lucide-calendar-x', action: decide('reject', t('decline_value_1', { value_1: noun })) })
  }
  if (manage.length) add({ id: 'manage', group: 'actions', label: manageLabel, icon: 'i-lucide-pencil', ...link('manage') })

  // The people and the facts of the reservation.
  const partyLine = stay ? tx('cms_metadata.stay.value_guest_value_guests', { count: partySize, value: partySize }) : timed?.party_size != null ? resolveBookingPresentation(timed.product_kind!, timed.vertical, locale).formatCount(timed.party_size) : null
  if (partyLine) add({ id: 'party', group: 'party', label: partyLine, ...(managed?.channel === 'direct' ? managed.guest_email ? { summary: managed.guest_email, summary_style: 'email' as const } : { summary: t('add_guest_email') } : {}), ...(managed?.channel === 'direct' || timed ? link('guest') : {}) })
  if (canMessage && (timed || managed?.channel === 'direct')) add({ id: 'manage_guests', group: managed ? 'party' : 'details', label: t('manage_value_1', { value_1: timed ? copy?.guestsLabelPlural ?? t('guests_21d1f8') : t('guests_21d1f8') }), icon: 'i-lucide-users-round', to: `/dashboard/${org}/messages/${encodeURIComponent(conversation)}?manage=${timed && timed.vertical === 'service' ? 'clients' : 'guests'}` })
  // Someone who turns the home over messages the people who run the workspace about this stay.
  if (stay && !managedRead) add({ id: 'message_team', group: 'details', label: t('message_your_team'), icon: 'i-lucide-messages-square', to: `/dashboard/${org}/messages/new?${new URLSearchParams({ booking_id: bookingId })}` })
  const code = managed?.channel_booking_id ?? bookingId.slice(0, 8).toUpperCase()
  const added = managed?.created_at ?? timed?.created_at
  if (added) add({ id: 'added', group: 'details', label: t(stay ? 'message_booking_date' : 'added'), value: formatTimestamp(added, locale, record.timezone, { dateStyle: 'full' }) })
  add({ id: 'code', group: 'details', label: t('confirmation_code'), value: code, copy_value: code })
  const booked = managed?.cancellation_policy ? bookedPolicyTerms(managed.cancellation_policy, 'host', locale) : null
  // A timed booking's cancellation line is one of the terms its policy section lists.
  if (booked) add({ id: 'policy', group: 'policy', label: t('cancellation_policy'), value: `${booked.label} · ${booked.summary}` })
  if (managed?.cancellation_reason) add({ id: 'cancellation_reason', group: 'details', label: t('cancellation_reason'), value: cancellationReasonText(managed.cancellation_reason, locale) })
  const noted = managed?.private_notes ?? timed?.private_notes
  if (managed && !(managed.status === 'pending' && managed.respond_by) || timed && timed.version !== null) add({ id: 'note', group: 'notes', label: managed ? tx('stay.your_notes') : t('private_note'), icon: 'i-lucide-sticky-note', ...(noted ? { value: noted } : managed ? { value: tx('stay.add_private_note') } : {}), ...link('private-note') })
  if (timed?.notes) add({ id: 'requests', group: 'details', label: t('requests'), value: timed.notes })
  for (const answer of (timed?.answers ?? managed?.answers ?? [])) add({ id: `answer-${answer.question_id}`, group: 'details', label: answer.label, value: formatFormAnswer(answer, { yes: t('yes'), no: t('no') }) })
  const review = timed?.review_invitation
  if (review) {
    const at = formatTimestamp(review.at, locale, record.timezone, { dateStyle: 'medium' })
    add({ id: 'review', group: 'details', label: t('review_invitation'),
      value: review.state === 'sent' ? t('sent_value_1', { value_1: at }) : `${t({ submitted: 'answered', revoked: 'withdrawn', expired: 'expired' }[review.state])} ${at}` })
  }

  // The agreement and the deposit are rows of the reservation's details, each named by its own label.
  const agreement = 'agreement' in record ? record.agreement : undefined
  const signers = 'agreement_signers' in record ? record.agreement_signers : undefined
  const kind = timed?.product_kind ?? 'stay'
  // A free table reservation has a contract only where its offering has the business's own agreement; other bookings offer one to prepare.
  const freeTable = timed?.product_kind === 'table' && timed.free_of_charge && !('agreement_template' in record && record.agreement_template)
  if (conversation && agreement !== undefined && (agreement || (signers && !freeTable))) {
    const lease = managed !== null && isLeaseStay(managed)
    add({ id: 'agreement', group: 'details', label: agreement?.label ?? agreementLabel(kind, lease, locale), icon: 'i-lucide-file-text',
      value: agreement ? agreementStatusLine(agreement, locale) : t('not_sent'), ...(agreement || guidesLease ? link('agreement') : { to: childAddress(base, 'agreement/prepare') }) })
  }
  const deposit = 'deposit' in record ? record.deposit : null
  if (deposit && isCurrencyCode(deposit.currency)) {
    const label = depositLabel(kind, locale)
    add({ id: 'deposit', group: 'details', label, icon: 'i-lucide-shield-check', value: depositStatusLine(deposit, minor => formatMinorAmount(minor, deposit.currency as never, locale), locale), ...link('deposit') })
  }

  if (!managed) {
    // Where it is.
    const address = place?.location?.address ? formatPostalAddress(place.location.address) : timed?.location_address
    const mapsUrl = place?.location?.maps_url ?? timed?.location_maps_url
    if (timed?.location_title && timed.product_kind !== 'table') add({ id: 'location', group: 'getting_there', label: timed.location_title })
    if (address) add({ id: 'address', group: 'getting_there', label: address, icon: 'i-lucide-copy', copy_value: address, value: t('copy_address') })
    if (mapsUrl) add({ id: 'directions_link', group: 'getting_there', label: t('get_directions'), icon: 'i-lucide-map-pin', external_url: mapsUrl })
    const method = turnover?.check_in_method
    const instructions = turnover?.check_in_instructions
    if (method) add({ id: 'method', group: 'checking_in', label: t('check_in_method'), value: stayCheckInMethods(locale)[method].label })
    if (instructions) add({ id: 'instructions', group: 'checking_in', label: t('how_to_get_inside'), value: instructions })
    if (host?.bio) add({ id: 'host_bio', group: 'host', label: legal ? t('about_value_1', { value_1: host.name }) : t('about_your_host'), value: host.bio, clamp: { lines: 3, more: t('read_more') } })
  }

  // The money.
  if (withPayments && isCurrencyCode(withPayments.currency)) {
    const labels = stayPaymentMethodLabels(locale)
    const channelManaged = isChannelManagedStay(withPayments)
    // The amount leads to where it is changed, with the dates and guests it is priced on.
    const priceLink = !channelManaged && actions.includes('edit') ? link('dates') : {}
    if (withPayments.monthly_rate_minor !== null) add({ id: 'monthly_rate', group: 'payments', label: t('monthly_rate'), value: money(withPayments.monthly_rate_minor), ...priceLink })
    if (!ongoing) add({ id: 'total', group: 'payments', label: tx('cms_metadata.stay.total_for_nights', { count: nights }), value: money(withPayments.total_minor), ...priceLink, ...(channelManaged || !withPayments.payment_status ? {} : { lines: [refundedBookingLabel(withPayments, locale) ?? t(PAYMENT_STATUS_KEYS[withPayments.payment_status])] }) })
    if (channelManaged) add({ id: 'channel', group: 'payments', label: t('payments_changes_and_cancellations_are_managed_on_value_1', { value_1: channel }), ...(withPayments.channel_booking_url ? { external_url: withPayments.channel_booking_url } : {}) })
    else {
      // Rent with no last month has no total to say it.
      const split = ongoing || paidInPart(withPayments)
      if (split || withPayments.refunded_minor > 0) for (const row of bookingPaidRows(withPayments, locale)) add({ id: row.id, group: 'payments', label: row.label, value: money(row.minor) })
      if (split) add({ id: 'balance', group: 'payments', label: t('balance'), value: money(withPayments.balance_minor) })
      for (const period of withPayments.installments ?? []) add({ id: `period-${period.period_start}`, group: 'payments', label: `${day(period.period_start)} – ${day(new Date(Date.parse(`${period.period_end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10))}`,
        lines: [`${t('due_value_1', { value_1: day(period.due_on) })} · ${t(period.status)}`], value: period.status === 'partial' ? t('value_1_of_value_2', { value_1: money(period.paid_minor), value_2: money(period.amount_minor) }) : money(period.amount_minor) })
      for (const payment of withPayments.payments) add({ id: payment.id, group: 'payments', label: `${money(payment.amount_minor)} · ${labels[payment.method as StayPaymentMethod]}`,
        summary: `${formatCalendarDate(payment.paid_on, locale)}${payment.reference ? ` · ${payment.reference}` : ''}`,
        action: { kind: 'request', label: t('delete_payment_of_value_1', { value_1: money(payment.amount_minor) }), requests: [{ path: `${path}/payments/${encodeURIComponent(payment.id)}?org=${org}`, method: 'DELETE' }],
          confirm: { title: t('delete_payment_of_value_1', { value_1: money(payment.amount_minor) }), detail: t('this_cannot_be_undone'), confirm_label: t('delete_payment_of_value_1', { value_1: money(payment.amount_minor) }), cancel_label: t('cancel') } } })
      for (const online of withPayments.online_payments) {
        add({ id: online.payment_id, group: 'payments', label: t('value_1_paid_online_content_1', { value_1: money(online.captured_minor), content_1: formatTimestamp(online.created_at, locale, withPayments.timezone, { dateStyle: 'medium' }) }), ...(online.refunded_minor > 0 ? { lines: [paymentStateLabel({ captured_amount: online.captured_minor, refunded_amount: online.refunded_minor }, locale)] } : {}), icon: 'i-lucide-receipt-text', to: `/dashboard/${org}/bookings/payment/${encodeURIComponent(online.payment_id)}` })
        if (online.captured_minor > online.refunded_minor) add({ id: `refund-${online.payment_id}`, group: 'payments', label: t('send_a_refund'), icon: 'i-lucide-undo-2',
          to: `/dashboard/${org}/bookings/payment/${encodeURIComponent(online.payment_id)}/refund`, document: { kind: 'catalog_screen', endpoint: purchaseScreenEndpoint(slug, online.payment_id, 'refund') } })
      }
    }
  }
  if (timed?.payments?.length === 0) add({ id: 'no_payments', group: 'payments', label: t('no_payments_recorded') })
  for (const entry of timed?.payments ?? []) {
    rows.push(...paymentRows(entry, locale, record.timezone, { to: `/dashboard/${org}/bookings/payment/${encodeURIComponent(entry.payment.id)}` }))
    if (entry.payment.captured_amount > entry.payment.refunded_amount) add({ id: `refund-${entry.payment.id}`, group: 'payments', label: t('send_a_refund'), icon: 'i-lucide-undo-2', ...link('refund', { payment: entry.payment.id }) })
  }
  if (timed?.balance && isCurrencyCode(timed.balance.currency)) {
    const balance = timed.balance
    const labels = stayPaymentMethodLabels(locale)
    add({ id: 'total', group: 'payments', label: t('total'), value: money(balance.total_minor), ...(balance.payment_status ? { lines: [refundedBookingLabel(balance, locale) ?? t(PAYMENT_STATUS_KEYS[balance.payment_status])] } : {}) })
    if (paidInPart(balance) || balance.refunded_minor > 0) {
      for (const row of bookingPaidRows(balance, locale)) add({ id: row.id, group: 'payments', label: row.label, value: money(row.minor) })
      add({ id: 'balance', group: 'payments', label: t('balance'), value: money(balance.owed_minor) })
    }
    for (const receipt of balance.payments) add({ id: receipt.id, group: 'payments', label: `${money(receipt.amount_minor)} · ${labels[receipt.method as StayPaymentMethod]}`,
      summary: `${formatCalendarDate(receipt.paid_on, locale)}${receipt.reference ? ` · ${receipt.reference}` : ''}`,
      action: { kind: 'request', label: t('delete_payment_of_value_1', { value_1: money(receipt.amount_minor) }), requests: [{ path: `${path}/payments/${encodeURIComponent(receipt.id)}?org=${org}`, method: 'DELETE' }],
        confirm: { title: t('delete_payment_of_value_1', { value_1: money(receipt.amount_minor) }), detail: t('this_cannot_be_undone'), confirm_label: t('delete_payment_of_value_1', { value_1: money(receipt.amount_minor) }), cancel_label: t('cancel') } } })
    if (timed.status === 'confirmed') add({ id: 'record_payment', group: 'payments', label: t('record_a_payment'), icon: 'i-lucide-receipt-text', ...link('payment') })
  }
  // Every term the booking was made under, not only its cancellation line.
  for (const item of timed?.policy?.items ?? []) add({ id: `policy-${item.id}`, group: 'policy', label: item.text })
  // Help is the guest's and the team's: a host reads their own reservation without it.
  if (!managed) {
    const helpUrl = cloudflareEnv(event).NUXT_PUBLIC_HELP_URL
    if (!helpUrl) throw new HTTPError({ statusCode: 500, message: 'The help link is not configured' })
    add({ id: 'help', group: 'support', label: t('visit_the_help_center'), icon: 'i-lucide-circle-help', external_url: helpUrl })
  }

  const labels: Record<string, string> = { summary: '', changes: tx('booking.change_review'), when: '', notes: '', actions: '', details: legal ? bookingWords!.label : t('reservation_details'), getting_there: t('getting_there'),
    checking_in: t('checking_in'), rules: t('rules_and_instructions'), host: legal && (host || handsOver) ? t('booking_attorney') : host ? t('hosted_by_value_1', { value_1: host.name }) : handsOver ? platformText(locale, 'vertical.host') : '', party: legal ? bookingWords!.partyLabel : t('who_s_coming'), payments: t('payment_info'), policy: timed?.policy?.heading ?? '', support: t('get_support_anytime') }
  const photos = place?.photo_urls ?? (turnover?.image_url ? [turnover.image_url] : timed?.resource_photo_urls ?? [])
  const contact = rows.filter(row => row.group === 'contact')
  return { title: legal ? bookingWords!.label : t('reservation_b456e6'), presentation: dashboardPresentation, fields: [], rows,
    read_ahead: [...new Set(rows.flatMap(row => row.to && (row.to === dates || row.id === 'manage') ? [row.to] : []))],
    ...(guestReview?.expiresAt && guestReview.days_left !== null ? { stale_at: new Date(guestReview.expiresAt.getTime() - (guestReview.days_left - 1) * 86_400_000).toISOString() } : {}),
    ...(contact.length ? { header_actions: contact.map(row => ({ ...row, wide_only: true as const })) } : {}),
    ...(!managed && photos.length ? { gallery: { label: t('photos'), urls: photos, previous_label: t('previous_photo'), next_label: t('next_photo') } } : {}),
    ...(issues.length ? { issues } : {}),
    // Back and Close follow the route: the Calendar or conversation it opened under, or Today for a reservation at its own address.
    // Airbnb's host order: who and when, check-in and checkout, your notes, the guests, the policy, the money, one Manage reservation and the record's
    // facts. An appointment's help closes the record, below its details.
    groups: (managed ? ['summary', ...rows.some(row => row.group === 'contact') ? ['contact'] : [], 'changes', 'when', 'notes', 'party', 'policy', 'payments', 'actions', 'details'] : ['summary', 'changes', 'when', 'notes', 'party', 'getting_there', 'checking_in', 'actions', 'details', 'rules', 'host', 'payments', 'policy', 'support'])
      .map(id => ({ id, label: labels[id] ?? '', ...(id === 'contact' ? { phone_footer: true } : {}) })) }
}

import { giftVouchersQuery, type GiftVoucher } from '~/server/domain/gift-vouchers'
import { authorizePayments } from '~/server/domain/payments'
import { readFeeReturns } from '~/server/domain/payments/fee-treatment'
import { resolveDashboardLevels } from '~/shared/dashboard-route'
import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { applicationLocale } from '~/server/utils/localization'
import { comparisonChart, earningsSourceColor, monthChart, monthsChart, shiftMonth } from '~/server/utils/earnings-chart'
import { paymentsHelp, previousStripeDashboardRows, stripeDashboardRow } from '~/server/utils/payments-screen'
import { prepareDashboardBookingValue, prepareDashboardEarnings, prepareDashboardRefunds, prepareDashboardTransactions, prepareRefundAuthorization } from '~/server/utils/dashboard-earnings'
import type { MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { earningsScreenEndpoint, type EarningsLeaf } from '~/shared/catalog-routes'
import { channelReservationLabelKey, earningsParts, paidEarnings, shownEarnings, transactionStateLabel, type BookingValueReport, type EarningsOverview, type EarningsMonth, type EarningsPerformance, type PaidFor, type TransactionsScreen } from '~/shared/earnings-display'
import { paymentMoney, paymentTransactionPath } from '~/shared/payment-display'
import { platformText } from '~/shared/platform-locales'
import { addLocalDays, formatCalendarDate, formatCalendarRange, formatTimestamp, isValidCalendarDate } from '~/utils/timezone'
import { bookingDay } from '~/server/domain/requests'
import { unpaidBookings, unpaidQuery, type UnpaidRow } from '~/server/domain/unpaid'
import { businessMonth } from '~/server/domain/payments/earnings'
import type { StayChannel } from '~/shared/stay-channels'
import type { UnpaidBooking } from '~/shared/unpaid'
import type { OrganizationVertical } from '~/utils/vertical-copy'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { bookingConversationOrRecordPath } from '~/shared/messages-contract'

export const EARNINGS_LEAVES: readonly EarningsLeaf[] = ['index', 'performance', 'booking-value', 'refunds', 'refund-approval', 'transactions', 'gift-vouchers', 'gift-voucher']

type FinancialEntry = { fee_returns_json?: string | null; id: string; payment_id: string; amount: number | null; currency: string; status: string; subject_type: string; subject_id: string | null
  title: string; buyer_name: string | null; buyer_image: string | null } & PaidFor
type Refund = FinancialEntry & { created_at: string; payment_timezone: string }
type Approval = { subject_type: string; subject_id: string | null; id: string; action: 'refund' | 'reject_booking' | 'cancel_booking'; amount: number; note: string | null; currency: string; payment_id: string
  title: string; buyer_name: string | null; buyer_image: string | null; guest_name: string | null; guest_image_url: string | null; paid_for: PaidFor
  /** What bookings already used of the vouchers this sale bought, when the refund exceeds what is left on them. */
  voucher_redeemed: number; fee_returns: boolean; payments: Array<{ id: string; amount: number; created_at: string }> }

const REFUND_STATUS: Record<string, string> = { succeeded: 'cms.refunded', pending: 'cms.pending', queued: 'cms.requested', creating: 'cms.requested', requires_action: 'cms.needs_attention', failed: 'cms.failed', canceled: 'cms.canceled' }
/** The refunds Stripe has confirmed, the only ones taken from a payment's total, and the disputes whose funds Stripe has withdrawn and not returned: these read as negative amounts. */
const RETURNED: Record<'refunds' | 'disputes', readonly string[]> = { refunds: ['succeeded'], disputes: ['needs_response', 'under_review', 'lost'] }
export const DISPUTE_STATUS: Record<string, string> = { needs_response: 'cms.needs_a_response', warning_needs_response: 'cms.needs_a_response', under_review: 'cms.under_review', warning_under_review: 'cms.under_review', won: 'cms.won', lost: 'cms.lost', warning_closed: 'cms_metadata.messages.dispute_closed', charge_refunded: 'cms.refunded' }
const APPROVAL: Record<Approval['action'], [string, string]> = {
  refund: ['cms.send_a_refund_of_value_1', 'cms.approve_and_send_refund'],
  reject_booking: ['cms.decline_the_booking_and_refund_value_1', 'cms.approve_decline_and_full_refund'],
  cancel_booking: ['cms.cancel_the_booking_and_refund_value_1', 'cms.approve_cancellation_and_full_refund'],
}
/** The list of what each offering earned, under the word the vertical's catalog uses for one. */
const EARNINGS_BY: Record<OrganizationVertical, string> = { lodging: 'cms.earnings_by_listing', restaurant: 'cms.earnings_by_dish', experience: 'cms.earnings_by_experience', service: 'cms.earnings_by_practice_area', agency: 'cms.earnings_by_product' }
/** A month's first and last day, in the business's own calendar: the days its month bucket holds. */
const monthDays = (month: string) => ({ from: `${month}-01`, through: addLocalDays(`${shiftMonth(month, 1)}-01`, -1) })
const query = (event: H3Event, key: string) => { const value = getQuery(event)[key]; return typeof value === 'string' && value ? value : undefined }

/** Money in and refunds out, from the payments D1 holds, in the words and order of one server document per screen. Payouts are Stripe's, opened in its Express Dashboard. */
/** The leaves whose numbers are stored statements alone, read in the screen's batch: the month's summary, the year's performance and booking value. */
export function earningsScreenPane(event: H3Event, slug: string, leaf: EarningsLeaf): MemberPane<CatalogScreenDocument> {
  // One clock for the period the batch reads and the screen draws.
  const now = new Date()
  const locale = applicationLocale(event)
  if (leaf === 'index' || leaf === 'performance') {
    // With no month asked for, the plan reads the business's month now in its own clock.
    const plan = prepareDashboardEarnings({ month: query(event, 'month'), ...(leaf === 'performance' ? { comparison: 'previous_year' } : {}) }, locale, now)
    // Earnings leads with the payments still to collect: the balances its reservations owe, read in the same batch for the people who see who owes.
    const owed = leaf === 'index' ? [unpaidQuery({ sql: `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ settings: ['update'] }))} THEN ${BATCH_VIEWER.organization} END` }, undefined, BATCH_VIEWER)] : []
    return { slug, statements: [...plan.queries, ...owed], read: async resources => {
      const performance = await plan.read({ ...resources, rows: resources.rows.slice(0, plan.queries.length) })
      const owing = owed.length ? resources.rows.at(-1)!.results as UnpaidRow[] : []
      const pictures = new Map(owing.map(row => [row.id, row.guest_image_url]))
      const toCollect = unpaidBookings(owing, now).map(row => ({ ...row, guest_image_url: pictures.get(row.booking_id)! }))
      return readEarningsScreen(event, slug, leaf, async () => leaf === 'index' ? { presentation: dashboardPresentation, month: performance.month, performance, payouts: null } satisfies EarningsOverview : performance, now, resources.organization, toCollect)
    } }
  }
  if (leaf === 'gift-vouchers' || leaf === 'gift-voucher') {
    const id = query(event, 'voucher_id')
    if (leaf === 'gift-voucher' && !id) return refused(slug, new HTTPError({ statusCode: 404 }))
    const allowed = roleMatchesSql(BATCH_VIEWER.role, rolesAllowing({ payments: ['read'] }))
    const plan = giftVouchersQuery({ query: `CASE WHEN ${allowed} THEN ${BATCH_VIEWER.organization} END` }, id ? { id } : undefined)
    return { slug, statements: [plan], read: async ({ organization, rows }) => {
      await authorizePayments({ organizationId: organization.id, role: organization.role, userId: organization.userId }, 'read')
      const vouchers = rows[0]!.results as GiftVoucher[]
      const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `gift_vouchers.${key}`, values)
      const money = (amount: number, currency: string) => paymentMoney(amount, currency, locale)
      const totals = (vouchers: GiftVoucher[]): CatalogRow[] => {
        return ['sold', 'redeemed', 'outstanding'].map(id => ({
          id, label: t(id), value: [...new Set(vouchers.map(voucher => voucher.currency))].map(currency => {
            const entries = vouchers.filter(voucher => voucher.currency === currency)
            return money(entries.reduce((sum, voucher) => sum + (id === 'sold' ? voucher.amount : id === 'redeemed' ? voucher.redeemed : voucher.balance), 0), currency)
          }).join(' · '),
        }))
      }
      if (leaf === 'gift-voucher') {
        const voucher = vouchers[0]
        if (!voucher) throw new HTTPError({ statusCode: 404 })
        return { title: voucher.title, presentation: dashboardPresentation, fields: [], rows: [
          { id: 'order', label: t('order_number', { number: voucher.order_number }), summary: voucher.location_title },
          ...(voucher.eligible_product_title ? [{ id: 'offering', label: t('eligible_offering'), value: voucher.eligible_product_title }] : []),
          ...totals(vouchers),
          ...(voucher.disputed ? [{ id: 'dispute', label: t('disputed'), lines: [t('dispute_open')] }] : []),
          ...(voucher.refunded ? [{ id: 'refund', label: t('refunded'), value: money(voucher.refunded, voucher.currency) }] : []),
        ] }
      }
      return { title: t('title'), presentation: dashboardPresentation, fields: [],
        ...(vouchers.length ? {} : { empty_title: t('no_vouchers'), empty_illustration: '/images/empty-states/orders.webp' }),
        rows: vouchers.length ? [...totals(vouchers), ...vouchers.map(voucher => ({
          id: voucher.id, label: voucher.title,
          summary: `${t('order_number', { number: voucher.order_number })} · ${voucher.location_title}`,
          value: voucher.disputed ? t('disputed') : voucher.refunded && !voucher.balance ? t('refunded') : money(voucher.balance, voucher.currency),
          to: `/dashboard/${encodeURIComponent(slug)}/earnings/gift-vouchers/${encodeURIComponent(voucher.id)}`,
          document: { kind: 'catalog_screen' as const, endpoint: earningsScreenEndpoint(slug, 'gift-voucher', { voucher_id: voucher.id }) },
        }))] : [] }
    } }
  }
  if (leaf === 'booking-value') {
    const plan = prepareDashboardBookingValue({ year: query(event, 'year') }, locale, now)
    return { slug, statements: plan.queries, read: async resources => { const report = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => report, now, resources.organization) } }
  }
  if (leaf === 'refunds') {
    const plan = prepareDashboardRefunds({ refunds: query(event, 'refunds_after'), disputes: query(event, 'disputes_after') })
    return { slug, statements: plan.queries, read: async resources => { const pages = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => pages, now, resources.organization) } }
  }
  if (leaf === 'refund-approval') {
    const id = query(event, 'id')
    if (!id) return refused(slug, new HTTPError({ statusCode: 400, message: platformText(applicationLocale(event), 'cms.refund_authorization_id_is_required') }))
    const plan = prepareRefundAuthorization(id)
    return { slug, statements: plan.queries, read: async resources => { const approval = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => approval, now, resources.organization) } }
  }
  let period: ReturnType<typeof transactionsPeriod>
  let plan: ReturnType<typeof prepareDashboardTransactions>
  try {
    period = transactionsPeriod(event)
    plan = prepareDashboardTransactions(event, period.view)
  } catch (error) { return refused(slug, error) }
  return { slug, statements: plan.queries, read: async resources => { const page = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => page, now, resources.organization) } }
}

/** A screen whose query is refused answers in its own pane, not in the page around it. */
const refused = (slug: string, error: unknown): MemberPane<CatalogScreenDocument> => ({ slug, statements: [], read: async () => { throw error } })

/** The period, place and kind the transactions screen shows, from its query: the business's days `from` through `through`, its last 12 months unless they are chosen. */
function transactionsPeriod(event: H3Event) {
  const locationId = query(event, 'location_id'), type = query(event, 'earnings_type'), after = query(event, 'after'), q = query(event, 'q')
  const from = query(event, 'from'), through = query(event, 'through')
  if (from !== undefined && !isValidCalendarDate(from) || through !== undefined && !isValidCalendarDate(through) || from && through && from > through) throw new HTTPError({ statusCode: 400, message: platformText(applicationLocale(event), 'cms.choose_a_valid_period') })
  const view = Object.fromEntries(Object.entries({ view: 'transactions', from, through, location_id: locationId, earnings_type: type, q, after }).filter(entry => entry[1] !== undefined)) as Record<string, string>
  return { locationId, type, from, through, q, view }
}

/** The days a stay runs, or the day any other booking begins, in its own clock: a boundary is a calendar date or an instant, as the booking stores it. */
export function bookedDays(row: PaidFor, locale: string, includeYear = false): string | null {
  if (!row.booked_from || !row.timezone) return null
  const first = bookingDay(row.booked_from, row.timezone)
  const last = row.booked_until ? bookingDay(row.booked_until, row.timezone) : first
  if (includeYear) return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
    .formatRange(new Date(`${first}T00:00:00Z`), new Date(`${last}T00:00:00Z`)).replace(/[\u2009\u202f]/g, ' ')
  return formatCalendarRange(first, last, locale)
}
/** The days a payment is for: its month of a stay paid monthly, first to last night, or the whole booking. */
export const paidDays = (row: PaidFor, locale: string) => row.period_start && row.period_end
  ? formatCalendarRange(row.period_start, addLocalDays(row.period_end, -1), locale) : bookedDays(row, locale)
/** What was paid for: the home the guest is at now, or what was bought, and the days the payment is for. */
export const paidSubject = (title: string, paid: PaidFor, locale: string, days = paidDays) => [paid.booked_name ?? title, days(paid, locale)].filter(Boolean).join(' · ')

/** `views` answers the screen's one view, from the rows its pane read in the page's batch. */
async function readEarningsScreen(event: H3Event, slug: string, leaf: EarningsLeaf, views: () => Promise<unknown>, now: Date, organization: MemberResources['organization'], toCollect: Array<UnpaidBooking & { guest_image_url: string | null }> = []): Promise<CatalogScreenDocument> {
  // The business's month now, in its own clock.
  const current = businessMonth(now, organization.timezone)
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  const money = (amount: number, currency: string) => paymentMoney(amount, currency.toUpperCase(), locale)
  const view = <T>() => views() as Promise<T>
  const base = `/dashboard/${encodeURIComponent(slug)}/earnings`
  const pathFor = (leaf: EarningsLeaf) => leaf === 'index' ? '' : leaf === 'refund-approval' ? '/refunds/approve' : `/${leaf}`
  const route = (leaf: EarningsLeaf, params: Record<string, string | undefined> = {}) => {
    const search = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined))
    return { to: `${base}${pathFor(leaf)}${search.size ? `?${search}` : ''}`, document: { kind: 'catalog_screen' as const, endpoint: earningsScreenEndpoint(slug, leaf, params) } }
  }
  const help = paymentsHelp(locale)
  const withHelp = (doc: Omit<CatalogScreenDocument, 'presentation' | 'fields'> & { fields?: CatalogScreenDocument['fields'] }): CatalogScreenDocument => ({
    presentation: dashboardPresentation, fields: [], ...doc, rows: [...doc.rows.map(row => row.group ? row : { ...row, group: 'main' }), ...help.rows], groups: [{ id: 'main', label: '' }, ...doc.groups ?? [], { id: 'help', label: help.group.label }] })
  const monthTitle = (month: string, options: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric' }) => formatCalendarDate(`${month}-01`, locale, options)
  /** A month by source, as both screens name it: what was paid and kept, each channel's stays that have arrived, and with `future` what is still to come. */
  const sources = (row: EarningsMonth, future = false) => [{ key: 'paid', amount: paidEarnings(row) }, ...earningsParts(row).filter(part => part.key !== 'paid'), ...(future ? [{ key: 'upcoming', amount: row.upcoming }] : [])]
    .map(part => ({ ...part, label: t(part.key === 'paid' ? 'cms.paid' : part.key === 'upcoming' ? 'cms_semantics.upcoming_earnings' : channelReservationLabelKey(part.key as StayChannel)) }))
  const longDate = (day: string) => formatCalendarDate(day, locale, { month: 'long', day: 'numeric', ...(day.startsWith(current.slice(0, 4)) ? {} : { year: 'numeric' }) })
  const shortDate = (day: string) => formatCalendarDate(day, locale, { month: 'short', day: 'numeric' })
  const subject = (title: string, paid: PaidFor, days?: typeof paidDays) => paidSubject(title, paid, locale, days)

  if (leaf === 'index') {
    const { performance, month } = await view<EarningsOverview>()
    // The landing has no future earnings choice: it shows a month as Performance does without it, the money that has arrived, and a month still to come as not reported.
    const selected = performance.months.find(row => row.month === month)!
    const shown = shownEarnings(selected, current)
    const chart = shown === null ? undefined : monthChart(earningsParts(selected))
    return withHelp({ title: t('cms.earnings'),
      cards: [{ id: 'performance', label: t('cms.performance'), value: shown === null ? t('cms.not_yet_reported') : money(shown, performance.currency), summary: t('cms.total_for_value_1_value_2', { value_1: monthTitle(month, { month: 'long' }), value_2: performance.currency }),
        // The month as Airbnb's Earnings: its sources drawn beside each other, each named beside its amount, and the button opens Performance, where the other months are.
        card_style: 'summary', open_label: t('cms.view_all_details'), ...route('performance', { month }), ...(chart ? { chart } : {}),
        columns: sources(selected).map(source => ({ label: source.label, value: shown === null ? t('cms.not_yet_reported') : money(source.amount, performance.currency), ...earningsSourceColor(source.key) })) }],
      // Under the month: the payments still to collect, three and View all, then payouts (Stripe's) and the reports. With nothing owed, or for someone who may not see who owes, the group is absent.
      groups: [...toCollect.length ? [{ id: 'to-collect', label: t('cms.payments_to_collect') }] : [], { id: 'payouts', label: '' }, { id: 'reports', label: t('cms.reports') }],
      rows: [
        // Each as Airbnb's upcoming payout: the day it fell due, how much, what it is for, and whose it is.
        ...toCollect.slice(0, 3).map(row => ({ id: `to-collect-${row.booking_id}`, group: 'to-collect', card_style: 'money' as const, label: row.guest_name ?? t('cms.no_name_recorded'), ...(row.guest_name ? { avatar: true as const } : {}), image: row.guest_image_url,
          eyebrow: longDate(row.owed_since), value: money(row.owed_minor, row.currency), status: 'warning' as const, summary: [row.product_name, t('cms.value_1_since_value_2', { value_1: row.items.map(item => item.label).join(', '), value_2: shortDate(row.owed_since) })].filter(Boolean).join(' · '),
          to: bookingConversationOrRecordPath(slug, row.booking_id, row.conversation_id) })),
        ...toCollect.length > 3 ? [{ id: 'to-collect-all', group: 'to-collect', label: t('cms.view_all'), button: 'quiet' as const, to: `/dashboard/${encodeURIComponent(slug)}/payments/unpaid` }] : [],
        ...(performance.payouts_connected ? [{ ...stripeDashboardRow(locale, slug), group: 'payouts', label: t('cms.payouts') }]
          : performance.payouts_connected === false ? [{ id: 'payments', group: 'payouts', label: t('cms.payouts'), icon: 'i-lucide-credit-card', to: `/dashboard/${encodeURIComponent(slug)}/payments` }] : []),
        ...previousStripeDashboardRows(locale, slug, organization.timezone, performance.previous_accounts ?? []).map(row => ({ ...row, group: 'payouts' })),
        ...organization.vertical === 'agency' ? [] : [{ id: 'booking-value', group: 'reports', label: performance.booking_value_title, ...route('booking-value') }],
        { id: 'transactions', group: 'reports', label: t('cms.transactions'), ...route('transactions') },
        ...(organization.vertical === 'agency' ? [] : [{ id: 'gift-vouchers', group: 'reports', label: t('gift_vouchers.title'), ...route('gift-vouchers') }]),
        { id: 'refunds', group: 'reports', label: t('cms.refunds_and_disputes'), ...route('refunds') },
      ] })
  }

  if (leaf === 'performance') {
    const data = await view<EarningsPerformance>()
    const month = data.month
    const year = Number(month.slice(0, 4))
    const future = query(event, 'future') === 'true'
    const selected = data.months.find(row => row.month === month)
    if (!selected) throw new HTTPError({ statusCode: 502, message: t('cms.earnings_are_missing_for_value_1', { value_1: month }), data: { code: 'EARNINGS_MONTH_MISSING', field: `months.${month}` } })
    // Upcoming is what guests arriving after today bring. With future earnings off it is left out of every figure and months still to come are hidden; on, each figure is the month's whole total.
    const shown = (row: EarningsMonth) => shownEarnings(row, current, future)
    const later = (row: EarningsMonth) => shown(row) === null
    const value = (amount: number | null, currency: string) => amount === null ? t('cms.not_yet_reported') : money(amount, currency)
    const visit = (params: Record<string, string | undefined>) => route('performance', { ...params, future: future ? 'true' : undefined })
    // An offering that gave back more than it took is no part of what the month earned.
    const earned = data.items.reduce((sum, item) => sum + Math.max(item.paid, 0), 0)
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
    return { presentation: dashboardPresentation, fields: [], title: t('cms.performance'),
      cards: [{ id: 'year', label: t('cms.summary'), card_style: 'report',
        chart: monthsChart(data.months.map(row => ({ month: row.month, parts: later(row) ? null : earningsParts(row, future) })), { locale, current, currency: data.currency, selected: month, label: t('cms.earnings_by_month'), hidden: t('cms.future_value_hidden'), previous_label: t('cms.previous_month'), next_label: t('cms.next_month'),
          open: next => visit({ month: next }) }) },
        // The month by source, each led by its colour in the bars, then what is still to come and the total; under them, Vue's paid breakdown, which opens the month's transactions, and performance stats.
        { id: 'selected-month', label: monthTitle(month), card_style: 'report', columns: [
          ...sources(selected, future).map(source => ({ label: source.label, value: value(later(selected) ? null : source.amount, data.currency), ...earningsSourceColor(source.key) })),
          { label: `${t('cms.total')} (${data.currency})`, value: value(shown(selected), data.currency), total: true as const }],
          details: [{ label: t('cms.paid_breakdown'), rows: [{ label: t('cms.gross_earnings'), value: money(selected.paid, data.currency) }, { label: t('cms.adjustments'), value: money(-selected.refunded, data.currency) }, { label: t('cms.service_fee'), value: money(-selected.fees, data.currency) },
            { label: t('cms.total_paid'), value: money(paidEarnings(selected), data.currency), total: true as const }, { label: t('cms.tax_included_in_gross'), value: money(data.tax, data.currency) },
            ...(data.voucher_tax ? [{ label: t('gift_vouchers.tax_paid'), value: money(data.voucher_tax, data.currency) }] : [])],
            link: { label: t('cms.view_transactions'), to: route('transactions', monthDays(month)).to } },
          { label: t('cms.performance_stats'), rows: data.statistics.map(row => ({ label: row.label, value: row.display })) }] },
        // Vue's earnings comparison: the two years as lines over the months, and the chosen month's amount for each, or "Not yet reported" for one still to come.
        ...(data.comparison ? [(() => {
          const comparison = data.comparison!
          const index = data.months.findIndex(row => row.month === month)
          const { light, dark } = dashboardPresentation
          const these = data.months.map(row => ({ month: row.month, total: shown(row) })), those = comparison.months.map(row => ({ month: row.month, total: shown(row) }))
          return { id: 'comparison', label: t('cms.earnings_comparison'), summary: t('cms.value_1_vs_value_2', { value_1: String(year), value_2: String(comparison.year) }), card_style: 'report' as const, switch_link: { label: t('cms.display_future_earnings'), hint: t('cms.includes_confirmed_bookings_only'), value: future, to: route('performance', { month, future: future ? undefined : 'true' }).to },
            ...(comparison.currency !== data.currency ? { value: t('cms.these_years_use_different_currencies_and_cannot_be_compared_on_one_chart') } : {
              chart: comparisonChart({ label: String(year), months: these }, { label: String(comparison.year), months: those }, { locale, current, currency: data.currency, selected: month,
                label: t('cms.monthly_earnings_comparison_value_1_and_value_2', { value_1: String(year), value_2: String(comparison.year) }), previous_label: t('cms.previous_month'), next_label: t('cms.next_month'),
                open: next => visit({ month: next }) }),
              columns: [
                { label: `${monthTitle(month, { month: 'short' })} ${year}`, value: value(these[index]?.total ?? null, data.currency), light: light.accent, dark: dark.accent },
                { label: `${monthTitle(month, { month: 'short' })} ${comparison.year}`, value: value(those[index]?.total ?? null, comparison.currency), light: light.comparison_accent, dark: dark.comparison_accent },
              ] }) }
        })()] : [])],
      groups: [{ id: 'items', label: t(EARNINGS_BY[organization.vertical as OrganizationVertical]), summary: monthTitle(month), empty_label: t('cms.nothing_was_earned_in_value_1', { value_1: monthTitle(month) }) },
        ...data.channel_reservations.some(row => future || row.count > row.upcoming_count) ? [{ id: 'channels', label: t('cms.channel_reservations'), summary: t('cms.arriving_in_value_1', { value_1: monthTitle(month) }) }] : [],
      ],
      rows: [
        // Each offering, its part of the month and its amount, as Airbnb's Earnings by listing.
        ...data.items.map(item => ({ id: `item-${item.title}`, group: 'items', label: item.title, image: item.image_url, image_size: 56, icon: 'i-lucide-package', value_align: 'end' as const, value: money(item.paid, data.currency), ...(item.paid > 0 ? { summary: percent.format(item.paid / earned) } : {}) })),
        ...data.items.length ? [{ id: 'items-note', group: 'items', label: t('cms.includes_paid_earnings_for_the_selected_period'), footnote: true as const }] : [],
        ...data.channel_reservations.map(row => future ? row : { ...row, amount: row.amount - row.upcoming, count: row.count - row.upcoming_count }).filter(row => row.count > 0).map(row => ({ id: `channel-${row.channel}-${row.currency}`, group: 'channels',
          label: t(channelReservationLabelKey(row.channel)), swatch: earningsSourceColor(row.channel),
          value_align: 'end' as const, value: money(row.amount, row.currency), summary: `${new Intl.NumberFormat(locale).format(row.count)} ${t(row.count === 1 ? 'cms.reservation' : 'cms.reservations')}` })),
      ] }
  }

  if (leaf === 'booking-value') {
    const year = Number(query(event, 'year') ?? current.slice(0, 4))
    const data = await view<BookingValueReport>()
    const future = query(event, 'future') === 'true'
    // The offerings listed are the chosen month's, this month of the year until another is chosen.
    const month = query(event, 'month') ?? `${year}-${current.slice(5)}`
    const visible = (row: { month: string }) => future || row.month <= current
    return withHelp({ title: data.title, lead: data.note,
      // Each currency's year as Vue's chart: a month still to come shows only once future bookings are asked for.
      cards: data.reports.map(report => {
        const selected = report.months.find(row => row.month === month)
        return { id: `chart-${report.currency}`, label: `${data.title} · ${report.currency}`, card_style: 'report' as const,
          value: selected && visible(selected) ? money(selected.total_minor, report.currency) : t('cms.future_value_hidden'),
          summary: selected && visible(selected) ? `${monthTitle(month)} · ${selected.bookings} ${data.bookings_label}` : monthTitle(month),
          chart: monthsChart(report.months.map(row => ({ month: row.month, parts: visible(row) ? [{ key: row.month > current ? 'upcoming' : 'paid', amount: row.total_minor }] : null })),
            { locale, current, currency: report.currency, selected: month, label: t('cms.earnings_by_month'), hidden: t('cms.future_value_hidden'), previous_label: t('cms.previous_month'), next_label: t('cms.next_month'),
              open: next => route('booking-value', { year: next.slice(0, 4), month: next, future: future ? 'true' : undefined }) }) }
      }),
      filters: [{ value: 'past', label: data.title, ...route('booking-value', { year: String(year), month }) }, { value: 'future', label: data.future_label, ...route('booking-value', { year: String(year), month, future: 'true' }) }],
      filter_label: data.title, active_filter: future ? 'future' : 'past',
      groups: [{ id: 'years', label: t('cms.year') }, ...data.reports.map(report => ({ id: report.currency, label: `${data.title} · ${report.currency}` }))],
      rows: [
        { id: 'year-back', group: 'years', label: String(year - 1), ...route('booking-value', { year: String(year - 1), future: future ? 'true' : undefined }) },
        { id: 'year-next', group: 'years', label: String(year + 1), ...route('booking-value', { year: String(year + 1), future: future ? 'true' : undefined }) },
        ...(data.unpriced_bookings ? [{ id: 'unpriced', group: 'years', label: data.unpriced_label, value: String(data.unpriced_bookings) }] : []),
        ...data.reports.flatMap(report => report.items.filter(item => item.month === month && visible(item)).map(item => ({
          id: `${report.currency}-${item.product_id}-${item.month}`, group: report.currency, label: item.title, image: item.image_url, eyebrow: monthTitle(item.month), value: money(item.total_minor, report.currency),
        }))),
        ...(data.reports.length ? [] : [{ id: 'empty', label: data.empty_label }]),
      ] })
  }

  if (leaf === 'refunds') {
    const refundsAfter = query(event, 'refunds_after'), disputesAfter = query(event, 'disputes_after')
    type Page<Row> = { rows: Row[]; next_cursor: string | null }
    const [refunds, disputes] = await view<[Page<Refund>, Page<FinancialEntry>]>()
    // Each names the buyer, then what was paid for with its booking's dates, its state in Stripe's words with the day a refund was made, and its amount: negative while the money is the buyer's again.
    const entry = (row: FinancialEntry, group: 'refunds' | 'disputes', words: Record<string, string>, ...dates: string[]): CatalogRow => ({ id: row.id, group, label: row.buyer_name ?? subject(row.title, row),
      ...(row.buyer_name ? { summary: subject(row.title, row), avatar: true, image: row.buyer_image } : {}), lines: [[words[row.status] ? t(words[row.status]!) : row.status.replace(/_/g, ' '), ...dates].join(' · '), ...(readFeeReturns(row.fee_returns_json) ?? []).map(credit => `${t('cms.blawby_payment_fee_returned')} · ${money(credit.amount, credit.currency)}`)],
      value_align: 'end' as const, value: row.amount === null ? t('cms.everything_still_held_for_this_payment') : money(RETURNED[group].includes(row.status) ? -row.amount : row.amount, row.currency),
      // The record the payment paid for, from the subject the refund's own read carries: the booking, or the purchase itself.
      to: paymentTransactionPath(slug, row.payment_id, row.subject_type === 'booking' ? row.subject_id : null) })
    return withHelp({ title: t('cms.refunds_and_disputes'), groups: [{ id: 'refunds', label: t('cms.refunds'), empty_label: t('cms.no_refunds_yet'), empty_illustration: '/images/empty-states/payments.webp' }, { id: 'disputes', label: t('cms.disputes'), empty_label: t('cms.no_disputes'), empty_illustration: '/images/empty-states/payments.webp' }],
      rows: [
        ...refunds.rows.map(row => entry(row, 'refunds', REFUND_STATUS, formatTimestamp(row.created_at, locale, row.payment_timezone, { dateStyle: 'medium' }))),
        ...(refunds.next_cursor ? [{ id: 'refunds-more', group: 'refunds', label: t('cms.show_more'), append: true as const, append_group: 'refunds', ...route('refunds', { refunds_after: refunds.next_cursor, disputes_after: disputesAfter }) }] : []),
        ...disputes.rows.map(row => entry(row, 'disputes', DISPUTE_STATUS)),
        ...(disputes.next_cursor ? [{ id: 'disputes-more', group: 'disputes', label: t('cms.show_more'), append: true as const, append_group: 'disputes', ...route('refunds', { refunds_after: refundsAfter, disputes_after: disputes.next_cursor }) }] : []),
      ] })
  }

  if (leaf === 'refund-approval') {
    const approval = await view<Approval>()
    const [question, button] = APPROVAL[approval.action]
    const purchase = paymentTransactionPath(slug, approval.payment_id, null)
    const transaction = paymentTransactionPath(slug, approval.payment_id, approval.subject_type === 'booking' ? approval.subject_id : null)
    const documents = [...new Set([purchase, transaction].flatMap(path => resolveDashboardLevels(path).map(level => level.documentPath)))]
    return { title: t(approval.action === 'refund' ? 'cms.send_a_refund' : 'cms.approve_refund'), presentation: dashboardPresentation, fields: [], lead: t(question, { value_1: money(approval.amount, approval.currency) }),
      // Who receives the money and what it paid for, as the refunds list names them, before the reason they will read.
      // A declined or cancelled booking refunds every payment it holds money on: each is named by the day it was paid, with what it gets back.
      rows: [...approval.buyer_name ? [{ id: 'recipient', label: t('cms.to'), value: approval.buyer_name, avatar: true as const, avatar_name: approval.buyer_name, image: approval.buyer_image }] : [],
        ...approval.guest_name && approval.guest_name !== approval.buyer_name ? [{ id: 'guest', label: t(organization.vertical === 'service' ? 'cms_metadata.stay.client' : 'cms.guest'), value: approval.guest_name, avatar: true as const, avatar_name: approval.guest_name, image: approval.guest_image_url }] : [],
        { id: 'subject', label: t('cms.for'), value: subject(approval.title, approval.paid_for, approval.action === 'refund' ? paidDays : bookedDays) },
        ...approval.payments.length > 1 ? approval.payments.map(entry => ({ id: `payment-${entry.id}`, label: formatCalendarDate(bookingDay(entry.created_at, approval.paid_for.timezone!), locale, { dateStyle: 'medium' }), value: money(entry.amount, approval.currency) })) : [],
        ...approval.voucher_redeemed ? [{ id: 'redeemed', label: t('gift_vouchers.redeemed'), value: money(approval.voucher_redeemed, approval.currency), lines: [t('gift_vouchers.refund_after_redemption')] }] : [],
        ...approval.note ? [{ id: 'note', label: `“${approval.note}”` }] : [], { id: 'balance', label: t(approval.fee_returns ? 'cms.refund_returns_blawby_fee_on_eligible_payments' : 'cms.the_refund_comes_from_your_stripe_balance_blawby_payments_fees_aren_t') }],
      save_label: t(button), save_destructive: true, cancel_label: t('cms.cancel'), commit: { kind: 'submit_request', path: `/api/dashboard/payments/refund?${new URLSearchParams({ org: slug })}`, method: 'POST', base: { action: 'approve', authorization_id: approval.id }, refresh_documents: documents, return_to: `${base}/refunds` } }
  }

  const { locationId, type, from, through, q, view: period } = transactionsPeriod(event)
  const { after: _page, ...whole } = period
  const data = await view<Omit<TransactionsScreen, 'payments'> & { payments: Array<TransactionsScreen['payments'][number] & { guest_image_url: string | null }> }>()
  const months = Array.from({ length: 12 }, (_, offset) => shiftMonth(current, -offset))
  const filters = { from, through, location_id: locationId, earnings_type: type, q }
  const monthChoices = months.map(month => ({
    value: `${month}-01`,
    label: formatCalendarDate(`${month}-01`, locale, { month: 'long', year: 'numeric' }),
    ...route('transactions', { ...filters, ...monthDays(month) }),
  }))
  const periodChoice = monthChoices.find(choice => choice.to === route('transactions', filters).to)
  const date = (value: string) => formatCalendarDate(value, locale, { dateStyle: 'medium' })
  return { presentation: dashboardPresentation, fields: [], title: t('cms.transactions'),
    filter_search: { label: t('cms.search_by_guest_or_confirmation_code'), close_label: t('cms.close'), value: q ?? '', to: route('transactions', { ...filters, q: undefined }).to },
    filter_menus: [
      { id: 'month', label: t('cms.dates'), value: periodChoice?.value ?? (from || through ? 'range' : ''), choices: [
        { value: '', label: t('cms.last_12_months'), ...route('transactions', { ...filters, from: undefined, through: undefined }) },
        ...(from || through) && !periodChoice ? [{ value: 'range', label: [from && date(from), through && date(through)].filter(Boolean).join(' – '), ...route('transactions', filters) }] : [],
        ...monthChoices,
      ] },
      ...(data.locations.length > 1 ? [{ id: 'location', label: t('cms.location'), value: locationId ?? '', choices: [
        { value: '', label: t('cms.all_locations'), ...route('transactions', { ...filters, location_id: undefined }) },
        ...data.locations.map(location => ({ value: location.id, label: location.title, ...route('transactions', { ...filters, location_id: location.id }) })),
      ] }] : []),
      { id: 'type', label: t('cms.type'), value: type ?? '', choices: [
        { value: '', label: t('cms.all_earnings_types'), ...route('transactions', { ...filters, earnings_type: undefined }) },
        { value: 'paid', label: t('cms.paid'), ...route('transactions', { ...filters, earnings_type: 'paid' }) },
        { value: 'refunded', label: t('cms.refunded'), ...route('transactions', { ...filters, earnings_type: 'refunded' }) },
      ] },
    ],
    empty_group: 'transactions', empty_title: t('cms.no_transactions_in_this_period'), empty_illustration: '/images/empty-states/payments.webp',
    groups: ['transactions', 'more'].map(id => ({ id, label: '' })),
    rows: [
      // As Airbnb's Paid: the day, then in one line what happened and whose booking it was, as the payment's own page names them, and what the business receives of it at the end, as the payment's own page totals it.
      ...data.payments.map(row => ({ id: row.id, group: 'transactions', label: row.day.startsWith(current.slice(0, 4)) ? shortDate(row.day) : date(row.day), label_lines: 1, summary_lines: 1, value_align: 'end' as const,
        summary: [row.kind === 'payment' && row.refunded_amount ? t('cms.refunded_value_1', { value_1: money(row.refunded_amount, row.currency) }) : transactionStateLabel(row, locale), row.guest_name].filter(Boolean).join(' · '),
        ...(row.guest_name ? { avatar: true as const, avatar_name: row.guest_name, ...(row.guest_image_url ? { image: row.guest_image_url } : {}) } : {}), value: money(row.net_amount, row.currency), to: row.to })),
      // The next page is appended under these rows in place; the totals and the export are the whole period's.
      ...(data.next_cursor ? [{ id: 'more', group: 'more', label: t('cms.show_more'), append: true as const, append_group: 'transactions', ...route('transactions', { ...filters, after: data.next_cursor }) }] : []),
    ],
    // Kept at the foot of the list, as Airbnb's: what the whole period's lines add up to in each currency, and the export of every line.
    ...(data.payments.length ? { footer_action: { id: 'export', label: t('cms.export_csv'), lines: data.totals.map(total => { const kept = money(total.net, total.currency); return kept.includes(total.currency) ? kept : `${kept} ${total.currency}` }), action: { kind: 'download' as const, label: t('cms.export_csv'), filename: `transactions-${slug}-${from ?? 'last-12-months'}.csv`,
      path: '/api/dashboard/payments?' + new URLSearchParams({ ...whole, view: 'transactions_export', org: slug }) } } } : {}) }
}

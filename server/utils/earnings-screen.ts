import { readFeeReturns } from '~/server/domain/payments/fee-treatment'
import { resolveDashboardLevels } from '~/shared/dashboard-route'
import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { applicationLocale } from '~/server/utils/localization'
import { comparisonChart, earningsChart, earningsSourceColor, monthsChart } from '~/server/utils/earnings-chart'
import { paymentsHelp, stripeDashboardRow } from '~/server/utils/payments-screen'
import { prepareDashboardBookingValue, prepareDashboardEarnings, prepareDashboardRefunds, prepareDashboardTransactions, prepareRefundAuthorization } from '~/server/utils/dashboard-earnings'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { earningsScreenEndpoint, type CatalogRow, type CatalogScreenDocument, type EarningsLeaf } from '~/shared/catalog-screen'
import { channelReservationLabelKey, earningsParts, shownEarnings, transactionStateLabel, type BookingValueReport, type EarningsOverview, type EarningsMonth, type EarningsPerformance, type PaidFor, type TransactionsScreen } from '~/shared/earnings-display'
import { paymentMoney, paymentStateLabel, paymentTransactionPath } from '~/shared/payment-display'
import { platformText } from '~/shared/platform-locales'
import { addLocalDays, formatCalendarDate, formatCalendarRange, isValidCalendarDate } from '~/utils/timezone'
import { bookingDay } from '~/server/domain/requests'
import { unpaidBookings, unpaidQuery, type UnpaidRow } from '~/server/domain/unpaid'
import { businessMonth } from '~/server/domain/payments/earnings'
import type { StayChannel } from '~/shared/stay-channels'
import type { UnpaidBooking } from '~/shared/unpaid'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { bookingConversationOrRecordPath } from '~/shared/messages-contract'

export const EARNINGS_LEAVES: readonly EarningsLeaf[] = ['index', 'performance', 'booking-value', 'refunds', 'refund-approval', 'transactions']

type Refund = { fee_returns_json?: string | null; id: string; payment_id: string; amount: number | null; currency: string; status: string; subject_type: string; subject_id: string | null
  title: string; buyer_name: string | null; created_at?: string; business_timezone: string } & PaidFor
type Approval = { subject_type: string; subject_id: string | null; id: string; action: 'refund' | 'reject_booking' | 'cancel_booking'; amount: number; note: string | null; currency: string; payment_id: string
  title: string; buyer_name: string | null; paid_for: PaidFor
  fee_returns: boolean; payments: Array<{ id: string; amount: number; created_at: string }> }

const REFUND_STATUS: Record<string, string> = { succeeded: 'cms.refunded', pending: 'cms.pending', queued: 'cms.requested', creating: 'cms.requested', requires_action: 'cms.needs_attention', failed: 'cms.failed', canceled: 'cms.canceled' }
/** The refunds whose money has left the balance for the buyer (Stripe deducts a pending refund at once), and the disputes whose funds Stripe has withdrawn and not returned: these read as negative amounts. */
const RETURNED: Record<'refunds' | 'disputes', readonly string[]> = { refunds: ['succeeded', 'pending'], disputes: ['needs_response', 'under_review', 'lost'] }
export const DISPUTE_STATUS: Record<string, string> = { needs_response: 'cms.needs_a_response', warning_needs_response: 'cms.needs_a_response', under_review: 'cms.under_review', warning_under_review: 'cms.under_review', won: 'cms.won', lost: 'cms.lost', warning_closed: 'cms.closed', charge_refunded: 'cms.refunded' }
const APPROVAL: Record<Approval['action'], [string, string]> = {
  refund: ['cms.send_a_refund_of_value_1', 'cms.approve_and_send_refund'],
  reject_booking: ['cms.decline_the_booking_and_refund_value_1', 'cms.approve_decline_and_full_refund'],
  cancel_booking: ['cms.cancel_the_booking_and_refund_value_1', 'cms.approve_cancellation_and_full_refund'],
}
const shiftMonth = (month: string, by: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7)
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
    const owed = leaf === 'index' ? [unpaidQuery({ sql: `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ settings: ['update'] }))} THEN ${BATCH_VIEWER.organization} END` })] : []
    return { slug, statements: [...plan.queries, ...owed], read: async resources => {
      const performance = await plan.read({ ...resources, rows: resources.rows.slice(0, plan.queries.length) })
      const toCollect = owed.length ? unpaidBookings(resources.rows.at(-1)!.results as UnpaidRow[], now) : []
      return readEarningsScreen(event, slug, leaf, async () => leaf === 'index' ? { presentation: dashboardPresentation, month: performance.month, performance, payouts: null } satisfies EarningsOverview : performance, now, businessMonth(now, resources.organization.timezone), resources.organization.vertical === 'agency', toCollect)
    } }
  }
  if (leaf === 'booking-value') {
    const plan = prepareDashboardBookingValue({ year: query(event, 'year') }, locale, now)
    return { slug, statements: plan.queries, read: async resources => { const report = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => report, now, businessMonth(now, resources.organization.timezone)) } }
  }
  if (leaf === 'refunds') {
    const plan = prepareDashboardRefunds({ refunds: query(event, 'refunds_after'), disputes: query(event, 'disputes_after') })
    return { slug, statements: plan.queries, read: async resources => { const pages = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => pages, now, businessMonth(now, resources.organization.timezone)) } }
  }
  if (leaf === 'refund-approval') {
    const id = query(event, 'id')
    if (!id) return refused(slug, new HTTPError({ statusCode: 400, message: platformText(applicationLocale(event), 'cms.refund_authorization_id_is_required') }))
    const plan = prepareRefundAuthorization(id)
    return { slug, statements: plan.queries, read: async resources => { const approval = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => approval, now, businessMonth(now, resources.organization.timezone)) } }
  }
  let period: ReturnType<typeof transactionsPeriod>
  let plan: ReturnType<typeof prepareDashboardTransactions>
  try {
    period = transactionsPeriod(event)
    plan = prepareDashboardTransactions(event, period.view)
  } catch (error) { return refused(slug, error) }
  return { slug, statements: plan.queries, read: async resources => { const page = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => page, now, businessMonth(now, resources.organization.timezone)) } }
}

/** A screen whose query is refused answers in its own pane, not in the page around it. */
const refused = (slug: string, error: unknown): MemberPane<CatalogScreenDocument> => ({ slug, statements: [], read: async () => { throw error } })

/** The period, place and kind the transactions screen shows, from its query: the business's days `from` through `through`, its last 12 months unless they are chosen. */
function transactionsPeriod(event: H3Event) {
  const locationId = query(event, 'location_id'), type = query(event, 'earnings_type'), after = query(event, 'after')
  const from = query(event, 'from'), through = query(event, 'through')
  if (from !== undefined && !isValidCalendarDate(from) || through !== undefined && !isValidCalendarDate(through) || from && through && from > through) throw new HTTPError({ statusCode: 400, message: platformText(applicationLocale(event), 'cms.choose_a_valid_period') })
  const view = Object.fromEntries(Object.entries({ view: 'transactions', from, through, location_id: locationId, earnings_type: type, after }).filter(entry => entry[1] !== undefined)) as Record<string, string>
  return { locationId, type, from, through, view }
}

/** The days a booking runs, in its own clock: a boundary is a calendar date or an instant, as the booking stores it. */
export function bookedDays(row: PaidFor, locale: string): string | null {
  if (!row.booked_from || !row.timezone) return null
  const first = bookingDay(row.booked_from, row.timezone)
  return formatCalendarRange(first, row.booked_until ? bookingDay(row.booked_until, row.timezone) : first, locale)
}
/** The days a payment is for: its month of a stay paid monthly, first to last night, or the whole booking. */
export const paidDays = (row: PaidFor, locale: string) => row.period_start && row.period_end
  ? formatCalendarRange(row.period_start, addLocalDays(row.period_end, -1), locale) : bookedDays(row, locale)

/** `views` answers the screen's one view, from the rows its pane read in the page's batch. */
/** `current` is the business's month now, in its own clock. */
async function readEarningsScreen(event: H3Event, slug: string, leaf: EarningsLeaf, views: () => Promise<unknown>, now: Date, current: string, agency = false, toCollect: UnpaidBooking[] = []): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  const money = (amount: number, currency: string) => paymentMoney(amount, currency.toUpperCase(), locale)
  const chartTable = (amountLabel: string) => ({
    show_chart: t('cms.show_chart'), show_table: t('cms.show_table'), period_label: t('cms.month'), amount_label: amountLabel,
  })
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
  const sourceKey = (key: string) => key === 'captured_amount' ? 'paid' : key.replace(/^channel_/, '')
  const shortDate = (day: string) => formatCalendarDate(day, locale, { month: 'short', day: 'numeric' })
  /** As Stripe's Payments list: a payment's figure is what the buyer paid, and its state says Refunded, or Partially refunded and by how much. */
  const paymentState = (row: { captured_amount: number; refunded_amount: number; currency: string }, otherwise: string) => row.captured_amount > 0 && row.refunded_amount >= row.captured_amount ? t('cms.refunded')
    : row.refunded_amount > 0 ? t('cms.partially_refunded_value_1', { value_1: money(row.refunded_amount, row.currency) }) : otherwise
  /** What was paid for: the home the guest is at now, or what was bought, and the days the payment is for. */
  const subject = (title: string, paid: PaidFor, days = paidDays) => [paid.booked_name ?? title, days(paid, locale)].filter(Boolean).join(' · ')

  if (leaf === 'index') {
    const { performance, month } = await view<EarningsOverview>()
    const selected = performance.months.find(row => row.month === month)!
    // The landing has no future earnings choice: it shows the month as Performance does without it, the money that has arrived, and a month still to come as not reported.
    const shown = shownEarnings(selected, current)
    return withHelp({ title: t('cms.earnings'),
      cards: [{ id: 'performance', label: t('cms.performance'), value: shown === null ? t('cms.not_yet_reported') : money(shown, performance.currency), summary: t('cms.total_for_value_1_value_2', { value_1: monthTitle(month, { month: 'long' }), value_2: performance.currency }),
        // Vue's month surface: the chosen month's one bar, each source it holds named beside its amount, and a button to the year.
        card_style: 'summary', ...(earningsParts(selected).length ? { chart: earningsChart([selected], 144) } : {}), open_label: t('cms.view_all_details'), ...route('performance'),
        columns: performance.breakdown.filter(row => row.key !== 'net').map(row => ({ label: row.label, value: shown === null ? t('cms.not_yet_reported') : row.display, ...earningsSourceColor(sourceKey(row.key)) })) }],
      // Under the month: the payments still to collect, a few and Show all, then what came in, payouts (Stripe's) and the reports. With nothing owed, or for someone who may not see who owes, the group is absent.
      groups: [...toCollect.length ? [{ id: 'to-collect', label: t('cms.payments_to_collect') }] : [], { id: 'activity', label: t('cms.payments_and_refunds'), empty_label: t('cms.no_payments_recorded') },
        { id: 'payouts', label: '' }, { id: 'reports', label: t('cms.reports') }],
      rows: [
        ...toCollect.slice(0, 3).map(row => ({ id: `to-collect-${row.booking_id}`, group: 'to-collect', label: row.guest_name ?? t('cms.no_name_recorded'), icon: 'i-lucide-calendar-clock', image_size: 48,
          summary: `${row.product_name} · ${t('cms.value_1_since_value_2', { value_1: row.items.map(item => item.label).join(', '), value_2: formatCalendarDate(row.owed_since, locale, { month: 'short', day: 'numeric' }) })}`,
          value_align: 'end' as const, value: money(row.owed_minor, row.currency), to: bookingConversationOrRecordPath(slug, row.booking_id, row.conversation_id) })),
        ...toCollect.length > 3 ? [{ id: 'to-collect-all', group: 'to-collect', label: t('cms.show_all'), to: `/dashboard/${encodeURIComponent(slug)}/payments/unpaid` }] : [],
        // Who paid first, then what for and when; the figure is what they paid, with its state under it.
        ...performance.recent_payments.map(row => ({ id: row.id, group: 'activity', label: row.buyer_name ?? subject(row.title, row.paid_for),
          ...(row.buyer_name ? { summary: subject(row.title, row.paid_for) } : {}), lines: [shortDate(row.day)],
          image: row.image_url, image_size: 48, icon: 'i-lucide-receipt', value_align: 'end' as const,
          value: money(row.captured_amount, row.currency), value_detail: paymentState(row, paymentStateLabel(row, locale)), to: paymentTransactionPath(slug, row.id, row.booking_id) })),
        ...(performance.payouts_connected ? [{ ...stripeDashboardRow(locale, slug), group: 'payouts' }]
          : performance.payouts_connected === false ? [{ id: 'payments', group: 'payouts', label: t('cms.payouts'), summary: t('cms.add_a_payout_method_with_stripe_to_receive_your_earnings'), icon: 'i-lucide-credit-card', to: `/dashboard/${encodeURIComponent(slug)}/payments` }] : []),
        ...agency ? [] : [{ id: 'booking-value', group: 'reports', label: performance.booking_value_title, ...route('booking-value') }],
        { id: 'transactions', group: 'reports', label: t('cms.transactions'), ...route('transactions') },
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
    const label = (key: string) => key === 'paid' ? t('cms.paid') : t(channelReservationLabelKey(key as StayChannel))
    const sources = (row: EarningsMonth) => [{ key: 'paid', amount: row.paid - row.refunded }, ...earningsParts(row, future).filter(part => part.key !== 'paid')].map(part => ({ ...part, label: label(part.key) }))
    const value = (amount: number | null, currency: string) => amount === null ? t('cms.not_yet_reported') : money(amount, currency)
    const visit = (params: Record<string, string | undefined>) => route('performance', { ...params, future: future ? 'true' : undefined })
    // An offering that gave back more than it took is no part of what the month earned.
    const earned = data.items.reduce((sum, item) => sum + Math.max(item.paid, 0), 0)
    const share = (paid: number) => Math.round((paid / earned) * 1000) / 10
    return withHelp({ title: t('cms.performance'), lead: t('cms.monthly_view_value_1', { value_1: year }),
      cards: [{ id: 'year', label: t('cms.earnings_by_month'), card_style: 'report',
        chart: monthsChart(data.months.map(row => ({ month: row.month, parts: later(row) ? null : earningsParts(row, future), ...(later(row) ? {} : { total: shown(row)! }) })), { locale, current, currency: data.currency, selected: month, label: t('cms.earnings_by_month'), hidden: t('cms.future_value_hidden'), previous_label: t('cms.previous_month'), next_label: t('cms.next_month'),
          table: chartTable(t('cms.total')), open: next => visit({ month: next, year: String(year) }) }) },
        // The month by source, each led by its colour in the bars, then what is still to come and the total; the paid part opens into its breakdown.
        { id: 'selected-month', label: monthTitle(month), card_style: 'report', columns: [
          ...sources(selected).map(source => ({ label: source.label, value: value(later(selected) ? null : source.amount, data.currency), ...earningsSourceColor(source.key) })),
          ...(future ? [{ label: t('cms.upcoming'), value: money(selected.upcoming, data.currency) }] : []),
          { label: t('cms.total'), value: value(shown(selected), data.currency), total: true as const }],
          details: { label: t('cms.paid_breakdown'), rows: [{ label: t('cms.gross_earnings'), value: money(selected.paid, data.currency) }, { label: t('cms.adjustments'), value: money(-selected.refunded, data.currency) },
            { label: t('cms.total_paid'), value: money(selected.paid - selected.refunded, data.currency), total: true as const }, { label: t('cms.tax_included_in_gross'), value: money(data.tax, data.currency) }] } },
        // Vue's earnings comparison: the two years as lines over the months, and the chosen month's amount for each, or "Not yet reported" for one still to come.
        ...(data.comparison ? [(() => {
          const comparison = data.comparison!
          const index = data.months.findIndex(row => row.month === month)
          const { light, dark } = dashboardPresentation
          const these = data.months.map(row => ({ month: row.month, total: shown(row) })), those = comparison.months.map(row => ({ month: row.month, total: shown(row) }))
          return { id: 'comparison', label: t('cms.earnings_comparison'), summary: t('cms.value_1_vs_value_2', { value_1: String(year), value_2: String(comparison.year) }), card_style: 'report' as const, switch_link: { label: t('cms.display_future_earnings'), value: future, to: route('performance', { month, year: String(year), future: future ? undefined : 'true' }).to },
            ...(comparison.currency !== data.currency ? { value: t('cms.these_years_use_different_currencies_and_cannot_be_compared_on_one_chart') } : {
              chart: comparisonChart({ label: String(year), months: these }, { label: String(comparison.year), months: those }, { locale, current, currency: data.currency, selected: month,
                label: t('cms.monthly_earnings_comparison_value_1_and_value_2', { value_1: String(year), value_2: String(comparison.year) }), previous_label: t('cms.previous_month'), next_label: t('cms.next_month'),
                open: next => visit({ month: next, year: String(year) }) }),
              columns: [
                { label: `${monthTitle(month, { month: 'short' })} ${year}`, value: value(these[index]?.total ?? null, data.currency), light: light.accent, dark: dark.accent },
                { label: `${monthTitle(month, { month: 'short' })} ${comparison.year}`, value: value(those[index]?.total ?? null, comparison.currency), light: light.comparison_accent, dark: dark.comparison_accent },
              ] }) }
        })()] : [])],
      groups: [{ id: 'months', label: '' }, { id: 'month', label: monthTitle(month) }, { id: 'stats', label: t('cms.performance_stats') },
        { id: 'items', label: t('cms.direct_payments_by_offering'), empty_label: t('cms.nothing_was_earned_in_value_1', { value_1: monthTitle(month) }) },
        ...data.channel_reservations.some(row => future || row.count > row.upcoming_count) ? [{ id: 'channels', label: t('cms.channel_reservations') }] : [],
      ],
      rows: [
        ...(year > 2000 ? [{ id: 'year-back', group: 'months', label: String(year - 1), ...visit({ month: `${year - 1}-${month.slice(5)}`, year: String(year - 1) }) }] : []),
        ...(year < Number(current.slice(0, 4)) ? [{ id: 'year-next', group: 'months', label: String(year + 1), ...visit({ month: `${year + 1}-${month.slice(5)}`, year: String(year + 1) }) }] : []),
        { id: 'month-transactions', group: 'month', label: t('cms.transactions'), ...route('transactions', monthDays(month)) },
        ...data.statistics.map(row => ({ id: `stat-${row.key}`, group: 'stats', label: row.label, value: row.display })),
        // Each offering's part of the month, in words at the row's end and as a bar under its amount, as Vue's.
        ...data.items.map(item => ({ id: `item-${item.title}`, group: 'items', label: item.title, image: item.image_url, value: money(item.paid, data.currency), ...(item.paid > 0 ? { value_detail: `${share(item.paid)}%`, share: share(item.paid) } : {}) })),
        ...data.channel_reservations.map(row => future ? row : { ...row, amount: row.amount - row.upcoming, count: row.count - row.upcoming_count }).filter(row => row.count > 0).map(row => ({ id: `channel-${row.channel}-${row.currency}`, group: 'channels',
          label: t(channelReservationLabelKey(row.channel)), swatch: earningsSourceColor(row.channel),
          value: money(row.amount, row.currency), summary: `${new Intl.NumberFormat(locale).format(row.count)} ${t(row.count === 1 ? 'cms.reservation' : 'cms.reservations')}` })),
      ] })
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
          chart: monthsChart(report.months.map(row => ({ month: row.month, parts: visible(row) ? [{ key: 'paid', amount: row.total_minor }] : null,
            summary: `${row.bookings} ${data.bookings_label}` })),
            { locale, current, currency: report.currency, selected: month, label: t('cms.earnings_by_month'), hidden: t('cms.future_value_hidden'), previous_label: t('cms.previous_month'), next_label: t('cms.next_month'),
              table: chartTable(t('cms.booking_value')), open: next => route('booking-value', { year: String(year), month: next, future: future ? 'true' : undefined }) }) }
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
    type Page = { rows: Refund[]; next_cursor: string | null }
    const [refunds, disputes] = await view<[Page, Page]>()
    // Each names the buyer, then what was paid for with its booking's dates, its state in Stripe's words with the day a refund was made, and its amount: negative while the money is the buyer's again.
    const entry = (row: Refund, group: 'refunds' | 'disputes', words: Record<string, string>): CatalogRow => ({ id: row.id, group, label: row.buyer_name ?? subject(row.title, row),
      ...(row.buyer_name ? { summary: subject(row.title, row) } : {}), lines: [[words[row.status] ? t(words[row.status]!) : row.status.replace(/_/g, ' '), ...row.created_at ? [formatCalendarDate(bookingDay(row.created_at, row.business_timezone), locale, { dateStyle: 'medium' })] : []].join(' · '), ...(readFeeReturns(row.fee_returns_json) ?? []).map(credit => `${t('cms.blawby_payment_fee_returned')} · ${money(credit.amount, credit.currency)}`)],
      value_align: 'end' as const, value: row.amount === null ? t('cms.everything_still_held_for_this_payment') : money(RETURNED[group].includes(row.status) ? -row.amount : row.amount, row.currency),
      // The record the payment paid for, from the subject the refund's own read carries: the booking, or the purchase itself.
      to: paymentTransactionPath(slug, row.payment_id, row.subject_type === 'booking' ? row.subject_id : null) })
    return withHelp({ title: t('cms.refunds_and_disputes'), groups: [{ id: 'refunds', label: t('cms.refunds'), empty_label: t('cms.no_refunds_yet'), empty_illustration: '/images/empty-states/payments.webp' }, { id: 'disputes', label: t('cms.disputes'), empty_label: t('cms.no_disputes'), empty_illustration: '/images/empty-states/payments.webp' }],
      rows: [
        ...refunds.rows.map(row => entry(row, 'refunds', REFUND_STATUS)),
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
    return { title: t('cms.approve_refund'), presentation: dashboardPresentation, fields: [], lead: t(question, { value_1: money(approval.amount, approval.currency) }),
      // Who receives the money and what it paid for, as the refunds list names them, before the reason they will read.
      // A declined or cancelled booking refunds every payment it holds money on: each is named by the day it was paid, with what it gets back.
      rows: [...approval.buyer_name ? [{ id: 'recipient', label: t('cms.to'), value: approval.buyer_name }] : [], { id: 'subject', label: t('cms.for'), value: subject(approval.title, approval.paid_for, approval.action === 'refund' ? paidDays : bookedDays) },
        ...approval.payments.length > 1 ? approval.payments.map(entry => ({ id: `payment-${entry.id}`, label: formatCalendarDate(bookingDay(entry.created_at, approval.paid_for.timezone!), locale, { dateStyle: 'medium' }), value: money(entry.amount, approval.currency) })) : [],
        ...approval.note ? [{ id: 'note', label: `“${approval.note}”` }] : [], { id: 'balance', label: t(approval.fee_returns ? 'cms.refund_returns_blawby_fee_on_eligible_payments' : 'cms.the_refund_comes_from_your_stripe_balance_blawby_payments_fees_aren_t') }],
      save_label: t(button), save_destructive: true, cancel_label: t('cms.cancel'), commit: { kind: 'submit_request', path: `/api/dashboard/payments/refund?${new URLSearchParams({ org: slug })}`, method: 'POST', base: { action: 'approve', authorization_id: approval.id }, refresh_documents: documents, return_to: `${base}/refunds` } }
  }

  const { locationId, type, from, through, view: period } = transactionsPeriod(event)
  const { after: _page, ...whole } = period
  const data = await view<TransactionsScreen>()
  const months = Array.from({ length: 12 }, (_, offset) => shiftMonth(current, -offset))
  const filters = { from, through, location_id: locationId, earnings_type: type }
  const monthChoices = months.map(month => ({
    value: `${month}-01`,
    label: formatCalendarDate(`${month}-01`, locale, { month: 'long', year: 'numeric' }),
    ...route('transactions', { ...filters, ...monthDays(month) }),
  }))
  const periodChoice = monthChoices.find(choice => choice.to === route('transactions', filters).to)
  const date = (value: string) => formatCalendarDate(value, locale, { dateStyle: 'medium' })
  return withHelp({ title: t('cms.transactions'),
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
    // The list, its Show more, the whole period's total per currency, then the export of every line.
    groups: [{ id: 'transactions', label: t('cms.transactions') }, { id: 'more', label: '' }, { id: 'total', label: t('cms.total') }, { id: 'export', label: '' }],
    rows: [
      // The buyer first, then what was paid for with its dates, then the state and the day it was paid; the figure is what the buyer paid.
      ...data.payments.map(row => ({ id: row.id, group: 'transactions', image: row.image_url, image_size: 48, icon: 'i-lucide-receipt', value_align: 'end' as const,
        label: row.buyer_name ?? subject(row.title, row.paid_for), ...(row.buyer_name ? { summary: subject(row.title, row.paid_for) } : {}),
        // A recorded entry is what the host recorded, signed; a card payment is what the buyer paid, with what went back as its state.
        lines: [`${row.kind === 'offline' ? transactionStateLabel(row, locale) : paymentState(row, transactionStateLabel(row, locale))} · ${shortDate(row.day)}`,
          ...(row.capture_balance ? [
            `${t('cms.payment_fees_deducted')} · ${money(row.capture_balance.deducted_fee_amount, row.capture_balance.currency)}`,
            `${t('cms.payment_net_credited')} · ${money(row.capture_balance.net, row.capture_balance.currency)}`,
          ] : []),
          ...(row.separately_billed_costs?.map(cost => `${t('cms.processing_fees_billed_separately')} · ${money(cost.amount, cost.currency)}`) ?? []),
          ...(row.fee_credits?.map(credit => `${t('cms.blawby_payment_fee_returned')} · ${money(credit.amount, credit.currency)}`) ?? []),
        ],
        value: money(row.kind === 'offline' ? row.captured_amount - row.refunded_amount : row.captured_amount, row.currency), value_detail: row.currency, to: row.to })),
      // The next page is appended under these rows in place; the totals and the export are the whole period's.
      ...(data.next_cursor ? [{ id: 'more', group: 'more', label: t('cms.show_more'), append: true as const, append_group: 'transactions', ...route('transactions', { ...filters, after: data.next_cursor }) }] : []),
      // How the rows become the total, per currency: what was paid, what went back, and the net between them.
      ...data.totals.flatMap(total => [
        { id: `paid-${total.currency}`, group: 'total', label: t('cms.paid'), value_align: 'end' as const, value: money(total.paid, total.currency), value_detail: total.currency },
        { id: `refunded-${total.currency}`, group: 'total', label: t('cms.refunded'), value_align: 'end' as const, value: money(-total.refunded, total.currency), value_detail: total.currency },
        { id: `total-${total.currency}`, group: 'total', label: t('cms.net_before_payment_fees'), value_align: 'end' as const, value: money(total.net, total.currency), value_detail: total.currency }]),
      ...(data.payments.length ? [{ id: 'export', group: 'export', label: t('cms.export_csv'), action: { kind: 'download' as const, label: t('cms.export_csv'), filename: `transactions-${slug}-${from ?? 'last-12-months'}.csv`,
        path: '/api/dashboard/payments?' + new URLSearchParams({ ...whole, view: 'transactions_export', org: slug }) } }] : []),
    ] })
}

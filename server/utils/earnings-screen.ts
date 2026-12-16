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
import { channelReservationLabelKey, earningsParts, type BookingValueReport, type EarningsOverview, type EarningsPerformance, type TransactionRow, type TransactionsScreen } from '~/shared/earnings-display'
import { paymentMoney, paymentStateLabel, paymentTransactionPath } from '~/shared/payment-display'
import { platformText } from '~/shared/platform-locales'
import { formatCalendarDate, formatTimestamp } from '~/utils/timezone'
import { bookingDues, unpaidBookings, unpaidQuery, type UnpaidRow } from '~/server/domain/unpaid'
import type { UnpaidBooking } from '~/shared/unpaid'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { bookingConversationOrRecordPath } from '~/shared/messages-contract'

export const EARNINGS_LEAVES: readonly EarningsLeaf[] = ['index', 'performance', 'booking-value', 'refunds', 'refund-approval', 'transactions']

type Refund = { id: string; payment_id: string; amount: number; currency: string; status: string; subject_type: string; subject_id: string | null }
type Approval = { subject_type: string; subject_id: string | null; id: string; action: 'refund' | 'reject_booking' | 'cancel_booking'; amount: number; note: string | null; currency: string; payment_id: string }

const REFUND_STATUS: Record<string, string> = { succeeded: 'cms.refunded', pending: 'cms.on_its_way', queued: 'cms.requested', creating: 'cms.requested', requires_action: 'cms.needs_attention', failed: 'cms.failed', canceled: 'cms.cancelled' }
export const DISPUTE_STATUS: Record<string, string> = { needs_response: 'cms.needs_a_response', warning_needs_response: 'cms.needs_a_response', under_review: 'cms.under_review', warning_under_review: 'cms.under_review', won: 'cms.won', lost: 'cms.lost', warning_closed: 'cms.closed', charge_refunded: 'cms.refunded' }
const APPROVAL: Record<Approval['action'], [string, string]> = {
  refund: ['cms.send_a_refund_of_value_1', 'cms.approve_and_send_refund'],
  reject_booking: ['cms.decline_the_booking_and_refund_value_1', 'cms.approve_decline_and_full_refund'],
  cancel_booking: ['cms.cancel_the_booking_and_refund_value_1', 'cms.approve_cancellation_and_full_refund'],
}
const monthKey = (date: Date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
const query = (event: H3Event, key: string) => { const value = getQuery(event)[key]; return typeof value === 'string' && value ? value : undefined }

/** Money in and refunds out, from the payments D1 holds, in the words and order of one server document per screen. Payouts are Stripe's, opened in its Express Dashboard. */
/** The leaves whose numbers are stored statements alone, read in the screen's batch: the month's summary, the year's performance and booking value. */
export function earningsScreenPane(event: H3Event, slug: string, leaf: EarningsLeaf): MemberPane<CatalogScreenDocument> {
  // One clock for the period the batch reads and the screen draws.
  const now = new Date()
  const locale = applicationLocale(event)
  if (leaf === 'index' || leaf === 'performance') {
    const month = query(event, 'month') ?? monthKey(now)
    const year = Number(month.slice(0, 4))
    const plan = prepareDashboardEarnings({ month, year: String(year), ...(leaf === 'performance' && year > 2000 ? { comparison: 'previous_year' } : {}) }, locale)
    // Earnings leads with the payments still to collect: the balances its reservations owe, read in the same batch for the people who see who owes.
    const owed = [unpaidQuery({ sql: `CASE WHEN ${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ payments: ['read'] }))} THEN ${BATCH_VIEWER.organization} END` })]
    const from = `${year - 1}-01-01T00:00:00.000Z`, through = `${year + 1}-01-01T00:00:00.000Z`
    const costs = { query: `SELECT month, currency, SUM(fees) AS fees, SUM(tax) AS tax FROM (
      SELECT substr(c.incurred_at, 1, 7) AS month, upper(c.currency) AS currency, c.amount AS fees, 0 AS tax FROM payment_cost_snapshots c WHERE c.organization_id = ${BATCH_VIEWER.organization} AND c.incurred_at >= ? AND c.incurred_at < ?
      UNION ALL SELECT substr(p.created_at, 1, 7), upper(p.currency), 0, p.tax_amount FROM payments p WHERE p.organization_id = ${BATCH_VIEWER.organization} AND p.captured_amount > 0 AND p.created_at >= ? AND p.created_at < ?
    ) GROUP BY month, currency`, params: [from, through, from, through] }
    return { slug, statements: [...plan.queries, ...owed, ...(leaf === 'performance' ? [costs] : [])], read: async resources => {
      const performance = await plan.read({ ...resources, rows: resources.rows.slice(0, plan.queries.length) })
      const toCollect = owed.length ? unpaidBookings(resources.rows[plan.queries.length]!.results as UnpaidRow[], now) : []
      return readEarningsScreen(event, slug, leaf, async () => leaf === 'index' ? { presentation: dashboardPresentation, month, performance, payouts: null } satisfies EarningsOverview : performance, now, resources.organization.vertical === 'agency', toCollect, leaf === 'performance' ? { bookings: resources.rows[plan.queries.length]!.results as UnpaidRow[], costs: resources.rows.at(-1)!.results as Array<{ month: string; currency: string; fees: number; tax: number }> } : undefined)
    } }
  }
  if (leaf === 'booking-value') {
    const plan = prepareDashboardBookingValue({ year: query(event, 'year') ?? now.getUTCFullYear() }, locale)
    return { slug, statements: plan.queries, read: async resources => { const report = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => report, now) } }
  }
  if (leaf === 'refunds') {
    const plan = prepareDashboardRefunds({ refunds: query(event, 'refunds_after'), disputes: query(event, 'disputes_after') })
    return { slug, statements: plan.queries, read: async resources => { const pages = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => pages, now) } }
  }
  if (leaf === 'refund-approval') {
    const id = query(event, 'id')
    if (!id) return refused(slug, new HTTPError({ statusCode: 400, message: platformText(applicationLocale(event), 'cms.refund_authorization_id_is_required') }))
    const plan = prepareRefundAuthorization(id)
    return { slug, statements: plan.queries, read: async resources => { const approval = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => approval, now) } }
  }
  let period: ReturnType<typeof transactionsPeriod>
  let plan: ReturnType<typeof prepareDashboardTransactions>
  try {
    period = transactionsPeriod(event, now)
    plan = prepareDashboardTransactions(event, period.view)
  } catch (error) { return refused(slug, error) }
  return { slug, statements: plan.queries, read: async resources => { const page = await plan.read(resources); return readEarningsScreen(event, slug, leaf, async () => page, now) } }
}

/** A screen whose query is refused answers in its own pane, not in the page around it. */
const refused = (slug: string, error: unknown): MemberPane<CatalogScreenDocument> => ({ slug, statements: [], read: async () => { throw error } })

/** The period, place and kind the transactions screen shows, from its query: the last 12 months unless a month is chosen. */
function transactionsPeriod(event: H3Event, now: Date) {
  const locationId = query(event, 'location_id'), type = query(event, 'earnings_type'), after = query(event, 'after')
  const months = Array.from({ length: 12 }, (_, offset) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1)))
  const from = query(event, 'from'), through = query(event, 'through')
  const start = from ? new Date(`${from}T00:00:00.000Z`) : months.at(-1)!
  const end = through ? new Date(`${through}T00:00:00.000Z`) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end) throw new HTTPError({ statusCode: 400, message: platformText(applicationLocale(event), 'cms.choose_a_valid_period') })
  end.setUTCDate(end.getUTCDate() + 1)
  const view = Object.fromEntries(Object.entries({ view: 'transactions', from: start.toISOString(), to: end.toISOString(), location_id: locationId, earnings_type: type, after }).filter(entry => entry[1] !== undefined)) as Record<string, string>
  return { locationId, type, months, from, through, view }
}

/** `views` answers the screen's one view, from the rows its pane read in the page's batch. */
async function readEarningsScreen(event: H3Event, slug: string, leaf: EarningsLeaf, views: () => Promise<unknown>, now: Date, agency = false, toCollect: UnpaidBooking[] = [], stored?: { bookings: UnpaidRow[]; costs: Array<{ month: string; currency: string; fees: number; tax: number }> }): Promise<CatalogScreenDocument> {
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
  // A year navigator and a month picker as one filter list: each choice is the same screen for another period.
  const periodFilters = (current: string, years: boolean, other: Record<string, string | undefined> = {}) => {
    const year = Number(current.slice(0, 4))
    return Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`).map(month => ({ value: month, label: monthTitle(month, { month: 'long' }),
      ...route(years ? 'booking-value' : 'performance', { ...other, month, year: String(year) }) }))
  }
  const sourceKey = (key: string) => key === 'captured_amount' ? 'paid' : key.replace(/^channel_/, '')

  if (leaf === 'index') {
    const { performance, month } = await view<EarningsOverview>()
    const selected = performance.months.find(row => row.month === month)!
    return withHelp({ title: t('cms.earnings'),
      cards: [{ id: 'performance', label: t('cms.performance'), value: money(selected.total, performance.currency), summary: t('cms.total_for_value_1_value_2', { value_1: monthTitle(month, { month: 'long' }), value_2: performance.currency }),
        // Vue's month surface: the chosen month's one bar, each source it holds named beside its amount, and a button to the year.
        card_style: 'summary', ...(earningsParts(selected).length ? { chart: earningsChart([selected], 144) } : {}), open_label: t('cms.view_all_details'), ...route('performance'),
        columns: performance.breakdown.filter(row => row.key !== 'net').map(row => ({ label: row.label, value: row.display, ...earningsSourceColor(sourceKey(row.key)) })) }],
      // Under the month: the payments still to collect, a few and Show all, then what came in, payouts (Stripe's) and the reports. With nothing owed, or for someone who may not see who owes, the group is absent.
      groups: [...toCollect.length ? [{ id: 'to-collect', label: t('cms.payments_to_collect') }] : [], { id: 'activity', label: t('cms.payments_and_refunds'), empty_label: t('cms.no_payments_recorded') },
        { id: 'payouts', label: '' }, { id: 'reports', label: t('cms.reports') }],
      rows: [
        ...toCollect.slice(0, 3).map(row => ({ id: `to-collect-${row.booking_id}`, group: 'to-collect', label: row.guest_name ?? t('cms.no_name_recorded'), icon: 'i-lucide-calendar-clock', image_size: 48,
          summary: `${row.product_name} · ${t('cms.value_1_since_value_2', { value_1: row.items.map(item => item.label).join(', '), value_2: formatCalendarDate(row.owed_since, locale, { month: 'short', day: 'numeric' }) })}`,
          status: 'warning' as const, value_align: 'end' as const, value: money(row.owed_minor, row.currency), to: bookingConversationOrRecordPath(slug, row.booking_id, row.conversation_id) })),
        ...toCollect.length > 3 ? [{ id: 'to-collect-all', group: 'to-collect', label: t('cms.show_all'), to: `/dashboard/${encodeURIComponent(slug)}/payments/unpaid` }] : [],
        ...performance.recent_payments.map(row => ({ id: row.id, group: 'activity', label: row.title,
          summary: `${paymentStateLabel(row, locale)} · ${formatTimestamp(row.created_at, locale, 'UTC', { month: 'short', day: 'numeric' })}`,
          image: row.image_url, image_size: 48, icon: 'i-lucide-receipt', value_align: 'end' as const,
          value: money(row.captured_amount - row.refunded_amount, row.currency), to: paymentTransactionPath(slug, row.id, row.booking_id) })),
        ...(performance.payouts_connected ? [{ ...stripeDashboardRow(locale, slug), group: 'payouts' }]
          : performance.payouts_connected === false ? [{ id: 'payments', group: 'payouts', label: t('cms.payouts'), summary: t('cms.add_a_payout_method_with_stripe_to_receive_your_earnings'), icon: 'i-lucide-credit-card', to: `/dashboard/${encodeURIComponent(slug)}/payments` }] : []),
        ...agency ? [] : [{ id: 'booking-value', group: 'reports', label: performance.booking_value_title, ...route('booking-value') }],
        { id: 'transactions', group: 'reports', label: t('cms.transactions'), ...route('transactions') },
        { id: 'refunds', group: 'reports', label: t('cms.refunds_and_disputes'), ...route('refunds') },
      ] })
  }

  if (leaf === 'performance') {
    const month = query(event, 'month') ?? monthKey(now)
    const year = Number(month.slice(0, 4))
    const future = query(event, 'future') === 'true'
    const data = await view<EarningsPerformance>()
    const selected = data.months.find(row => row.month === month)
    if (!selected) throw new HTTPError({ statusCode: 502, message: t('cms.earnings_are_missing_for_value_1', { value_1: month }), data: { code: 'EARNINGS_MONTH_MISSING', field: `months.${month}` } })
    if (!stored) throw new Error('Earnings performance requires its stored records')
    const futureDues = stored.bookings.flatMap(row => bookingDues(row, row, now).filter(due => !due.owed).map(due => ({ ...due, currency: row.currency })))
    const costIn = (month: string, currency: string) => stored.costs.find(row => row.month === month && row.currency === currency.toUpperCase()) ?? { fees: 0, tax: 0 }
    const totals = (row: EarningsPerformance['months'][number], currency: string) => {
      const paid = row.paid - row.refunded - costIn(row.month, currency).fees
      const upcoming = futureDues.filter(due => due.due_on.startsWith(row.month) && due.currency?.toUpperCase() === currency.toUpperCase()).reduce((sum, due) => sum + due.owed_minor, 0)
      return { month: row.month, paid, upcoming, total: paid + upcoming }
    }
    const monthTotals = totals(selected, data.currency)
    const months = data.months.map(row => totals(row, data.currency))
    const { paid, upcoming } = monthTotals
    const costs = costIn(month, data.currency)
    const total = data.items.reduce((sum, item) => sum + item.paid, 0)
    const share = (paid: number) => total ? Math.round((paid / total) * 1000) / 10 : 0
    return withHelp({ title: t('cms.performance'), lead: t('cms.monthly_view_value_1', { value_1: year }),
      filters: periodFilters(month, false, { future: future ? 'true' : undefined }), filter_label: t('cms.month'), active_filter: month,
      cards: [{ id: 'year', label: t('cms.summary'), value: money(monthTotals.total, data.currency), summary: t('cms.total_for_value_1_value_2', { value_1: monthTitle(month, { month: 'long' }), value_2: data.currency }), card_style: 'report',
        chart: monthsChart(months.map(row => ({ month: row.month, parts: [{ key: 'paid', amount: row.paid }, { key: 'direct', amount: row.upcoming }].filter(part => part.amount !== 0), total: row.total })), { locale, currency: data.currency, selected: month, label: t('cms.earnings_by_month'), hidden: t('cms.future_value_hidden'), previous_label: t('cms.previous_month'), next_label: t('cms.next_month'),
          table: chartTable(t('cms.total')), open: next => route('performance', { month: next, year: String(year), future: future ? 'true' : undefined }) }) },
        { id: 'selected-month', label: monthTitle(month), card_style: 'report', columns: [
        { label: t('cms.paid'), value: money(paid, data.currency), ...earningsSourceColor('paid') }, { label: t('cms.upcoming'), value: money(upcoming, data.currency), ...earningsSourceColor('direct') }, { label: t('cms.total'), value: money(paid + upcoming, data.currency), total: true }],
        details: { label: t('cms.paid_breakdown'), rows: [{ label: t('cms.gross_earnings'), value: money(selected.paid, data.currency) }, { label: t('cms.adjustments'), value: money(-selected.refunded, data.currency) }, { label: t('cms.fees'), value: money(-costs.fees, data.currency) }, { label: t('cms.tax_included_in_gross'), value: money(costs.tax, data.currency) }, { label: t('cms.total_paid'), value: money(paid, data.currency), total: true }] } },
        // Vue's earnings comparison: the two years as lines over the months, and the chosen month's amount for each, or "Not yet reported" for one still to come.
        ...(data.comparison ? [(() => {
          const comparison = data.comparison!
          const index = data.months.findIndex(row => row.month === month)
          const now = new Date().toISOString().slice(0, 7)
          const amount = (row: { month: string; total: number } | undefined, currency: string) => !row || !future && row.month > now ? t('cms.not_yet_reported') : money(row.total, currency)
          const { light, dark } = dashboardPresentation
          return { id: 'comparison', label: t('cms.earnings_comparison'), summary: t('cms.value_1_vs_value_2', { value_1: String(year), value_2: String(comparison.year) }), card_style: 'report' as const, switch_link: { label: t('cms.display_future_earnings'), value: future, ...route('performance', { month, future: future ? undefined : 'true' }) },
            ...(comparison.currency !== data.currency ? { value: t('cms.these_years_use_different_currencies_and_cannot_be_compared_on_one_chart') } : {
              chart: comparisonChart({ label: String(year), months }, { label: String(comparison.year), months: comparison.months.map(row => totals(row, comparison.currency)) }, { locale, currency: data.currency, selected: month, future,
                label: t('cms.monthly_earnings_comparison_value_1_and_value_2', { value_1: String(year), value_2: String(comparison.year) }), previous_label: t('cms.previous_month'), next_label: t('cms.next_month'),
                open: next => route('performance', { month: next, year: String(year), future: future ? 'true' : undefined }) }),
              columns: [
                { label: `${monthTitle(month, { month: 'short' })} ${year}`, value: amount(months[index], data.currency), light: light.accent, dark: dark.accent },
                { label: `${monthTitle(month, { month: 'short' })} ${comparison.year}`, value: amount(comparison.months[index] ? totals(comparison.months[index]!, comparison.currency) : undefined, comparison.currency), light: light.comparison_accent, dark: dark.comparison_accent },
              ] }) }
        })()] : [])],
      groups: [{ id: 'months', label: t('cms.summary') }, { id: 'month', label: monthTitle(month) }, { id: 'stats', label: t('cms.performance_stats') },
        { id: 'items', label: t('cms.direct_payments_by_offering'), empty_label: t('cms.nothing_was_earned_in_value_1', { value_1: monthTitle(month) }) },
        ...data.channel_reservations.length ? [{ id: 'channels', label: t('cms.channel_reservations') }] : [],
      ],
      rows: [
        ...(year > 2000 ? [{ id: 'year-back', group: 'months', label: String(year - 1), ...route('performance', { month: `${year - 1}-${month.slice(5)}`, year: String(year - 1), future: future ? 'true' : undefined }) }] : []),
        ...(year < now.getUTCFullYear() ? [{ id: 'year-next', group: 'months', label: String(year + 1), ...route('performance', { month: `${year + 1}-${month.slice(5)}`, year: String(year + 1), future: future ? 'true' : undefined }) }] : []),
        ...data.statistics.map(row => ({ id: `stat-${row.key}`, group: 'stats', label: row.label, value: row.display })),
        // Each offering's part of the month, in words at the row's end and as a bar under its amount, as Vue's.
        ...data.items.map(item => ({ id: `item-${item.title}`, group: 'items', label: item.title, image: item.image_url, value: money(item.paid, data.currency), value_detail: `${share(item.paid)}%`, share: share(item.paid) })),
        ...data.channel_reservations.map(row => ({ id: `channel-${row.channel}-${row.currency}`, group: 'channels',
          label: t(channelReservationLabelKey(row.channel)), swatch: earningsSourceColor(row.channel),
          value: money(row.amount, row.currency), summary: `${new Intl.NumberFormat(locale).format(row.count)} ${t(row.count === 1 ? 'cms.reservation' : 'cms.reservations')}` })),
      ] })
  }

  if (leaf === 'booking-value') {
    const year = Number(query(event, 'year') ?? now.getUTCFullYear())
    const data = await view<BookingValueReport>()
    const current = monthKey(now)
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
            { locale, currency: report.currency, selected: month, label: t('cms.earnings_by_month'), hidden: t('cms.future_value_hidden'), previous_label: t('cms.previous_month'), next_label: t('cms.next_month'),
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
    const entry = (row: Refund, group: string, words: Record<string, string>): CatalogRow => ({ id: row.id, group, label: money(row.amount, row.currency),
      summary: words[row.status] ? t(words[row.status]!) : row.status.replace(/_/g, ' '),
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
      rows: [...approval.note ? [{ id: 'note', label: `“${approval.note}”` }] : [], { id: 'balance', label: t('cms.the_refund_comes_from_your_stripe_balance_blawby_payments_fees_aren_t') }],
      save_label: t(button), save_destructive: true, commit: { kind: 'submit_request', path: `/api/dashboard/payments/refund?${new URLSearchParams({ org: slug })}`, method: 'POST', base: { action: 'approve', authorization_id: approval.id }, refresh_documents: documents, return_to: `${base}/refunds` } }
  }

  const { locationId, type, months, from, through, view: period } = transactionsPeriod(event, now)
  const { after: _page, ...whole } = period
  const data = await view<TransactionsScreen>()
  const filters = { from, through, location_id: locationId, earnings_type: type }
  const when = (row: TransactionRow) => {
    if (!row.starts_at || !row.timezone) return row.title
    const format = (value: string) => formatTimestamp(value, locale, row.timezone!, { month: 'short', day: 'numeric' })
    const first = format(row.starts_at), last = row.ends_at ? format(row.ends_at) : first
    return `${row.title} · ${first === last ? first : `${first}–${last}`}`
  }
  const monthChoices = months.map(month => ({
    value: `${monthKey(month)}-01`,
    label: formatCalendarDate(month.toISOString().slice(0, 10), locale, { month: 'long', year: 'numeric' }),
    ...route('transactions', { ...filters, from: `${monthKey(month)}-01`, through: new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).toISOString().slice(0, 10) }),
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
    groups: [{ id: 'transactions', label: t('cms.transactions') }, { id: 'total', label: t('cms.export_csv') }],
    rows: [
      ...data.payments.map(row => ({ id: row.id, group: 'transactions', image: row.image_url, image_size: 48, icon: 'i-lucide-receipt', value_align: 'end' as const, label: `${paymentStateLabel(row, locale)} ${formatTimestamp(row.created_at, locale, 'UTC', { month: 'short', day: 'numeric' })}`,
        lines: [row.buyer_name ?? '', when(row)].filter(Boolean), value: money(row.captured_amount - row.refunded_amount, row.currency),
        value_detail: row.currency, ...(row.refunded_amount > 0 ? { summary: t('cms.refunded_value_1', { value_1: money(row.refunded_amount, row.currency) }) } : {}), to: row.to })),
      // The next page is appended under these rows in place; the totals and the export are the whole period's.
      ...(data.next_cursor ? [{ id: 'more', group: 'total', label: t('cms.show_more'), append: true as const, append_group: 'transactions', ...route('transactions', { ...filters, after: data.next_cursor }) }] : []),
      ...data.totals.map(total => ({ id: `total-${total.currency}`, group: 'total', label: total.currency, value: money(total.net, total.currency) })),
      ...(data.payments.length ? [{ id: 'export', group: 'total', label: t('cms.export_csv'), action: { kind: 'download' as const, label: t('cms.export_csv'), filename: `transactions-${slug}-${from ?? 'last-12-months'}.csv`,
        path: '/api/dashboard/payments?' + new URLSearchParams({ ...whole, view: 'transactions_export', org: slug }) } }] : []),
    ] })
}

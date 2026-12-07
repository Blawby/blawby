import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { applicationLocale } from '~/server/utils/localization'
import { earningsChart } from '~/server/utils/earnings-chart'
import { paymentsHelp } from '~/server/utils/payments-screen'
import { readPaymentsView, readRefundAuthorization } from '~/server/utils/dashboard-earnings'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { earningsScreenEndpoint, type CatalogRow, type CatalogScreenDocument, type EarningsLeaf } from '~/shared/catalog-screen'
import type { BookingValueReport, EarningsOverview, EarningsPerformance, PayoutDetail, PayoutItem, PayoutsView, TransactionRow, TransactionsScreen } from '~/shared/earnings-display'
import { paymentMoney, paymentStateLabel } from '~/shared/payment-display'
import { minorAmountToMajor } from '~/shared/prices'
import type { CurrencyCode } from '~/shared/currencies'
import { platformText } from '~/shared/platform-locales'
import { formatCalendarDate, formatTimestamp } from '~/utils/timezone'

export const EARNINGS_LEAVES: readonly EarningsLeaf[] = ['index', 'performance', 'booking-value', 'payouts', 'payout', 'refunds', 'refund-approval', 'transactions']

type Refund = { id: string; payment_id: string; amount: number; currency: string; status: string }
type Approval = { id: string; action: 'refund' | 'reject_booking' | 'cancel_booking'; amount: number; note: string | null; currency: string; payment_id: string }

const PAYOUT_STATUS: Record<string, string> = { paid: 'cms.sent', failed: 'cms.failed', canceled: 'cms.cancelled', in_transit: 'cms.on_its_way', pending: 'cms.expected' }
const REFUND_STATUS: Record<string, string> = { succeeded: 'cms.refunded', pending: 'cms.on_its_way', queued: 'cms.requested', creating: 'cms.requested', requires_action: 'cms.needs_attention', failed: 'cms.failed', canceled: 'cms.cancelled' }
export const DISPUTE_STATUS: Record<string, string> = { needs_response: 'cms.needs_a_response', warning_needs_response: 'cms.needs_a_response', under_review: 'cms.under_review', warning_under_review: 'cms.under_review', won: 'cms.won', lost: 'cms.lost', warning_closed: 'cms.closed', charge_refunded: 'cms.refunded' }
const APPROVAL: Record<Approval['action'], [string, string]> = {
  refund: ['cms.send_a_refund_of_value_1', 'cms.approve_and_send_refund'],
  reject_booking: ['cms.decline_the_booking_and_refund_value_1', 'cms.approve_decline_and_full_refund'],
  cancel_booking: ['cms.cancel_the_booking_and_refund_value_1', 'cms.approve_cancellation_and_full_refund'],
}
const SOURCES: Record<string, string> = { paid: 'cms.payments_received', airbnb: 'cms.airbnb_reservations', booking_com: 'cms.booking_com_reservations', vrbo: 'cms.vrbo_reservations' }
const CHANNELS: Record<string, string> = { airbnb: 'Airbnb', booking_com: 'Booking.com', vrbo: 'Vrbo' }

const monthKey = (date: Date) => `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
const query = (event: H3Event, key: string) => { const value = getQuery(event)[key]; return typeof value === 'string' && value ? value : undefined }

/** Money in, payouts and refunds out: the figures are the Earnings endpoints', in the words and order of one server document per screen. */
export async function readEarningsScreen(event: H3Event, slug: string, leaf: EarningsLeaf): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  const money = (amount: number, currency: string) => paymentMoney(amount, currency.toUpperCase(), locale)
  const view = <T>(params: Record<string, string | undefined>) => readPaymentsView(event, Object.fromEntries(Object.entries(params).filter(entry => entry[1] !== undefined))) as Promise<T>
  const base = `/dashboard/${encodeURIComponent(slug)}/earnings`
  const pathFor = (leaf: EarningsLeaf, params: Record<string, string | undefined>) => leaf === 'index' ? '' : leaf === 'payout' ? `/payouts/${encodeURIComponent(params.payout_id!)}` : leaf === 'refund-approval' ? '/refunds/approve' : `/${leaf}`
  const route = (leaf: EarningsLeaf, params: Record<string, string | undefined> = {}) => {
    const { payout_id: _payout, ...shown } = params
    const search = new URLSearchParams(Object.entries(shown).filter((entry): entry is [string, string] => entry[1] !== undefined))
    return { to: `${base}${pathFor(leaf, params)}${search.size ? `?${search}` : ''}`, document: { kind: 'catalog_screen' as const, endpoint: earningsScreenEndpoint(slug, leaf, params) } }
  }
  const date = (seconds: number, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) => new Date(seconds * 1000).toLocaleDateString(locale, { timeZone: 'UTC', ...options })
  const longDate = { month: 'long', day: 'numeric', year: 'numeric' } as const
  const help = paymentsHelp(locale)
  const withHelp = (doc: Omit<CatalogScreenDocument, 'presentation' | 'fields'> & { fields?: CatalogScreenDocument['fields'] }): CatalogScreenDocument => ({
    presentation: dashboardPresentation, fields: [], ...doc, rows: [...doc.rows.map(row => row.group ? row : { ...row, group: 'main' }), ...help.rows], groups: [{ id: 'main', label: '' }, ...doc.groups ?? [], { id: 'help', label: help.group.label }] })
  const monthTitle = (month: string, options: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric' }) => formatCalendarDate(`${month}-01`, locale, options)
  const payoutRow = (row: PayoutsView['payouts'][number], group: string): CatalogRow => ({ id: row.id, group, label: date(row.created),
    summary: row.status === 'paid' ? t('cms.sent_arrival_value_1', { value_1: date(row.arrival_date, longDate) }) : `${t(PAYOUT_STATUS[row.status] ?? 'cms.expected')} · ${date(row.arrival_date, longDate)}`,
    value: money(row.amount, row.currency), ...route('payout', { payout_id: row.id }) })
  // A year navigator and a month picker as one filter list: each choice is the same screen for another period.
  const periodFilters = (current: string, years: boolean, other: Record<string, string | undefined> = {}) => {
    const year = Number(current.slice(0, 4))
    return Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`).map(month => ({ value: month, label: monthTitle(month, { month: 'long' }),
      ...route(years ? 'booking-value' : 'performance', { ...other, month, year: String(year) }) }))
  }
  const performanceRows = (data: EarningsPerformance, month: string, group: string): CatalogRow[] => [
    ...data.breakdown.filter(row => row.key !== 'net').map(row => ({ id: `breakdown-${row.key}`, group, label: SOURCES[row.key === 'captured_amount' ? 'paid' : row.key.replace(/^channel_/, '')] ? t(SOURCES[row.key === 'captured_amount' ? 'paid' : row.key.replace(/^channel_/, '')]!) : row.label, value: row.display })),
    ...data.breakdown.filter(row => row.key === 'net').map(row => ({ id: 'breakdown-net', group, label: row.label, value: row.display, status: 'success' as const })),
  ]

  if (leaf === 'index') {
    const overview = await view<EarningsOverview>({ view: 'overview', month: query(event, 'month') })
    const { performance, month, payouts } = overview
    const selected = performance.months.find(row => row.month === month)!
    const rows = payouts?.payouts ?? []
    const groups = [
      { id: 'upcoming', label: t('cms.upcoming'), all: t('cms.view_all_upcoming'), status: 'upcoming', empty: t('cms.no_upcoming_payouts'), rows: rows.filter(row => ['pending', 'in_transit'].includes(row.status)) },
      { id: 'paid', label: t('cms.paid'), all: t('cms.view_all_paid'), status: 'paid', empty: t('cms.nothing_has_been_paid_out_yet'), rows: rows.filter(row => row.status === 'paid') },
      ...(rows.some(row => row.status === 'failed' || row.status === 'canceled') ? [{ id: 'other', label: t('cms.failed_or_cancelled'), all: t('cms.view_all_payouts'), status: 'all', empty: '', rows: rows.filter(row => row.status === 'failed' || row.status === 'canceled') }] : []),
    ]
    return withHelp({ title: t('cms.earnings'),
      cards: [{ id: 'performance', label: t('cms.performance'), value: money(selected.total, performance.currency), summary: t('cms.total_for_value_1_value_2', { value_1: monthTitle(month, { month: 'long' }), value_2: performance.currency }),
        card_style: 'report', chart: earningsChart(performance.months), lines: performance.breakdown.filter(row => row.key !== 'net').map(row => `${row.label}: ${row.display}`), ...route('performance') }],
      groups: [...payouts?.configured ? groups.map(group => ({ id: group.id, label: group.label })) : [], { id: 'reports', label: t('cms.reports') }, { id: 'settings', label: t('cms.payout_settings') }],
      rows: [
        ...payouts?.configured ? groups.flatMap(group => [
          ...group.rows.slice(0, 3).map(row => payoutRow(row, group.id)),
          ...(group.rows.length ? [] : group.empty ? [{ id: `${group.id}-empty`, group: group.id, label: group.empty }] : []),
          { id: `${group.id}-all`, group: group.id, label: group.all, ...route('payouts', { status: group.status }) }]) : [],
        ...(performance.payouts_connected === false ? [{ id: 'connect', label: t('cms.connect_stripe_in_payments_payouts_to_receive_online_payments'), to: `/dashboard/${encodeURIComponent(slug)}/payments` }] : []),
        { id: 'booking-value', group: 'reports', label: performance.booking_value_title, ...route('booking-value') },
        { id: 'transactions', group: 'reports', label: t('cms.transactions'), ...route('transactions') },
        { id: 'refunds', group: 'reports', label: t('cms.refunds_and_disputes'), ...route('refunds') },
        { id: 'payments', group: 'settings', label: t('cms.payout_settings'), icon: 'landmark', to: `/dashboard/${encodeURIComponent(slug)}/payments` },
        { id: 'billing', group: 'settings', label: t('cms.plan_and_billing'), icon: 'receipt', to: `/dashboard/${encodeURIComponent(slug)}/billing` },
      ] })
  }

  if (leaf === 'performance') {
    const month = query(event, 'month') ?? monthKey(new Date())
    const year = Number(month.slice(0, 4))
    const data = await view<EarningsPerformance>({ view: 'performance', month, year: String(year), ...(year > 2000 ? { comparison: 'previous_year' } : {}) })
    const selected = data.months.find(row => row.month === month)
    if (!selected) throw new HTTPError({ statusCode: 502, message: t('cms.earnings_are_missing_for_value_1', { value_1: month }), data: { code: 'EARNINGS_MONTH_MISSING', field: `months.${month}` } })
    const total = data.items.reduce((sum, item) => sum + item.paid, 0)
    const share = (paid: number) => `${total ? Math.round((paid / total) * 1000) / 10 : 0}%`
    return withHelp({ title: t('cms.performance'), lead: t('cms.monthly_view_value_1', { value_1: year }),
      filters: periodFilters(month, false), active_filter: month,
      cards: [{ id: 'year', label: t('cms.summary'), value: money(selected.total, data.currency), summary: t('cms.total_for_value_1_value_2', { value_1: monthTitle(month, { month: 'long' }), value_2: data.currency }), card_style: 'report', chart: earningsChart(data.months) }],
      groups: [{ id: 'months', label: t('cms.summary') }, { id: 'month', label: monthTitle(month) }, { id: 'stats', label: t('cms.performance_stats') }, { id: 'items', label: t('cms.direct_payments_by_offering') },
        ...(data.comparison ? [{ id: 'comparison', label: t('cms.earnings_comparison') }] : []), ...(data.channel_reservations.length ? [{ id: 'channels', label: t('cms.channel_reservations') }] : [])],
      rows: [
        ...(year > 2000 ? [{ id: 'year-back', group: 'months', label: String(year - 1), ...route('performance', { month: `${year - 1}-${month.slice(5)}`, year: String(year - 1) }) }] : []),
        ...(year < new Date().getUTCFullYear() ? [{ id: 'year-next', group: 'months', label: String(year + 1), ...route('performance', { month: `${year + 1}-${month.slice(5)}`, year: String(year + 1) }) }] : []),
        ...data.months.map(row => ({ id: `month-${row.month}`, group: 'months', label: monthTitle(row.month, { month: 'long' }), value: money(row.total, data.currency), ...route('performance', { month: row.month, year: String(year) }) })),
        ...performanceRows(data, month, 'month'),
        { id: 'paid-breakdown', group: 'month', label: t('cms.paid_breakdown'), ...route('transactions', { from: `${month}-01`, through: new Date(Date.UTC(year, Number(month.slice(5)), 0)).toISOString().slice(0, 10) }) },
        ...data.statistics.map(row => ({ id: `stat-${row.key}`, group: 'stats', label: row.label, value: row.display })),
        ...data.items.map(item => ({ id: `item-${item.title}`, group: 'items', label: item.title, image: item.image_url, value: money(item.paid, data.currency), summary: share(item.paid) })),
        ...(data.items.length ? [] : [{ id: 'items-empty', group: 'items', label: t('cms.nothing_was_earned_in_value_1', { value_1: monthTitle(month) }) }]),
        ...(data.comparison ? data.months.map((row, index) => ({ id: `compare-${row.month}`, group: 'comparison', label: monthTitle(row.month, { month: 'long' }),
          lines: [`${year}: ${money(row.total, data.currency)}`, `${data.comparison!.year}: ${money(data.comparison!.months[index]!.total, data.comparison!.currency)}`] })) : []),
        ...data.channel_reservations.map(row => ({ id: `channel-${row.channel}-${row.currency}`, group: 'channels', label: CHANNELS[row.channel] ?? row.channel, value: money(row.amount, row.currency),
          summary: `${row.count} ${row.count === 1 ? t('cms.reservation') : t('cms.reservations')}` })),
      ] })
  }

  if (leaf === 'booking-value') {
    const year = Number(query(event, 'year') ?? new Date().getUTCFullYear())
    const data = await view<BookingValueReport>({ view: 'booking_value', year: String(year) })
    const current = monthKey(new Date())
    const future = query(event, 'future') === 'true'
    const visible = (row: { month: string }) => future || row.month <= current
    return withHelp({ title: data.title, lead: data.note,
      filters: [{ value: 'past', label: data.title, ...route('booking-value', { year: String(year) }) }, { value: 'future', label: data.future_label, ...route('booking-value', { year: String(year), future: 'true' }) }], active_filter: future ? 'future' : 'past',
      groups: [{ id: 'years', label: t('cms.year') }, ...data.reports.map(report => ({ id: report.currency, label: `${data.title} · ${report.currency}` }))],
      rows: [
        { id: 'year-back', group: 'years', label: String(year - 1), ...route('booking-value', { year: String(year - 1), future: future ? 'true' : undefined }) },
        { id: 'year-next', group: 'years', label: String(year + 1), ...route('booking-value', { year: String(year + 1), future: future ? 'true' : undefined }) },
        ...(data.unpriced_bookings ? [{ id: 'unpriced', group: 'years', label: data.unpriced_label, value: String(data.unpriced_bookings) }] : []),
        ...data.reports.flatMap(report => [
          ...report.months.filter(visible).map(row => ({ id: `${report.currency}-${row.month}`, group: report.currency, label: monthTitle(row.month, { month: 'long' }), value: money(row.total_minor, report.currency), summary: `${row.bookings} ${data.bookings_label}` })),
          ...report.items.filter(visible).map(item => ({ id: `${report.currency}-${item.product_id}-${item.month}`, group: report.currency, label: item.title, image: item.image_url, eyebrow: monthTitle(item.month), value: money(item.total_minor, report.currency) })) ]),
        ...(data.reports.length ? [] : [{ id: 'empty', label: data.empty_label }]),
      ] })
  }

  if (leaf === 'payouts') {
    const status = query(event, 'status'), from = query(event, 'arrival_from'), through = query(event, 'arrival_to'), after = query(event, 'after')
    const filters = { ...(status && status !== 'all' ? { status } : {}), ...(from ? { arrival_from: from } : {}), ...(through ? { arrival_to: through } : {}) }
    const data = await view<PayoutsView>({ view: 'payouts', ...filters, after })
    const upcoming = data.payouts.filter(row => row.status === 'pending' || row.status === 'in_transit')
    const sent = data.payouts.filter(row => row.status === 'paid')
    const other = data.payouts.filter(row => row.status === 'failed' || row.status === 'canceled')
    const totals = new Map<string, number>()
    for (const row of data.payouts) totals.set(row.currency.toUpperCase(), (totals.get(row.currency.toUpperCase()) ?? 0) + row.amount)
    // Payouts arrive up to a few days after they are sent, so next month is offered beside the last twelve.
    const today = new Date()
    const arrivalMonths = Array.from({ length: 13 }, (_, offset) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1 - offset, 1)))
    const options = [['all', 'cms.all_payouts'], ['upcoming', 'cms.upcoming'], ['paid', 'cms.paid'], ['failed', 'cms.failed'], ['canceled', 'cms.cancelled']] as const
    const connect = { id: 'connect', label: t('cms.add_payout_method'), to: `/dashboard/${encodeURIComponent(slug)}/payments` }
    if (data.configured === false) return withHelp({ title: t('cms.payout_history'), rows: [{ id: 'empty', label: t('cms.payouts_start_once_your_business_is_connected_to_stripe') }, connect] })
    return withHelp({ title: t('cms.payout_history'), lead: t('cms.transfers_from_your_connected_stripe_account_channel_payouts_are_managed_by_each'),
      filters: options.map(([value, key]) => ({ value, label: t(key), ...route('payouts', { ...filters, status: value === 'all' ? undefined : value }) })), active_filter: status ?? 'all',
      groups: [{ id: 'balance', label: t('cms.stripe_balance') }, { id: 'upcoming', label: t('cms.upcoming') }, { id: 'paid', label: t('cms.paid') }, { id: 'other', label: t('cms.failed_and_cancelled') }, { id: 'total', label: t('cms.loaded_payouts_total') }, { id: 'arrival', label: t('cms.date_range') }],
      rows: [
        // Arrival by month, as Transactions picks its period: each choice is this list for payouts arriving that month.
        ...(from || through ? [{ id: 'arrival-any', group: 'arrival', label: t('cms.clear'), ...route('payouts', { status: filters.status }) }] : []),
        ...arrivalMonths.map(month => {
          const value = { arrival_from: `${monthKey(month)}-01`, arrival_to: new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).toISOString().slice(0, 10) }
          return { id: `arrival-${monthKey(month)}`, group: 'arrival', label: formatCalendarDate(value.arrival_from, locale, { month: 'long', year: 'numeric' }),
            ...route('payouts', { status: filters.status, ...value }), ...(from === value.arrival_from && through === value.arrival_to ? { status: 'success' as const } : {}) }
        }),
        ...[...(data.balance?.available ?? []).map(row => ({ ...row, label: t('cms.ready_to_send') })), ...(data.balance?.pending ?? []).map(row => ({ ...row, label: t('cms.clearing') }))]
          .filter(row => row.amount !== 0).map((row, index) => ({ id: `balance-${index}`, group: 'balance', label: row.label, value: money(row.amount, row.currency) })),
        ...upcoming.map(row => payoutRow(row, 'upcoming')), ...sent.map(row => payoutRow(row, 'paid')), ...other.map(row => payoutRow(row, 'other')),
        ...(data.payouts.length ? [] : [{ id: 'none', label: t('cms.no_matching_payouts_on_this_page') }]),
        ...(data.next_cursor ? [{ id: 'more', group: 'total', label: t('cms.show_more'), ...route('payouts', { ...filters, after: data.next_cursor }) }] : []),
        ...[...totals].map(([currency, amount]) => ({ id: `total-${currency}`, group: 'total', label: currency, value: money(amount, currency) })),
        { id: 'export', group: 'total', label: t('cms.export_csv'), action: { kind: 'download' as const, label: t('cms.export_csv'), path: `/api/dashboard/payments?${new URLSearchParams({ org: slug, view: 'payout_export', ...filters })}`, filename: `payouts-${slug}.csv` } },
      ] })
  }

  if (leaf === 'payout') {
    const id = query(event, 'payout_id')
    if (!id) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
    const detail = await view<PayoutDetail>({ view: 'payout', payout_id: id })
    const when = (item: PayoutItem) => {
      if (!item.starts_at || !item.timezone) return undefined
      const format = (value: string) => formatTimestamp(value, locale, item.timezone!, { month: 'short', day: 'numeric', year: 'numeric' })
      const start = format(item.starts_at), end = item.ends_at ? format(item.ends_at) : start
      return [item.name, start === end ? start : `${start} – ${end}`].filter(Boolean).join(' · ')
    }
    return withHelp({ title: money(detail.amount, detail.currency),
      lead: detail.status === 'failed' ? (detail.failure_message ? t('cms.failed_value_1', { value_1: detail.failure_message }) : t('cms.failed')) : `${t(PAYOUT_STATUS[detail.status] ?? 'cms.expected')} · ${date(detail.arrival_date, longDate)}`,
      groups: [{ id: 'payout', label: t('cms.payout') }, ...detail.items.map(item => ({ id: item.payment_id, label: item.title }))],
      rows: [
        { id: 'status', group: 'payout', label: t(PAYOUT_STATUS[detail.status] ?? 'cms.expected'), summary: detail.status === 'failed' ? detail.failure_message || t('cms.payout_failed') : date(detail.arrival_date, longDate) },
        ...(detail.bank ? [{ id: 'bank', group: 'payout', label: t('cms.bank_account'), summary: `${detail.bank.bank_name ?? t('cms.bank_account')}, ••••${detail.bank.last4} (${detail.currency})` }] : []),
        { id: 'created', group: 'payout', label: t('cms.created'), summary: date(detail.created, longDate) },
        { id: 'payout-id', group: 'payout', label: t('cms.payout_id'), summary: detail.id, copy_value: detail.id },
        ...detail.items.flatMap(item => [
          { id: `${item.payment_id}-payment`, group: item.payment_id, label: item.buyer_name ?? t('cms.payment'), summary: when(item) ?? '', image: item.image_url, to: `${base}/transactions/${encodeURIComponent(item.payment_id)}` },
          { id: `${item.payment_id}-gross`, group: item.payment_id, label: t('cms.gross_amount'), value: money(item.gross_amount, item.currency) },
          { id: `${item.payment_id}-fees`, group: item.payment_id, label: t('cms.fees'), value: money(item.fee_amount, item.currency) },
          { id: `${item.payment_id}-total`, group: item.payment_id, label: t('cms.total_value_1', { value_1: item.currency }), value: money(item.amount, item.currency) }]),
        ...(detail.items.length ? [] : [{ id: 'no-items', label: t('cms.stripe_did_not_list_any_payments_in_this_payout') }]),
      ] })
  }

  if (leaf === 'refunds') {
    const refundsAfter = query(event, 'refunds_after'), disputesAfter = query(event, 'disputes_after')
    const [refunds, disputes] = await Promise.all([view<{ rows: Refund[]; next_cursor: string | null }>({ view: 'refunds', after: refundsAfter }), view<{ rows: Refund[]; next_cursor: string | null }>({ view: 'disputes', after: disputesAfter })])
    const entry = (row: Refund, group: string, words: Record<string, string>): CatalogRow => ({ id: row.id, group, label: money(row.amount, row.currency),
      summary: words[row.status] ? t(words[row.status]!) : row.status.replace(/_/g, ' '), to: `${base}/transactions/${encodeURIComponent(row.payment_id)}` })
    return withHelp({ title: t('cms.refunds_and_disputes'), groups: [{ id: 'refunds', label: t('cms.refunds') }, { id: 'disputes', label: t('cms.disputes') }],
      rows: [
        ...refunds.rows.map(row => entry(row, 'refunds', REFUND_STATUS)), ...(refunds.rows.length ? [] : [{ id: 'no-refunds', group: 'refunds', label: t('cms.no_refunds_yet') }]),
        ...(refunds.next_cursor ? [{ id: 'refunds-more', group: 'refunds', label: t('cms.show_more'), ...route('refunds', { refunds_after: refunds.next_cursor, disputes_after: disputesAfter }) }] : []),
        ...disputes.rows.map(row => entry(row, 'disputes', DISPUTE_STATUS)), ...(disputes.rows.length ? [] : [{ id: 'no-disputes', group: 'disputes', label: t('cms.no_disputes') }]),
        ...(disputes.next_cursor ? [{ id: 'disputes-more', group: 'disputes', label: t('cms.show_more'), ...route('refunds', { refunds_after: refundsAfter, disputes_after: disputes.next_cursor }) }] : []),
      ] })
  }

  if (leaf === 'refund-approval') {
    const id = query(event, 'id')
    if (!id) throw new HTTPError({ statusCode: 400, message: t('cms.refund_authorization_id_is_required') })
    const approval = await readRefundAuthorization(event, id) as Approval
    const [question, button] = APPROVAL[approval.action]
    return { title: t('cms.approve_refund'), presentation: dashboardPresentation, fields: [], lead: t(question, { value_1: money(approval.amount, approval.currency) }),
      rows: [...approval.note ? [{ id: 'note', label: `“${approval.note}”` }] : [], { id: 'balance', label: t('cms.the_refund_comes_from_your_stripe_balance_blawby_payments_fees_aren_t') }],
      save_label: t(button), commit: { kind: 'submit_request', path: `/api/dashboard/payments/refund?${new URLSearchParams({ org: slug })}`, method: 'POST', base: { action: 'approve', authorization_id: approval.id }, return_to: `${base}/refunds` } }
  }

  const locationId = query(event, 'location_id'), type = query(event, 'earnings_type'), after = query(event, 'after')
  const now = new Date()
  const months = Array.from({ length: 12 }, (_, offset) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1)))
  const from = query(event, 'from'), through = query(event, 'through')
  const start = from ? new Date(`${from}T00:00:00.000Z`) : months.at(-1)!
  const end = through ? new Date(`${through}T00:00:00.000Z`) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end) throw new HTTPError({ statusCode: 400, message: t('cms.choose_a_valid_period') })
  end.setUTCDate(end.getUTCDate() + 1)
  const data = await view<TransactionsScreen>({ view: 'transactions', from: start.toISOString(), to: end.toISOString(), location_id: locationId, earnings_type: type, after })
  const filters = { from, through, location_id: locationId, earnings_type: type }
  const when = (row: TransactionRow) => {
    if (!row.starts_at || !row.timezone) return row.title
    const format = (value: string) => formatTimestamp(value, locale, row.timezone!, { month: 'short', day: 'numeric' })
    const first = format(row.starts_at), last = row.ends_at ? format(row.ends_at) : first
    return `${row.title} · ${first === last ? first : `${first}–${last}`}`
  }
  // A buyer writes their own name, so text a spreadsheet would run as a formula is kept as text.
  const cell = (value: string | number) => `"${(typeof value === 'string' && /^[=+\-@\t\r]/.test(value) && !/^-\d+(?:\.\d+)?$/.test(value) ? `'${value}` : String(value)).replace(/"/g, '""')}"`
  const csv = (rows: TransactionRow[]) => [[t('cms.date'), t('cms.status'), t('cms.buyer'), t('cms.item'), t('cms.paid'), t('cms.refunded'), t('cms.insights_currency'), t('cms.payment_id')],
    ...rows.map(row => [row.created_at.slice(0, 10), paymentStateLabel(row, locale), row.buyer_name ?? '', row.title, minorAmountToMajor(row.captured_amount, row.currency as CurrencyCode), minorAmountToMajor(row.refunded_amount, row.currency as CurrencyCode), row.currency, row.id])]
    .map(line => line.map(cell).join(',')).join('\n')
  const totals = new Map<string, number>()
  for (const row of data.payments) totals.set(row.currency, (totals.get(row.currency) ?? 0) + row.captured_amount - row.refunded_amount)
  return withHelp({ title: t('cms.transactions'),
    filters: [
      { value: 'all', label: t('cms.last_12_months'), ...route('transactions', { ...filters, from: undefined, through: undefined }) },
      ...months.map(month => ({ value: `${monthKey(month)}-01`, label: formatCalendarDate(month.toISOString().slice(0, 10), locale, { month: 'long', year: 'numeric' }),
        ...route('transactions', { ...filters, from: `${monthKey(month)}-01`, through: new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0)).toISOString().slice(0, 10) }) }))], active_filter: from ?? 'all',
    groups: [{ id: 'locations', label: t('cms.all_locations') }, { id: 'types', label: t('cms.all_earnings_types') }, { id: 'transactions', label: t('cms.transactions') }, { id: 'total', label: t('cms.export_csv') }],
    rows: [
      ...(data.locations.length > 1 ? [{ id: 'all-locations', group: 'locations', label: t('cms.all_locations'), ...route('transactions', { ...filters, location_id: undefined }), ...(locationId ? {} : { status: 'success' as const }) },
        ...data.locations.map(location => ({ id: location.id, group: 'locations', label: location.title, image: location.image_url, ...route('transactions', { ...filters, location_id: location.id }), ...(locationId === location.id ? { status: 'success' as const } : {}) }))] : []),
      ...[['', 'cms.all_earnings_types'], ['paid', 'cms.paid'], ['refunded', 'cms.refunded']].map(([value, key]) => ({ id: `type-${value || 'all'}`, group: 'types', label: t(key!), ...route('transactions', { ...filters, earnings_type: value || undefined }), ...((type ?? '') === value ? { status: 'success' as const } : {}) })),
      ...data.payments.map(row => ({ id: row.id, group: 'transactions', image: row.image_url, label: `${paymentStateLabel(row, locale)} ${formatTimestamp(row.created_at, locale, 'UTC', { month: 'short', day: 'numeric' })}`,
        lines: [row.buyer_name ?? '', when(row)].filter(Boolean), value: money(row.captured_amount - row.refunded_amount, row.currency),
        value_detail: row.refunded_amount > 0 ? t('cms.refunded_value_1', { value_1: money(row.refunded_amount, row.currency) }) : row.currency, to: row.to })),
      ...(data.payments.length ? [] : [{ id: 'none', group: 'transactions', label: t('cms.no_transactions_in_this_period') }]),
      ...(data.next_cursor ? [{ id: 'more', group: 'total', label: t('cms.show_more'), ...route('transactions', { ...filters, after: data.next_cursor }) }] : []),
      ...[...totals].map(([currency, amount]) => ({ id: `total-${currency}`, group: 'total', label: currency, value: money(amount, currency) })),
      ...(data.payments.length ? [{ id: 'export', group: 'total', label: t('cms.export_csv'), action: { kind: 'download' as const, label: t('cms.export_csv'), filename: `transactions-${slug}-${from ?? 'last-12-months'}.csv`, text: csv(data.payments) } }] : []),
    ] })
}

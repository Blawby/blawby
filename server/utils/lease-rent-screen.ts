import { HTTPError } from 'nitro'
import type { RentPaymentActivity } from '~/server/domain/payments/rent-activity'
import type { RentSettings } from '~/server/domain/rent-settings'
import type { StayDetail, StayLedgerPeriod } from '~/server/domain/stays'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { STAY_PAYMENT_METHODS, stayPaymentMethodLabels } from '~/shared/bookings'
import { bookingScreenEndpoint } from '~/shared/catalog-routes'
import { currencyFractionDigits, stripeAmountStep, stripeMinimumCharge, type CurrencyCode } from '~/shared/currencies'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { ONE_TIME_RENT_CATEGORIES, ONE_TIME_RENT_NOTE_LENGTH, rentRateChangeDate } from '~/shared/lease-rent'
import { platformText } from '~/shared/platform-locales'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { formatCalendarDate, formatCalendarRange, localDateAt } from '~/utils/timezone'

const tabs = ['upcoming', 'completed', 'past_due'] as const
const remaining = (period: StayLedgerPeriod) => Math.max(0, period.amount_minor - period.paid_minor)
type LeaseStay = Pick<StayDetail, 'check_in_date' | 'check_out_date' | 'guest_name' | 'guest_email' | 'payments' | 'timezone' | 'version' | 'status'> & { credit_minor: number }

export function leaseRentScreen(input: {
  slug: string; bookingId: string; locale: string; back: string; endpoint: string; editEndpoint: string;
  /** Where a payment outside Blawby is recorded, or one payment of this booking removed. */
  paymentEndpoint: (id?: string) => string;
  address: (options?: Record<string, string>) => string; query: URLSearchParams;
  stay: LeaseStay; monthlyRate: number | null; periods: StayLedgerPeriod[]; today: string; currency: CurrencyCode;
  settings: RentSettings; activity: RentPaymentActivity[]; actions: CatalogRow[];
}): CatalogScreenDocument {
  const { slug, bookingId, locale, back, endpoint, editEndpoint, paymentEndpoint, address, query, stay, monthlyRate, periods, today, currency, settings, activity, actions } = input
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, 'cms.' + key, values)
  const money = (amount: number) => formatMinorAmount(amount, currency, locale)
  const date = (day: string) => formatCalendarDate(day, locale)
  const instantDay = (at: number) => formatCalendarDate(localDateAt(new Date(at * 1000), stay.timezone), locale)
  const payoutDay = (at: number) => date(new Date(at * 1000).toISOString().slice(0, 10))
  const defaultTab = stay.status === 'cancelled' ? 'completed' : 'upcoming'
  const tab = tabs.find(value => value === query.get('rent_tab')) ?? defaultTab
  const tabQuery: Record<string, string> = tab === defaultTab ? {} : { rent_tab: tab }
  const page = address(tabQuery)
  const frame = { title: t('payments'), presentation: dashboardPresentation, fields: [], back_to: back, rows: [] }
  const destination = (options: Record<string, string>) => ({
    to: address(options), document: { kind: 'catalog_screen' as const, endpoint: bookingScreenEndpoint(slug, bookingId, 'payment', { ...options, back: query.get('back') }) },
  })
  const open = (id: string, label: string, options: Record<string, string>): CatalogRow => ({ id, label, ...destination(options) })
  const editor = (title: string, fields: CatalogField[], commit: NonNullable<CatalogScreenDocument['commit']>, rows: CatalogRow[] = []): CatalogScreenDocument =>
    ({ ...frame, title, fields, commit, rows, back_to: page, save_label: t('save'), cancel_label: t('cancel'), allow_unchanged: false })
  const formatAmountField: Pick<CatalogField, 'kind' | 'min' | 'suffix' | 'minor_digits'> =
    { kind: 'money', min: 1, suffix: currency, minor_digits: currencyFractionDigits(currency) }
  const agreementEnded = Boolean(settings.rent_schedule?.stopped_on)
  const mayAsk = monthlyRate !== null && stay.status === 'confirmed' && !agreementEnded
  const mayEdit = mayAsk && rentRateChangeDate(periods, today, settings.rent_schedule?.last_due_on === null ? settings.rent_due_day : undefined)
  const activeAutopay = Boolean(settings.autopay?.activated_at || settings.autopay?.stopping_at)

  const operation = query.get('rent_action')
  if (operation === 'one_time' && mayAsk) {
    const step = stripeAmountStep(currency)
    const title = t('lease_charge_request')
    return { ...editor(title, [
      { key: 'one_time_category', label: t('lease_charge_category'), kind: 'select', value: '', choices: ONE_TIME_RENT_CATEGORIES.map(value => ({ value, label: t('lease_charge_' + value) })) },
      { key: 'note', label: t('note'), kind: 'text', value: '', optional: true, omit_empty: true, trim: true, max_length: ONE_TIME_RENT_NOTE_LENGTH,
        character_count: { label: t('value_1_characters_available', { value_1: '{remaining}' }), locale } },
      { key: 'amount_minor', label: t('amount'), value: '', ...formatAmountField, min: Math.max(step, stripeMinimumCharge(currency)),
        ...(step > 1 ? { amount_step: { minor: step, label: t('request_money_multiple_of', { value_1: money(step) }) } } : {}) },
    ], { kind: 'submit_request', path: endpoint, method: 'POST', base: { operation: 'request_money' }, idempotency_key: 'idempotency_key', return_to: page }, [
      ...(['separate', 'limits'] as const).map(question => {
        const title = t(`lease_charge_faq_${question}_q`)
        return { id: `rent-charge-faq-${question}`, label: title,
          explanation: { title, detail: t(`lease_charge_faq_${question}_a`), close_label: t('close') } }
      }),
    ]), save_label: title }
  }
  if (operation === 'rent_notice' && mayEdit) {
    const stop = actions.find(row => row.id === 'rent-autopay-stop')
    return { ...frame, title: t('monthly_rent'), lead: t('lease_rent_notice'), back_to: page, rows: [
      ...(activeAutopay ? stop ? [{ ...stop, summary: t('lease_rent_stop_first') }] : [] : [open('rent-notified', t('lease_rent_notified'), { ...tabQuery, rent_action: 'rent_amount' })]),
      { id: 'rent-edit-back', label: t('lease_rent_come_back'), ...destination(tabQuery) },
    ] }
  }
  if (operation === 'rent_amount' && mayEdit && !activeAutopay && monthlyRate !== null) {
    return { ...editor(t('monthly_rent'), [
      { key: 'monthly_rate_minor', label: t('monthly_rent'), value: minorAmountToMajor(monthlyRate, currency), ...formatAmountField },
    ], { kind: 'submit_request', path: editEndpoint, method: 'PATCH', base: { version: stay.version, tenant_notified: true }, return_to: page }),
    lead: t('lease_rent_new_rate_from', { date: date(mayEdit) }), back_to: address({ ...tabQuery, rent_action: 'rent_notice' }) }
  }

  const providerRows = (payment: RentPaymentActivity): CatalogRow[] => {
    const settled = payment.captured_amount > 0
    const deposited = payment.payout_status === 'paid'
    const bank = payment.payout_status === 'pending' || payment.payout_status === 'in_transit' || deposited
    const stage = (id: string, label: string, value: string | undefined, complete: boolean): CatalogRow => ({
      id: `${payment.id}-${id}`, label, value, icon: complete ? 'i-lucide-circle-check' : 'i-lucide-circle',
    })
    return [
      stage('sent', t('lease_rent_sent_by_tenant'), payment.sent_at ? instantDay(payment.sent_at) : undefined, Boolean(payment.sent_at) || settled),
      stage('tenant-bank', t('lease_rent_tenant_bank'), settled ? instantDay(Date.parse(payment.created_at) / 1000) : payment.sent_at ? instantDay(payment.sent_at) : undefined, settled),
      stage('host-bank', t('lease_rent_host_bank'), bank && payment.payout_at ? payoutDay(payment.payout_at) :
        payment.available_on ? t('lease_rent_available_on', { date: payoutDay(payment.available_on) }) : undefined, bank),
      stage('deposit', t('lease_rent_deposited'), payment.arrival_at && bank ? deposited ? payoutDay(payment.arrival_at) :
        t('lease_rent_estimate', { date: payoutDay(payment.arrival_at) }) : undefined, deposited),
    ]
  }
  const sentLine = (payment: RentPaymentActivity) => payment.sent_at ? t('lease_rent_sent_date', { date: instantDay(payment.sent_at) }) : null
  const depositLine = (payment: RentPaymentActivity) => payment.arrival_at && payment.payout_status === 'paid'
    ? t('lease_rent_deposited_date', { date: payoutDay(payment.arrival_at) })
    : payment.arrival_at && (payment.payout_status === 'pending' || payment.payout_status === 'in_transit')
      ? t('lease_rent_estimate', { date: payoutDay(payment.arrival_at) }) : null
  const paidStatus = { label: t('paid'), status: 'success' as const }
  const pendingStatus = { label: t('lease_rent_processing'), status: 'warning' as const }
  const receiptStatus = (payment: RentPaymentActivity) => payment.payout_status === 'failed'
    ? { label: t('lease_rent_payout_failed'), status: 'warning' as const }
    : payment.captured_amount ? payment.refunded_amount === payment.captured_amount ? { label: t('refunded'), status: 'neutral' as const } : paidStatus
    : payment.attempt === 'processing' ? pendingStatus : payment.attempt === 'failed' || payment.attempt === 'action_required' ? { label: t('lease_rent_payment_failed'), status: 'warning' as const } :
      { label: t('lease_rent_requested'), status: 'neutral' as const }
  const titleFor = (day: string) => t('lease_rent_for_date', { date: date(day) })
  const coveredMonths = (payment: RentPaymentActivity) => payment.period_start ? [payment.period_start]
    : payment.covers ? [...new Set((JSON.parse(payment.covers) as Array<{ period_start: string | null }>).flatMap(line => line.period_start ?? []))] : []
  const historyLabel = (payment: RentPaymentActivity) => payment.one_time_category ? t('lease_charge_' + payment.one_time_category)
    : coveredMonths(payment).map(start => titleFor(periods.find(period => period.period_start === start)?.due_on ?? start)).join(' · ') || t('rent_payment')
  const invoicesByMonth = new Map<string, RentPaymentActivity[]>()
  for (const payment of activity) {
    if (payment.one_time_category) continue
    for (const start of coveredMonths(payment)) invoicesByMonth.set(start, [...invoicesByMonth.get(start) ?? [], payment])
  }
  const isProcessing = (period: StayLedgerPeriod) => invoicesByMonth.get(period.period_start)?.some(payment => !payment.captured_amount && payment.attempt === 'processing') ?? false
  const autopay = (period: StayLedgerPeriod) => Boolean(settings.autopay?.activated_at && !settings.autopay.stopping_at
    && period.period_start >= settings.autopay.period_start && period.due_on >= today && !isProcessing(period)
    && !invoicesByMonth.get(period.period_start)?.some(payment => payment.attempt === 'failed' || payment.attempt === 'action_required'))
  const mark = (period: StayLedgerPeriod) => {
    const record = open('mark-as-paid', t('lease_rent_mark_paid'), { ...tabQuery, rent_action: 'record', period_start: period.period_start })
    return { ...record, icon: 'i-lucide-receipt-text', summary: autopay(period) ? t('lease_rent_autopay_help') : undefined }
  }
  const payment = query.get('payment')
  const periodStart = query.get('period_start')

  /** A one-time request the tenant has neither paid nor is paying. */
  const unpaidRequest = (entry: RentPaymentActivity) => Boolean(entry.one_time_category) && !entry.captured_amount && entry.attempt !== 'processing'
  const removal = (id: string, label: string, title: string, detail: string): CatalogRow => ({ id: `remove-${id}`, label, action: {
    kind: 'request', label, requests: [{ path: paymentEndpoint(id), method: 'DELETE' }], return_to: page,
    confirm: { title, detail, confirm_label: label, cancel_label: t('cancel') },
  } })

  if (operation === 'request_paid') {
    const request = activity.find(entry => entry.id === payment && unpaidRequest(entry))
    if (!request) throw new HTTPError({ statusCode: 404, message: t('payment_not_found_on_this_booking') })
    const labels = stayPaymentMethodLabels(locale)
    const paidOn = localDateAt(new Date(), stay.timezone)
    return { ...editor(t('lease_rent_mark_paid'), [
      { key: 'method', label: t('method'), kind: 'select', value: 'cash', choices: STAY_PAYMENT_METHODS.map(value => ({ value, label: labels[value] })) },
      { key: 'paid_on', label: t('date'), kind: 'date', value: paidOn, today: paidOn },
      { key: 'reference', label: t('reference'), kind: 'text', value: '', trim: true, optional: true, omit_empty: true },
    ], { kind: 'submit_request', path: paymentEndpoint(), method: 'POST', base: { payment_id: request.id, amount_minor: request.amount }, idempotency_key: 'idempotency_key', return_to: page }),
    lead: `${historyLabel(request)} · ${money(request.amount)}`, save_label: t('lease_rent_mark_paid'), allow_unchanged: true,
    back_to: address({ ...tabQuery, rent_action: 'rent_timeline', payment: request.id }) }
  }
  if (operation === 'rent_timeline') {
    const timeline = { ...frame, back_to: page }
    const receipt = payment ? activity.find(entry => entry.id === payment) : undefined
    const offline = payment ? stay.payments.find(entry => entry.id === payment && entry.amount_minor > 0) : undefined
    const period = periodStart ? periods.find(entry => entry.period_start === periodStart) : undefined
    if (receipt) return { ...timeline, title: historyLabel(receipt), lead: receipt.note ?? undefined, rows: [
      { id: 'payment-amount', label: t('amount'), value: money(receipt.captured_amount || receipt.amount), note: receiptStatus(receipt) },
      ...(receipt.paid_on ? [
        { id: 'paid-outside', label: t('lease_rent_paid_outside'), value: date(receipt.paid_on), icon: 'i-lucide-circle-check' },
        removal(receipt.id, t('delete_payment_of_value_1', { value_1: money(receipt.amount) }), t('delete_payment_of_value_1', { value_1: money(receipt.amount) }), t('this_cannot_be_undone')),
      ] : providerRows(receipt)),
      ...(unpaidRequest(receipt) ? [
        { ...open('mark-as-paid', t('lease_rent_mark_paid'), { ...tabQuery, rent_action: 'request_paid', payment: receipt.id }), icon: 'i-lucide-receipt-text' },
        removal(receipt.id, t('lease_charge_withdraw'), t('lease_charge_withdraw_title'), t('lease_charge_withdraw_detail')),
      ] : []),
      ...(receipt.captured_amount && !receipt.paid_on ? [{ id: 'review-payment', label: t('review_details'),
        to: `/dashboard/${encodeURIComponent(slug)}/bookings/payment/${encodeURIComponent(receipt.id)}` }] : []),
    ] }
    if (offline) return { ...timeline, title: t('rent_payment'), rows: [
      { id: 'payment-amount', label: t('amount'), value: money(offline.amount_minor), note: paidStatus },
      { id: 'paid-outside', label: t('lease_rent_paid_outside'), value: date(offline.paid_on), icon: 'i-lucide-circle-check' },
    ] }
    if (period && stay.status === 'confirmed') {
      const all = invoicesByMonth.get(period.period_start) ?? []
      const openInvoice = all.find(entry => !entry.captured_amount)
      const rows: CatalogRow[] = [
        { id: 'payment-amount', label: t('amount'), value: money(remaining(period)), note: openInvoice?.attempt ? receiptStatus(openInvoice) :
          { label: t(period.due_on < today ? 'lease_rent_past_due' : 'upcoming'), status: period.due_on < today ? 'warning' : 'neutral' } },
        ...(openInvoice?.attempt === 'processing' ? providerRows(openInvoice) : [mark(period)]),
        ...all.filter(entry => entry.captured_amount).map(entry => open(entry.id, historyLabel(entry), { ...tabQuery, rent_action: 'rent_timeline', payment: entry.id })),
      ]
      return { ...timeline, title: titleFor(period.due_on), rows }
    }
    throw new HTTPError({ statusCode: 404, message: t('payment_not_found_on_this_booking') })
  }

  const payable = stay.status === 'confirmed' ? periods : []
  const upcoming = payable.filter(period => remaining(period) > 0 && (period.due_on >= today || isProcessing(period)))
  const pastDue = payable.filter(period => remaining(period) > 0 && period.due_on < today && !isProcessing(period))
  const completedInvoices = activity.filter(payment => payment.captured_amount > 0)
  const offlineReceipts = stay.payments.filter(payment => payment.amount_minor > 0)
  const expenses = activity.filter(payment => payment.one_time_category && !payment.captured_amount)
  const total = (rows: StayLedgerPeriod[]) => rows.reduce((sum, period) => sum + remaining(period), 0)
  const totals = {
    upcoming: total(upcoming) + expenses.reduce((sum, payment) => sum + payment.amount, 0),
    completed: completedInvoices.reduce((sum, payment) => sum + payment.captured_amount, 0) + offlineReceipts.reduce((sum, payment) => sum + payment.amount_minor, 0),
    past_due: total(pastDue),
  }
  const byReceiptDate = [
    ...completedInvoices.map(entry => ({ day: entry.paid_on ?? localDateAt(new Date(entry.created_at), stay.timezone), row: {
      ...open(entry.id, historyLabel(entry), { ...tabQuery, rent_action: 'rent_timeline', payment: entry.id }),
      value: money(entry.captured_amount), lines: entry.paid_on ? [t('lease_rent_paid_outside_on', { date: date(entry.paid_on) })] : [sentLine(entry) ?? t('paid_on_value_1', { value_1: instantDay(Date.parse(entry.created_at) / 1000) }), depositLine(entry)].filter((line): line is string => line !== null), note: receiptStatus(entry),
    } })),
    ...offlineReceipts.map(entry => ({ day: entry.paid_on, row: {
      ...open(entry.id, entry.period_start ? titleFor(periods.find(period => period.period_start === entry.period_start)?.due_on ?? entry.period_start) : t('rent_payment'),
        { ...tabQuery, rent_action: 'rent_timeline', payment: entry.id }),
      value: money(entry.amount_minor), lines: [t('lease_rent_paid_outside_on', { date: date(entry.paid_on) })], note: paidStatus,
    } })),
  ].sort((left, right) => right.day.localeCompare(left.day))
  const periodRows = (tab === 'upcoming' ? upcoming : pastDue).flatMap(period => {
    const pending = invoicesByMonth.get(period.period_start)?.find(entry => !entry.captured_amount && entry.attempt)
    const sent = pending?.attempt === 'processing' ? sentLine(pending) : null
    return [{
      ...open(period.period_start, titleFor(period.due_on), { ...tabQuery, rent_action: 'rent_timeline', period_start: period.period_start }),
      value: money(remaining(period)), note: pending ? receiptStatus(pending) : undefined,
      lines: sent ? [sent] : undefined,
    }, ...isProcessing(period) ? [] : [{ ...mark(period), id: `mark-as-paid-${period.period_start}` }]]
  })
  const historyRows = tab === 'completed' ? byReceiptDate.map(entry => entry.row) : [...periodRows,
    ...(tab === 'upcoming' ? expenses.map(entry => ({
      ...open(entry.id, historyLabel(entry), { ...tabQuery, rent_action: 'rent_timeline', payment: entry.id }),
      value: money(entry.amount), note: receiptStatus(entry), lines: entry.note ? [entry.note] : undefined,
    })) : [])]
  const term = settings.rent_schedule
  const firstDue = term?.first_due_on ?? periods[0]?.due_on
  const lastDay = term?.stopped_on ?? (term?.last_due_on === null ? null : stay.check_out_date)
  const termRows: CatalogRow[] = [
    ...(monthlyRate === null ? [] : [{
      id: 'monthly-rent', label: t('monthly_rent'), value: money(monthlyRate),
      ...(mayEdit ? { ...destination({ ...tabQuery, rent_action: 'rent_notice' }), open_label: t('edit') } : {}),
    }]),
    ...(firstDue ? [{ id: 'rent-payment-date', label: t('lease_rent_payment_date'),
      value: t(term?.second_due_day ? 'lease_rent_two_days' : 'lease_rent_due_day', { day: settings.rent_due_day ?? 1, second: term?.second_due_day ?? 0 }) }] : []),
    { id: 'term-period', label: t('lease_rent_payment_period'), value: lastDay ? formatCalendarRange(stay.check_in_date, lastDay, locale) : t('rent_month_to_month'),
      lines: firstDue ? [t('lease_rent_first_due', { date: date(firstDue) })] : undefined },
    ...(stay.credit_minor ? [{ id: 'credit', label: t('rent_review_credit'), value: money(stay.credit_minor) }] : []),
    { id: 'primary-tenant', label: t('lease_rent_primary_tenant'), value: stay.guest_name ?? undefined, lines: stay.guest_email ? [stay.guest_email] : undefined },
  ]
  return { ...frame,
    ...(mayAsk ? { intro: { rows: [open('request-one-time-payment', t('lease_charge_request'), { ...tabQuery, rent_action: 'one_time' })] } } : {}),
    groups: [
      { id: 'term', label: t('lease_rent_current_term'), card: 'term', before_fields: true },
      { id: 'activity', label: t('lease_rent_activity'), empty_label: t('nothing_recorded_yet') },
      { id: 'options', label: t('lease_rent_options') },
    ],
    filters: tabs.map(value => ({
      value, label: `${t(value === 'upcoming' ? 'upcoming' : 'lease_rent_' + value)}\n${money(totals[value])}`,
      ...destination(value === defaultTab ? {} : { rent_tab: value }),
    })),
    filter_label: t('lease_rent_activity'), filter_style: 'segmented', active_filter: tab, toolbar_after_leading_groups: true,
    rows: [
      ...termRows.map(row => ({ ...row, group: 'term' })),
      ...historyRows.map(row => ({ ...row, group: 'activity' })),
      ...actions.map(row => ({ ...row, group: 'options' })),
    ],
  }
}

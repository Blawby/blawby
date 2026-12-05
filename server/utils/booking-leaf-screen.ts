import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardBookingDetails } from '~/server/utils/dashboard-bookings'
import { readDashboardStayHomes } from '~/server/utils/dashboard-stay-homes'
import { platformText } from '~/shared/platform-locales'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { bookingEditorPath } from '~/shared/messages-contract'
import { STAY_PAYMENT_METHODS, isChannelManagedStay, stayGuestFirstName, stayPaymentMethodLabels } from '~/shared/bookings'
import { isCurrencyCode, currencyFractionDigits, type CurrencyCode } from '~/shared/currencies'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { paymentMoney } from '~/shared/payment-display'
import { formatCalendarDate, localDateAt } from '~/utils/timezone'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'

type Text = (key: string, values?: Record<string, string | number>) => string

const notFound = (message: string) => new HTTPError({ statusCode: 404, message })

/**
 * The small forms of a reservation — its dates, guest, private note, a payment recorded or a refund sent — as catalog documents.
 * Each reads the one reservation read the detail screen reads and writes through the same endpoint the app calls; the version read goes back with the write.
 */
export async function readBookingLeafScreen(event: H3Event, slug: string, bookingId: string, leaf: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const read = await dashboardBookingDetails(event, { orgSlug: slug, bookingId })
  const org = encodeURIComponent(slug)
  const path = `/api/dashboard/bookings/${encodeURIComponent(bookingId)}`
  const back = bookingEditorPath(slug, bookingId)
  const form = (title: string, fields: CatalogField[], commit: Extract<NonNullable<CatalogScreenDocument['commit']>, { kind: 'submit_request' }>, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument =>
    ({ title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), back_to: back, commit, ...extra })
  const text = (key: string, label: string, value: string, more: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'text', value, trim: true, ...more })
  // The business's own stay, or its timed booking: the two reads a reservation has for the people who run it.
  const record = read.booking
  const night = record.unit === 'nights' && 'available_actions' in record && 'version' in record ? record : null
  const timed = record.unit === 'slot' && record.type === 'booking' ? record : null

  if (leaf === 'dates') {
    if (!night) throw notFound('This reservation has no dates to change')
    return form(t('change_reservation'), [
      { key: 'check_in_date', label: t('check_in'), kind: 'date', value: night.check_in_date },
      { key: 'check_out_date', label: t('checkout'), kind: 'date', value: night.check_out_date },
      { key: 'adults', label: t('adults'), kind: 'number', value: String(night.adults), min: 1 },
      { key: 'children', label: t('children'), kind: 'number', value: String(night.children), min: 0 },
    ], { kind: 'submit_request', path: `${path}/move?org=${org}`, method: 'POST', base: { version: night.version }, return_to: back })
  }

  if (leaf === 'guest') {
    if (night && night.channel === 'direct' && night.status !== 'cancelled' && !(night.status === 'pending' && night.respond_by)) {
      return form(t('guest'), [
        text('guest_name', t('name'), night.guest_name ?? '', { max_length: 200 }),
        { key: 'guest_email', label: t('email'), kind: 'text', value: night.guest_email ?? '', trim: true, optional: true, empty_as_null: true, max_length: 254, ...(night.guest_email ? {} : { hint: t('optional') }) },
        { key: 'guest_phone', label: t('phone'), kind: 'phone', value: night.guest_phone ?? '', trim: true, optional: true, empty_as_null: true, max_length: 40, hint: t('optional') },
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
      { key: 'private_notes', label: t('private_note'), kind: 'textarea', value: ('private_notes' in noted ? noted.private_notes : null) ?? '', placeholder: t('add_a_note_for_your_team'), max_length: 2000, optional: true, trim: true },
    ], { kind: 'submit_request', path: `${path}?org=${org}`, method: 'PATCH', base: { version: noted.version }, return_to: back }, { lead: t('only_your_team_can_see_this_note') })
  }

  if (leaf === 'payment') {
    const stay = night && !isChannelManagedStay(night) ? night : null
    const session = timed?.balance ? timed : null
    const currency = stay?.currency ?? session?.balance?.currency
    const timezone = stay?.timezone ?? session?.timezone
    if (!isCurrencyCode(currency) || !timezone) throw notFound(t('this_stay_records_no_payments_here'))
    const periods = stay?.installments ?? null
    const open = (period: { amount_minor: number; paid_minor: number }) => Math.max(period.amount_minor - period.paid_minor, 0)
    const outstanding = periods?.reduce((sum, period) => sum + open(period), 0) ?? 0
    const first = periods?.find(period => period.status !== 'paid')
    const months = periods ? [
      ...periods.map(period => ({ value: period.period_start, label: t('value_1_value_2_left', { value_1: formatCalendarDate(period.period_start, locale), value_2: formatMinorAmount(open(period), currency, locale) }),
        sets: { amount_minor: minorAmountToMajor(open(period), currency) }, body: { period_start: period.period_start } })),
      // One transfer covering several months pays the oldest months first: it names no month.
      { value: 'whole-stay', label: t('whole_stay_oldest_months_first_value_1_left', { value_1: formatMinorAmount(outstanding, currency, locale) }), sets: { amount_minor: minorAmountToMajor(outstanding, currency) }, body: {} },
    ] : null
    const labels = stayPaymentMethodLabels(locale)
    return form(t('record_a_payment'), [
      ...(months ? [{ key: 'period_start', label: t('for'), kind: 'select' as const, value: first?.period_start ?? 'whole-stay', choices: months }] : []),
      { key: 'amount_minor', label: t('amount_value_1', { value_1: currency }), kind: 'money', value: first ? minorAmountToMajor(open(first), currency) : '', signed: true, minor_digits: currencyFractionDigits(currency), hint: t('negative_for_a_refund') },
      { key: 'method', label: t('method'), kind: 'select', value: 'cash', choices: STAY_PAYMENT_METHODS.map(value => ({ value, label: labels[value] })) },
      { key: 'paid_on', label: t('date'), kind: 'date', value: localDateAt(new Date(), timezone) },
      { key: 'reference', label: t('reference'), kind: 'text', value: '', trim: true, optional: true, omit_empty: true },
    ], { kind: 'submit_request', path: `${path}/payments?org=${org}`, method: 'POST', idempotency_key: 'idempotency_key', return_to: back },
    { save_label: t('record_payment'), lead: t('money_you_received_or_refunded_outside_blawby_recording_it_moves_no_money') })
  }

  if (leaf === 'refund') {
    const paymentId = getQuery(event).payment
    const timedRefund = timed
    const payment = !timedRefund || typeof paymentId !== 'string' ? null : timedRefund.payments?.find(entry => entry.payment.id === paymentId)?.payment
    if (!payment || !isCurrencyCode(payment.currency)) throw notFound(t('payment_not_found_on_this_booking'))
    const remaining = payment.captured_amount - payment.refunded_amount
    return form(t('send_a_refund'), [
      { key: 'amount', label: t('amount_value_1', { value_1: payment.currency }), kind: 'money', value: '', minor_digits: currencyFractionDigits(payment.currency as CurrencyCode) },
      { key: 'note', label: t('reason'), kind: 'textarea', value: '', max_length: 500, trim: true, placeholder: t('tell_them_why_you_re_sending_this_refund'),
        hint: t('value_1_will_see_this', { value_1: stayGuestFirstName(timedRefund!.guest_name) ?? '' }) },
    ], { kind: 'submit_request', path: `/api/dashboard/payments/refund?org=${org}`, method: 'POST', base: { action: 'prepare', payment_id: payment.id }, id_key: 'authorization_id',
      return_to: `/dashboard/${org}/earnings/refunds/approve?id={id}` },
    { save_label: t('review_refund'), lead: t('up_to_value_1_can_be_refunded_it_comes_from_your_stripe', { value_1: paymentMoney(remaining, payment.currency, locale) }) })
  }

  throw notFound('Booking screen not found')
}

/** Recording a stay the business took itself: its home, dates, guest, total and, optionally, a payment already received. */
export async function readStayNewScreen(event: H3Event, slug: string, query: Record<string, unknown>): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const { homes, manage } = await readDashboardStayHomes(event, slug)
  if (!manage) throw new HTTPError({ statusCode: 403, message: t('only_owners_and_admins_can_add_stays') })
  const supplied = typeof query.product_id === 'string' ? query.product_id : ''
  if (supplied && !homes.some(home => home.product_id === supplied)) throw notFound(t('that_home_is_not_available_in_this_organization'))
  if (!homes.length) throw notFound(t('add_a_home_in_catalog_before_recording_a_stay'))
  const chosen = homes.find(home => home.product_id === supplied) ?? homes[0]!
  const date = (key: string) => typeof query[key] === 'string' ? query[key] : ''
  const labels = stayPaymentMethodLabels(locale)
  const paid = { field: 'record_payment', values: ['true'] }
  // A home's price is in its own currency, so each currency in use gets its own total and payment amount, shown for its homes.
  const currencies = [...new Set(homes.map(home => home.currency))]
  const priced = (key: string, label: (currency: string) => string, extra: Partial<CatalogField> = {}) => currencies.map((currency): CatalogField => ({
    key, label: label(currency), kind: 'money', value: '', minor_digits: currencyFractionDigits(currency),
    visible_when: [{ field: 'product_id', values: homes.filter(home => home.currency === currency).map(home => home.product_id) }, ...(extra.visible_when ?? [])], ...extra.optional ? { optional: true } : {},
  }))
  return {
    title: t('new_stay'), presentation: dashboardPresentation, rows: [], save_label: t('create_stay'), cancel_label: t('cancel'),
    fields: [
      supplied ? { key: 'product_id', label: t('home'), kind: 'text', value: supplied, display_only: true, disabled: true, display_value: `${chosen.internal_name} · ${chosen.timezone}` }
        : { key: 'product_id', label: t('home'), kind: 'select', value: chosen.product_id, choices: homes.map(home => ({ value: home.product_id, label: home.internal_name })) },
      { key: 'check_in_date', label: t('check_in'), kind: 'date', value: date('check_in_date') },
      { key: 'check_out_date', label: t('checkout'), kind: 'date', value: date('check_out_date') },
      { key: 'arrival_time', label: t('arrival_time'), kind: 'time', value: '', optional: true, empty_as_null: true },
      { key: 'guest_name', label: t('name'), kind: 'text', value: '', trim: true, max_length: 200 },
      { key: 'guest_email', label: t('email'), kind: 'text', value: '', trim: true, optional: true, empty_as_null: true, max_length: 254, hint: t('optional') },
      { key: 'guest_phone', label: t('phone'), kind: 'phone', value: '', trim: true, optional: true, empty_as_null: true, max_length: 40 },
      { key: 'adults', label: t('adults'), kind: 'number', value: '1', min: 1, max: 99 },
      { key: 'children', label: t('children'), kind: 'number', value: '0', min: 0, max: 99 },
      { key: 'infants', label: t('infants'), kind: 'number', value: '0', min: 0, max: 99 },
      ...priced('total_minor', currency => t('stay_total_value_1', { value_1: currency })),
      { key: 'private_notes', label: t('private_note'), kind: 'textarea', value: '', max_length: 2000, optional: true, trim: true, empty_as_null: true, hint: t('only_your_team_sees_this') },
      { key: 'record_payment', label: t('record_a_payment_already_received'), kind: 'toggle', value: 'false', display_only: true },
      ...priced('payment.amount_minor', currency => t('amount_received_value_1', { value_1: currency }), { visible_when: [paid] }),
      { key: 'payment.method', label: t('method'), kind: 'select', value: 'cash', choices: STAY_PAYMENT_METHODS.map(value => ({ value, label: labels[value] })), visible_when: [paid] },
      { key: 'payment.paid_on', label: t('date_received'), kind: 'date', value: localDateAt(new Date(), chosen.timezone), visible_when: [paid] },
      { key: 'payment.reference', label: t('reference'), kind: 'text', value: '', trim: true, optional: true, omit_empty: true, max_length: 200, visible_when: [paid] },
    ],
    commit: { kind: 'submit_request', path: `/api/dashboard/bookings?org=${encodeURIComponent(slug)}`, method: 'POST', idempotency_key: 'idempotency_key', id_key: 'booking.booking_id',
      return_to: `/dashboard/${encodeURIComponent(slug)}/bookings/{id}` },
    lead: t('sleeps_up_to_value_1_guests_excluding_infants', { value_1: Math.max(...homes.map(home => home.max_guests)) }),
    back_to: `/dashboard/${encodeURIComponent(slug)}`,
  }
}

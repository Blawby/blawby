import type { H3Event } from 'nitro'
import { cancellationReasonText } from '~/server/domain/bookings'
import { cloudflareEnv } from '~/server/utils/api-response'
import { applicationLocale } from '~/server/utils/localization'
import { prepareGuestIdentityLink } from '~/server/utils/guest-accounts'
import type { BatchQuery } from '~/server/db'
import { prepareOwnedBuyerRequest } from '~/server/domain/payments/buyer'
import { prepareGuestStay } from '~/server/domain/stays'
import { prepareBuyerBookingDetails } from '~/server/utils/dashboard-booking-details'
import { platformText } from '~/shared/platform-locales'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { ACCOUNT_ACTIVITY_PATH } from '~/shared/account-activity'
import { agreementLabel, agreementStatusLine, type BookingAgreement } from '~/shared/agreements'
import { depositLabel, guestDepositLines, type BookingDeposit } from '~/shared/deposits'
import { stayCheckInMethods, stayCheckoutTasks } from '~/shared/stay-listing'
import { bookedPolicyTerms, stayRefundSentence } from '~/shared/stay-cancellation'
import { isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { formatFormAnswer } from '~/shared/form-questions'
import { bookingPaidRows, paymentRows, paymentStateLabel, refundedBookingLabel } from '~/shared/payment-display'
import { stayPaymentMethodLabels, type StayPaymentMethod } from '~/shared/bookings'
import { formatPostalAddress } from '~/utils/postal-address'
import { resolveBookingPresentation } from '~/server/utils/booking-presentation'
import { formatCalendarDate, formatTime, formatTimestamp } from '~/utils/timezone'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { bookingColumns, paidInPart, PAYMENT_STATUS_KEYS, stayItinerary, timedItinerary } from '~/server/utils/booking-detail-screen'
import { agreementSignScreen } from '~/server/utils/booking-agreement-screen'
import type { CatalogItinerary, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'

type Text = (key: string, values?: Record<string, string | number>) => string
type SessionUser = { id: string; email: string; emailVerified: boolean; isAnonymous?: boolean | null }
type Owned = Awaited<ReturnType<ReturnType<typeof prepareOwned>['read']>>

/**
 * The account's own reservation by its activity ID, as statements: a stay as the guest reads it, or a timed booking as its buyer reads it. The
 * account is the session's user as SQL, so the reservation rides in the session's own batch. A tenant's browser can create an anonymous request
 * after the guest signed in here, so the verified-email link goes first; `read` takes the user the session named.
 */
function prepareOwned(event: H3Event, account: string | BatchQuery, activityId: string) {
  const user = typeof account === 'string' ? { query: '?', params: [account] } : account
  const link = prepareGuestIdentityLink(user)
  const plan = prepareOwnedBuyerRequest(user, activityId, 'conversation')
  const booking = prepareBuyerBookingDetails(activityId, user, applicationLocale(event))
  const stay = prepareGuestStay(user, activityId)
  const reads = [plan.query, ...booking.queries, ...stay.queries]
  return {
    queries: [...link.queries, ...reads],
    async read(sessionUser: SessionUser, results: D1Result[]) {
      const env = cloudflareEnv(event)
      const [request, ...rows] = await link.finish(env.DB, sessionUser.id, results.slice(0, link.queries.length), reads) ?? results.slice(link.queries.length)
      const viewer = { userId: sessionUser.id, verifiedEmail: sessionUser.emailVerified ? sessionUser.email : null }
      const owned = plan.read(request!)
      return owned.unit === 'nights'
        ? { owned, guestStay: await stay.read(env, rows.slice(booking.queries.length), viewer), record: null }
        : { owned, guestStay: null, record: await booking.read(env.DB, env, rows.slice(0, booking.queries.length), viewer) }
    },
  }
}

/** The signing screen for the agreement the account was asked to sign. */
export function prepareAccountAgreementSign(event: H3Event, account: string | BatchQuery, activityId: string) {
  const plan = prepareOwned(event, account, activityId)
  return { queries: plan.queries, async read(user: SessionUser, results: D1Result[]) {
    const { owned, guestStay, record } = await plan.read(user, results)
    const locale = applicationLocale(event)
    const agreement = guestStay ? guestStay.stay.agreement : record.agreement
    return agreementSignScreen(locale, { agreement, conversation: owned.conversation_id, back: `${ACCOUNT_ACTIVITY_PATH}/booking/${encodeURIComponent(activityId)}` })
  } }
}

/**
 * One reservation as the account that booked it reads it: a stay or a timed booking, with its own cancel, its own payment and no team controls.
 * The same read the app decodes, composed into a catalog document; every action is a row that sends the request its own endpoint takes.
 */
export function prepareAccountBookingScreen(event: H3Event, account: string | BatchQuery, activityId: string) {
  const plan = prepareOwned(event, account, activityId)
  return { queries: plan.queries, read: async (user: SessionUser, results: D1Result[]) => accountBookingScreen(event, activityId, await plan.read(user, results)) }
}

function accountBookingScreen(event: H3Event, activityId: string, { owned, guestStay, record }: Owned): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const tx: Text = (key, values) => platformText(locale, key, values)
  const isStay = owned.unit === 'nights'
  const base = `${ACCOUNT_ACTIVITY_PATH}/booking/${encodeURIComponent(activityId)}`
  const messages = owned.conversation_id ? `/dashboard/account/messages/${encodeURIComponent(owned.conversation_id)}` : null
  const day = (date: string) => formatCalendarDate(date, locale, { weekday: 'short', month: 'short', day: 'numeric' })
  const rows: CatalogRow[] = []
  const add = (row: CatalogRow) => { rows.push(row) }
  const request = (path: string, body: Record<string, unknown>, label: string, confirm?: { title: string; detail: string; confirm_label: string; cancel_label: string }, extra: { open_response_url?: string } = {}): NonNullable<CatalogRow['action']> =>
    ({ kind: 'request', label, requests: [{ path, method: 'POST', body }], ...(confirm ? { confirm } : {}), ...extra })
  const agreementRows = (agreement: BookingAgreement | null | undefined, kind: Parameters<typeof agreementLabel>[0]) => {
    if (!agreement) return
    add({ id: 'agreement', group: 'agreement', label: agreement.label ?? agreementLabel(kind, false, locale), icon: 'i-lucide-file-text', value: agreementStatusLine(agreement, locale), external_url: agreement.signed_url ?? agreement.url })
    if (agreement.can_sign) add({ id: 'sign', group: 'agreement', label: t('sign'), icon: 'i-lucide-pen-line', to: `${base}/agreement/sign` })
  }
  const depositRow = (deposit: BookingDeposit | null | undefined, kind: Parameters<typeof depositLabel>[0]) => {
    if (!deposit) return
    const { currency } = deposit
    if (!isCurrencyCode(currency)) throw new Error(t('unsupported_deposit_currency_value_1', { value_1: currency }))
    const lines = guestDepositLines(deposit, kind, minor => formatMinorAmount(minor, currency, locale), locale)
    if (lines) add({ id: 'deposit', group: 'agreement', label: depositLabel(kind, locale), icon: 'i-lucide-shield-check', value: lines.status, ...(lines.terms ? { lines: [lines.terms] } : {}) })
  }
  const labels: Record<string, string> = { changes: '', when: '', shortcuts: '', actions: '', checking_out: t('checkout_instructions'), details: t('reservation_details'), agreement: '', getting_there: t('getting_there'), checking_in: t('checking_in'), rules: t('rules_and_instructions'), host: '', party: t('who_s_coming'), payments: t('payment_info'), support: t(isStay ? 'contact_your_host' : 'contact') }
  const finish = (gallery: string[], itinerary: CatalogItinerary | null, party: { count: number; label: string } | null, phone: string | null): CatalogScreenDocument => {
    if (itinerary) add({ id: 'itinerary', group: 'actions', label: t('get_a_pdf_for_visa_purposes'), icon: 'i-lucide-file-text', action: { kind: 'print_itinerary', label: t('get_a_pdf_for_visa_purposes') } })
    if (messages) add({ id: 'message', group: 'support', label: isStay ? tx('stay.message_host') : t('message'), icon: 'i-lucide-message-circle', to: messages })
    if (phone) add({ id: 'call', group: 'support', label: isStay ? t('call_value_1', { value_1: tx('vertical.host_noun') }) : t('call'), icon: 'i-lucide-phone', external_url: `tel:${phone}` })
    const hostName = rows.find(row => row.id === 'host')?.label
    const hostSummary = hostName && (isStay ? t('hosted_by_value_1', { value_1: hostName }) : hostName)
    if (isStay && hostSummary) labels.host = hostSummary
    const summary = rows.find(row => row.id === 'summary')
    if (summary && hostSummary) summary.summary = [hostSummary, summary.summary].filter(Boolean).join('\n')
    const guest = rows.find(row => row.id === 'guest')
    if (summary && guest) Object.assign(summary, { avatars: [{ label: guest.label, image: guest.image ?? null }], ...(party && party.count > 1 ? { avatars_more: { label: `+${party.count - 1}`, spoken: party.label } } : {}) })
    // Shortcuts under the dates to each section the reservation has, as Vue's: each scrolls to its section.
    const has = (group: string) => rows.some(row => row.group === group)
    const shortcut = (id: string, label: string, icon: string, summary: string | undefined, jump: string) => { if (has(jump)) add({ id: `go-${id}`, group: 'shortcuts', label, icon, ...(summary ? { summary } : {}), jump }) }
    shortcut('getting_there', t('getting_there'), 'i-lucide-map-pin', rows.find(row => row.id === 'address')?.label ?? rows.find(row => row.id === 'location')?.label, 'getting_there')
    shortcut('checking_in', t('how_to_get_inside'), 'i-lucide-key-round', t('easy_check_in_details'), 'checking_in')
    shortcut('rules', t('house_rules'), 'i-lucide-book-open', t('smooth_stay_details'), 'rules')
    shortcut('checking_out', t('checkout_details'), 'i-lucide-door-open', t('how_to_check_out'), 'checking_out')
    shortcut('support', t('get_help'), 'i-lucide-life-buoy', undefined, 'support')
    return { title: t('reservation_b456e6'), presentation: dashboardPresentation, fields: [], rows, ...(itinerary ? { itinerary } : {}), ...(gallery.length ? { gallery: { label: t('photos'), urls: gallery, previous_label: t('previous_photo'), next_label: t('next_photo') } } : {}),
      groups: ['summary', 'changes', 'when', 'shortcuts', 'actions', 'party', 'details', 'agreement', 'getting_there', 'checking_in', 'checking_out', 'rules', 'host', 'payments', 'support'].map(id => ({ id, label: labels[id] ?? '' })) }
  }

  if (isStay) {
    const { stay, home, cancellation, payment_processing: processing } = guestStay!
    if (!isCurrencyCode(stay.currency)) throw new Error(t('unsupported_stay_currency_value_1', { value_1: String(stay.currency) }))
    const currency = stay.currency
    const money = (minor: number) => `${minor < 0 ? '−' : ''}${formatMinorAmount(Math.abs(minor), currency, locale)}`
    const stayNights = (Date.parse(stay.check_out_date) - Date.parse(stay.check_in_date)) / 86_400_000
    const actions = stay.available_actions
    const guide = home.arrival_guide
    const status = processing ? tx('payment.processing') : stay.request_status === 'awaiting_payment' ? tx('stay.awaiting_payment') : stay.request_status === 'awaiting_approval' ? tx('stay.awaiting_approval')
      : stay.status === 'cancelled' ? t('cancelled') : stay.status === 'pending' ? t('awaiting_review') : stay.ongoing_rent ? t('rent_month_to_month') : null
    add({ id: 'summary', group: 'summary', heading: true, label: home.name, ...(status ? { summary: status } : {}) })
    if (home.host) add({ id: 'host', group: 'host', label: home.host.name, avatar: true, image: home.host.photo_url })
    if (stay.guest_name) add({ id: 'guest', group: 'party', label: stay.guest_name, image: stay.guest_image_url, avatar: true })
    if (actions.includes('pay') || actions.includes('view_payment')) {
      const label = tx(actions.includes('view_payment') ? 'payment.view_payment' : 'payment.continue_to_pay')
      const pay = `/api/account/bookings/${encodeURIComponent(stay.id)}/pay`
      const review = actions.includes('pay') ? guestStay!.voucher?.review : null
      if (review) {
        add({ id: 'price', group: 'summary', label: platformText(locale, 'cms_metadata.stay.total_for_nights', { count: stayNights }), value: money(stay.total_minor) })
        if (review.voucher_minor) add({ id: 'voucher', group: 'summary', label: tx('gift_vouchers.paid_by_voucher'), value: money(-review.voucher_minor) })
        else add({ id: 'voucher', group: 'summary', label: tx('gift_vouchers.pay_by_card') })
        if (review.tax_minor) add({ id: 'tax', group: 'summary', label: tx('payment.tax'), value: money(review.tax_minor) })
        add({ id: 'due', group: 'summary', label: tx('payment.total'), value: money(review.card_minor), ...(review.tax_included_minor ? { lines: [tx('payment.tax_included', { amount: money(review.tax_included_minor) })] } : {}) })
      }
      // A voucher's booking has no card page to show its tax, so the guest reads it here first and then confirms.
      if (actions.includes('pay') && guestStay!.voucher && !review) add({ id: 'pay', group: 'summary', label, icon: 'i-lucide-credit-card', action: request(pay, { review: true }, label) })
      else {
        const confirm = review?.card_minor === 0 ? tx('payment.confirm') : label
        add({ id: 'pay', group: 'summary', label: confirm, icon: 'i-lucide-credit-card', action: request(pay, {}, confirm, undefined, { open_response_url: 'pay_url' }) })
      }
    }
    const arrives = [day(stay.check_in_date), home.check_in_time ? formatTime(home.check_in_time, locale) : ''].filter(Boolean).join('\n')
    const leaves = [day(stay.check_out_date), home.check_out_time ? formatTime(home.check_out_time, locale) : ''].filter(Boolean).join('\n')
    add(bookingColumns({ id: 'when', group: 'when', columns: [{ label: t('check_in'), value: arrives }, ...(stay.ongoing_rent ? [] : [{ label: t('checkout'), value: leaves }])] }))
    if (actions.includes('request_change') && messages) add({ id: 'change', group: 'actions', label: t('change_reservation'), icon: 'i-lucide-pencil', to: `${messages}?intent=booking-change` })
    const policy = stay.cancellation_policy ? bookedPolicyTerms(stay.cancellation_policy, 'guest', locale) : null
    if (actions.includes('contact_host_cancel') && messages) add({ id: 'cancel', group: 'actions', label: t('cancel_reservation'), icon: 'i-lucide-ban', to: messages,
      ...(guestStay!.cancellation_error ? { summary: t('contact_your_host_to_cancel_this_reservation') } : {}) })
    else if (actions.some(action => action === 'withdraw' || action === 'cancel')) {
      const pending = actions.includes('withdraw')
      let detail = ''
      if (!pending && cancellation) {
        const sentence = stayRefundSentence(cancellation, cancellation.policy, locale, money)
        detail = t(sentence.key, sentence.values)
      }
      const label = pending ? tx('stay.withdraw_request') : t('cancel_reservation')
      add({ id: 'cancel', group: 'actions', label, icon: 'i-lucide-ban',
        action: request(`/api/account/bookings/${encodeURIComponent(stay.id)}/cancel`, { version: stay.version }, label,
          { title: pending ? tx('stay.withdraw_request_title') : t('cancel_your_stay'), detail, confirm_label: pending ? tx('stay.withdraw_request') : t('cancel_stay'), cancel_label: pending ? tx('stay.keep_request') : t('keep_stay') }) })
    }
    if (messages) add({ id: 'manage_guests', group: 'details', label: t('manage_value_1', { value_1: t('guests_21d1f8') }), icon: 'i-lucide-users-round', to: `${messages}?manage=guests` })
    const guests = stay.party_size ?? stay.adults + stay.children
    const partyLabel = tx('cms_metadata.stay.value_guest_value_guests', { count: guests, value: guests })
    add({ id: 'party', group: 'party', label: partyLabel })
    add({ id: 'code', group: 'details', label: t('confirmation_code'), value: stay.channel_booking_id ?? stay.id.slice(0, 8).toUpperCase(), copy_value: stay.channel_booking_id ?? stay.id.slice(0, 8).toUpperCase() })
    if (policy) add({ id: 'policy', group: 'details', label: t('cancellation_policy'), value: policy.label, lines: [...policy.terms] })
    if (stay.cancellation_reason) add({ id: 'cancellation_reason', group: 'details', label: t('cancellation_reason'), value: cancellationReasonText(stay.cancellation_reason, locale) })
    for (const answer of stay.answers) add({ id: `answer-${answer.question_id}`, group: 'details', label: answer.label, value: formatFormAnswer(answer, { yes: t('yes'), no: t('no') }) })
    agreementRows(stay.agreement, 'stay')
    depositRow(stay.deposit, 'stay')
    const address = home.location?.address ? formatPostalAddress(home.location.address) : null
    if (address) add({ id: 'address', group: 'getting_there', label: address, icon: 'i-lucide-copy', copy_value: address, value: t('copy_address') })
    if (home.location?.maps_url) add({ id: 'directions_link', group: 'getting_there', label: t('get_directions'), icon: 'i-lucide-map-pin', external_url: home.location.maps_url })
    if (guide?.directions) add({ id: 'directions', group: 'getting_there', label: t('directions_from_your_host'), value: guide.directions })
    if (guide?.check_in_method) add({ id: 'method', group: 'checking_in', label: t('check_in_method'), value: stayCheckInMethods(locale)[guide.check_in_method].label })
    if (guide?.check_in_instructions || guide?.check_in_photo_urls.length) add({ id: 'instructions', group: 'checking_in', label: t('how_to_get_inside'),
      ...(guide.check_in_instructions ? { value: guide.check_in_instructions } : {}), ...(guide.check_in_photo_urls.length ? { photos: guide.check_in_photo_urls } : {}) })
    if (guide?.wifi_network || guide?.wifi_password) add({ id: 'wifi', group: 'checking_in', label: t('wi_fi'), lines: [guide.wifi_network, guide.wifi_password].filter((line): line is string => Boolean(line)) })
    const tasks = stayCheckoutTasks(locale)
    for (const [index, step] of (guide?.checkout_instructions ?? []).entries()) add({ id: `checkout-${index}`, group: 'checking_out', label: tasks[step.task].label, icon: tasks[step.task].icon, ...(step.details ? { value: step.details } : {}) })
    if (guide?.house_manual) add({ id: 'manual', group: 'rules', label: t('house_manual'), value: guide.house_manual })
    if (home.house_rules.length) add({ id: 'rules', group: 'rules', label: t('house_rules'), lines: home.house_rules })
    if (home.safety.length) add({ id: 'safety', group: 'rules', label: t('safety_and_property'), lines: home.safety })
    if (home.host?.bio) add({ id: 'host_bio', group: 'host', label: t('about_your_host'), value: home.host.bio })
    for (const coHost of home.co_hosts) add({ id: `co-${coHost.name}`, group: 'host', label: t('co_host'), value: coHost.name, ...(coHost.bio ? { lines: [coHost.bio] } : {}) })
    const channel = stay.channel
    if (!stay.ongoing_rent) add({ id: 'total', group: 'payments', label: platformText(locale, 'cms_metadata.stay.total_for_nights', { count: stayNights }), value: money(stay.total_minor), ...(channel === 'direct' && stay.payment_status ? { lines: [refundedBookingLabel(stay, locale) ?? t(PAYMENT_STATUS_KEYS[stay.payment_status])] } : {}) })
    if (channel === 'direct') {
      const split = stay.ongoing_rent || paidInPart(stay)
      if (split || stay.refunded_minor > 0) for (const row of bookingPaidRows(stay, locale)) add({ id: row.id, group: 'payments', label: row.label, value: money(row.minor) })
      if (split) add({ id: 'balance', group: 'payments', label: t('balance'), value: money(stay.balance_minor) })
    }
    for (const period of stay.installments ?? []) add({ id: `period-${period.period_start}`, group: 'payments', label: `${day(period.period_start)} – ${day(new Date(Date.parse(`${period.period_end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10))}`,
      lines: [`${t('due_value_1', { value_1: day(period.due_on) })} · ${t(period.status)}`], value: period.status === 'partial' ? t('value_1_of_value_2', { value_1: money(period.paid_minor), value_2: money(period.amount_minor) }) : money(period.amount_minor) })
    for (const online of stay.online_payments.filter(entry => entry.receipt_url)) add({ id: online.payment_id, group: 'payments', label: t('receipt_value_1', { value_1: formatTimestamp(online.created_at, locale, stay.timezone, { dateStyle: 'medium' }) }), icon: 'i-lucide-receipt-text', external_url: online.receipt_url })
    return finish(home.photo_urls, stay.status === 'confirmed' && stay.owner === 'app' && !stay.ongoing_rent ? stayItinerary(stay, home, stay.channel_booking_id ?? stay.id.slice(0, 8).toUpperCase()) : null, { count: guests, label: partyLabel }, home.contact_phone)
  }

  if (!record || !record.product_kind || record.type !== 'booking') throw new Error('The booking has no product')
  const copy = getVerticalCopy(record.vertical, locale)
  const noun = resolveBookingPresentation(record.product_kind, record.vertical, locale).noun
  const actions = record.available_actions
  const status = record.status === 'cancelled' ? t('cancelled') : record.status === 'pending' ? t('awaiting_review') : null
  add({ id: 'summary', group: 'summary', heading: true, label: record.product_kind === 'table' ? record.location_title : record.name, ...(status ? { summary: status } : {}) })
  if (record.host) add({ id: 'host', group: 'host', label: record.host.name, avatar: true, image: record.host.photo_url })
  if (record.guest_name) add({ id: 'guest', group: 'party', label: record.guest_name, image: record.guest_image_url, avatar: true })
  if (record.pending_change && record.conversation_id) {
    add({ id: 'pending-lead', group: 'changes', label: t('value_1_requested_a_change', { value_1: record.organization_name }) })
    for (const [label, terms] of [[tx('booking.change_before'), record.pending_change.before], [tx('booking.change_proposed'), record.pending_change.after]] as const) {
      add({ id: `pending-${label}`, group: 'changes', label, lines: [terms.when_label, terms.location_title, `${terms.party_size} ${terms.party_size === 1 ? copy.guestLabel : copy.guestsLabelPlural}`, terms.assigned_member_name ?? tx('booking.change_unassigned')] })
    }
    for (const decision of ['accept', 'decline'] as const) {
      const label = tx(`booking.change_${decision}`)
      add({ id: `pending-${decision}`, group: 'changes', label, icon: decision === 'accept' ? 'i-lucide-check' : 'i-lucide-x',
        action: request(`/api/public/booking-changes/${encodeURIComponent(record.conversation_id)}/${encodeURIComponent(record.pending_change.message_id)}`, { decision }, label) })
    }
    add({ id: 'pending-waiting', group: 'changes', label: t('your_booking_stays_unchanged_until_you_accept') })
  }
  const time = record.booking_time ? `${formatTime(record.booking_time, locale)}${record.booking_end_time ? ` – ${formatTime(record.booking_end_time, locale)}` : ''}` : null
  add(bookingColumns({ id: 'when', group: 'when', columns: [{ label: t('date'), value: day(record.booking_date) }, ...(time ? [{ label: t('time'), value: time }] : [])] }))
  if (actions.includes('request_change') && messages) add({ id: 'change', group: 'actions', label: t('change_value_1', { value_1: noun }), icon: 'i-lucide-pencil', to: `${messages}?intent=booking-change` })
  if (actions.includes('retry_cancel') || actions.includes('cancel')) {
    const label = actions.includes('retry_cancel') ? t('retry_deposit_refund') : t('cancel_value_1', { value_1: noun })
    const refundable = (record.payments ?? []).reduce((sum, entry) => sum + entry.payment.captured_amount - entry.payment.refunded_amount, 0)
    const detail = [t('value_1_is_told_the_value_2_was_cancelled', { value_1: record.organization_name, value_2: noun }),
      refundable > 0 && record.guest_cancel_refunds ? t('your_payment_is_refunded_in_full') : refundable > 0 ? t('free_cancellation_has_closed_so_your_payment_won_t_be_refunded') : '',
      t('this_cannot_be_undone')].filter(Boolean).join(' ')
    add({ id: 'cancel', group: 'actions', label, icon: actions.includes('retry_cancel') ? 'i-lucide-refresh-cw' : 'i-lucide-ban',
      action: request(`/api/account/bookings/${encodeURIComponent(owned.booking_id)}/cancel`, { version: record.version }, label,
        { title: t('cancel_value_1', { value_1: noun }), detail, confirm_label: t('cancel_value_1', { value_1: noun }), cancel_label: t('keep_value_1', { value_1: noun }) }) })
  }
  if (messages) add({ id: 'manage_guests', group: 'details', label: t('manage_value_1', { value_1: copy.guestsLabelPlural }), icon: 'i-lucide-users-round', to: `${messages}?manage=${record.vertical === 'service' ? 'clients' : 'guests'}` })
  const party = record.party_size === null ? null : { count: record.party_size, label: resolveBookingPresentation(record.product_kind, record.vertical, locale).formatCount(record.party_size) }
  if (party) add({ id: 'party', group: 'party', label: party.label })
  add({ id: 'code', group: 'details', label: t('confirmation_code'), value: owned.booking_id.slice(0, 8).toUpperCase(), copy_value: owned.booking_id.slice(0, 8).toUpperCase() })
  const policy = record.policy?.items.find(item => item.id === 'cancellation')?.text
  if (policy) add({ id: 'policy', group: 'details', label: t('cancellation_policy'), value: policy })
  if (record.notes) add({ id: 'requests', group: 'details', label: t('your_requests'), value: record.notes })
  for (const answer of record.answers) add({ id: `answer-${answer.question_id}`, group: 'details', label: answer.label, value: formatFormAnswer(answer, { yes: t('yes'), no: t('no') }) })
  agreementRows('agreement' in record ? record.agreement : undefined, record.product_kind)
  depositRow('deposit' in record ? record.deposit : null, record.product_kind)
  if (record.location_title && record.product_kind !== 'table') add({ id: 'location', group: 'getting_there', label: record.location_title })
  if (record.location_address) add({ id: 'address', group: 'getting_there', label: record.location_address, icon: 'i-lucide-copy', copy_value: record.location_address, value: t('copy_address') })
  if (record.location_maps_url) add({ id: 'directions_link', group: 'getting_there', label: t('get_directions'), icon: 'i-lucide-map-pin', external_url: record.location_maps_url })
  if (record.host?.bio) add({ id: 'host_bio', group: 'host', label: t('about_value_1', { value_1: record.host.name }), value: record.host.bio })
  const methods = stayPaymentMethodLabels(locale)
  const balance = record.balance
  if (balance && isCurrencyCode(balance.currency)) {
    const money = (minor: number) => `${minor < 0 ? '−' : ''}${formatMinorAmount(Math.abs(minor), balance.currency as never, locale)}`
    add({ id: 'total', group: 'payments', label: t('total'), value: money(balance.total_minor) })
    for (const row of bookingPaidRows(balance, locale)) add({ id: row.id, group: 'payments', label: row.label, value: money(row.minor) })
    add({ id: 'balance', group: 'payments', label: t('due_at_the_start'), value: money(balance.owed_minor) })
    for (const receipt of balance.payments) add({ id: receipt.id, group: 'payments', label: `${money(receipt.amount_minor)} · ${methods[receipt.method as StayPaymentMethod]}`, summary: `${formatCalendarDate(receipt.paid_on, locale)}${receipt.reference ? ` · ${receipt.reference}` : ''}` })
  }
  for (const entry of record.payments ?? []) {
    add({ id: entry.payment.id, group: 'payments', label: paymentStateLabel(entry.payment, locale), icon: 'i-lucide-receipt-text' })
    rows.push(...paymentRows(entry, locale, record.timezone))
  }
  return finish(record.resource_photo_urls, record.vertical === 'service' ? null : timedItinerary(record, owned.booking_id.slice(0, 8).toUpperCase()), party, record.contact_phone)
}

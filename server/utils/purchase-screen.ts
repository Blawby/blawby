import type { H3Event } from 'nitro'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { groupMediaPlacements } from '~/server/utils/media-asset-manager'
import { cfImageVariant } from '~/utils/cf-image'
import { HTTPError } from 'nitro'
import { applicationLocale } from '~/server/utils/localization'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { cloudflareEnv } from '~/server/utils/api-response'
import { BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import { preparePurchaseDetails } from '~/server/utils/dashboard-booking-details'
import { orderActionCapabilities, orderReceiptAccess, orderRecordFromRow, orderRecordQuery } from '~/server/domain/goods'
import { membershipPaymentsQuery, recordedMembership } from '~/server/domain/memberships'
import { refundScreen } from '~/server/utils/booking-leaf-screen'
import { bookedDays, DISPUTE_STATUS, paidDays } from '~/server/utils/earnings-screen'
import { stripeDashboardRow } from '~/server/utils/payments-screen'
import { paymentDestinationFrom, paymentDestinationQuery, type PaymentDestinationRow } from '~/server/domain/payments/earnings'
import { readFeeReturns } from '~/server/domain/payments/fee-treatment'
import type { CaptureBalance, PaymentFeeCredit } from '~/shared/earnings-display'
import { platformText } from '~/shared/platform-locales'
import { resolveBookingPresentation } from '~/server/utils/booking-presentation'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { stayGuestFirstName } from '~/shared/bookings'
import { pickupOrderStatus, shippingAddressLines } from '~/shared/goods'
import { formatMinorAmount } from '~/shared/prices'
import { paymentHistoryMoney, paymentMoney, paymentReceiptLabel, paymentRows, purchaseStateLabel } from '~/shared/payment-display'
import { stayNightlyGroups } from '~/shared/stay-listing'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { purchaseScreenEndpoint } from '~/shared/catalog-routes'
import { workspaceOperationsReadPermission, workspaceOperationsUpdatePermission } from '~/utils/organization-access'
import { formatCalendarDate, formatTimestamp, isValidCalendarDate, localDateAt } from '~/utils/timezone'

type Text = (key: string, values?: Record<string, string | number>) => string

/**
 * A purchase the business received, as one pane: its buyer, the membership or order it paid for, and its payments with their refunds, read in the
 * page's one batch. A membership is drawn from its recorded payments; Stripe's dashboard holds the subscription itself. The detail and its two
 * small forms (ship the order, send a refund) read the same rows. `query` is the document's own: the payment a refund is for.
 */
export function purchaseScreenPane(event: H3Event, slug: string, paymentId: string, leaf: string, query: URLSearchParams): MemberPane<CatalogScreenDocument> {
  const organization = { sql: BATCH_VIEWER.organization }
  const purchase = preparePurchaseDetails(cloudflareEnv(event), { organizationId: organization }, paymentId)
  const selected = purchase.queries[0]!
  const statements = [
    ...purchase.queries,
    // The order is the one the purchase's conversation placed, as the guest's thread names it.
    { query: `WITH selected_purchase AS (${selected.query}) ${orderRecordQuery(organization, { conversationId: { sql: '(SELECT conversation_id FROM selected_purchase)' } }).query}`, params: selected.params },
    paymentDestinationQuery(organization, paymentId),
    { query: `SELECT d.id, d.amount, d.currency, d.status, d.evidence_due_at FROM payments p JOIN payment_disputes d ON d.payment_id = p.id
      WHERE p.organization_id = ${organization.sql} AND p.id = ? ORDER BY d.updated_at DESC, d.id DESC`, params: [paymentId] },
    membershipPaymentsQuery({ query: organization.sql }, { query: `(SELECT subject_id FROM payments WHERE organization_id = ${organization.sql} AND id = ? AND subject_type = 'membership')`, params: [paymentId] }),
  ]
  return { slug, statements, read: async ({ organization, rows }) => {
    if (!await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['read'] } })) {
      throw new HTTPError({ statusCode: 403, message: 'Payments access is required' })
    }
    const [orderRows, destinationRows, disputeRows, membershipRows] = rows.slice(purchase.queries.length)
    const details = await purchase.read(rows.slice(0, purchase.queries.length))
    const [order, canUpdate, canRefund, canManageStripe, disputes] = await Promise.all([
      !details.membership_id && details.conversation_id && await roleAllows({ organizationId: organization.id, role: organization.role, permissions: workspaceOperationsReadPermission })
        ? (async () => { const found = orderRecordFromRow(orderRows!.results[0]); return found && (await orderReceiptAccess(organization)).project(found) })() : null,
      roleAllows({ organizationId: organization.id, role: organization.role, permissions: workspaceOperationsUpdatePermission }),
      roleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['refund'] } }),
      roleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['integration'] } }),
      leaf === 'detail' && await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['disputes'] } })
        ? disputeRows!.results as Array<{ id: string; amount: number; currency: string; status: string; evidence_due_at: string | null }> : [],
    ])
    return purchaseDocument(event, slug, paymentId, leaf, query, {
      purchase: details, order, canUpdate, canRefund, canManageStripe, disputes,
      membership: details.membership_id ? recordedMembership(membershipRows!) : null,
      destination: paymentDestinationFrom(destinationRows!.results[0], slug, paymentId), booked: destinationRows!.results[0] as PaymentDestinationRow, vertical: organization.vertical,
    })
  } }
}

function purchaseDocument(event: H3Event, slug: string, paymentId: string, leaf: string, query: URLSearchParams, { purchase, order, canUpdate, canRefund, canManageStripe, disputes, membership, destination, booked, vertical }: {
  purchase: Awaited<ReturnType<ReturnType<typeof preparePurchaseDetails>['read']>>; order: ReturnType<typeof orderRecordFromRow>; canUpdate: boolean; canRefund: boolean; canManageStripe: boolean
  disputes: Array<{ id: string; amount: number; currency: string; status: string; evidence_due_at: string | null }>; membership: ReturnType<typeof recordedMembership> | null; destination: { to: string }; booked: PaymentDestinationRow; vertical: string | null
}): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const tx: Text = (key, values) => platformText(locale, key, values)
  const org = encodeURIComponent(slug)
  const base = `/dashboard/${org}/bookings/payment/${encodeURIComponent(paymentId)}`
  const link = (name: string, query: Record<string, string> = {}): Pick<CatalogRow, 'to' | 'document'> =>
    ({ to: `${base}/${name}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`, document: { kind: 'catalog_screen', endpoint: purchaseScreenEndpoint(slug, paymentId, name, query) } })

  const capabilities = orderActionCapabilities(order, canUpdate)

  if (leaf === 'refund') {
    const paid = purchase.payments?.find(entry => entry.payment.id === (query.get('payment') ?? paymentId))
    if (!paid) throw new HTTPError({ statusCode: 404, message: t('payment_not_found_on_this_booking') })
    if (!booked.booking_id) return refundScreen(locale, slug, base, paid.payment, { name: paid.payer_name, image: purchase.guest_image_url })
    const trip = [bookedDays(booked, locale, true), booked.party_size === null ? null : resolveBookingPresentation(booked.booked_kind!, vertical, locale).formatCount(booked.party_size)].filter(Boolean).join(' • ')
    return refundScreen(locale, slug, base, paid.payment, { name: booked.guest_name, image: booked.guest_image_url, listing: booked.booked_name ?? purchase.name, trip })
  }
  if (leaf === 'fulfil') {
    if (!order || !capabilities.can_fulfill_order || order.delivery_method !== 'shipping') throw new HTTPError({ statusCode: 404, message: t('this_order_could_not_be_found') })
    const field = (key: string, label: string, more: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'text', value: '', trim: true, omit_empty: true, optional: true, ...more })
    return { title: t('mark_as_shipped'), presentation: dashboardPresentation, rows: [], save_label: t('mark_as_shipped'), cancel_label: t('cancel'), back_to: base,
      fields: [field('carrier', t('carrier'), { placeholder: t('carrier_such_as_thailand_post_ems'), optional: false, omit_empty: undefined }),
        field('tracking_number', t('tracking_number'), { placeholder: t('tracking_number') }),
        field('tracking_url', t('tracking_link'), { placeholder: t('tracking_link_optional') })],
      commit: { kind: 'submit_request', path: `/api/dashboard/orders/${encodeURIComponent(order.id)}/fulfill?org=${org}`, method: 'POST', return_to: base } }
  }
  if (leaf !== 'detail') throw new HTTPError({ statusCode: 404, message: 'This purchase has no such screen' })

  const rows: CatalogRow[] = []
  const add = (row: CatalogRow) => { rows.push(row) }
  // A stored day reads as itself; an instant reads as the day it was in the purchase's zone.
  const day = (at: string, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) =>
    formatCalendarDate(isValidCalendarDate(at) ? at : localDateAt(new Date(at), purchase.timezone), locale, options)
  const paid = purchase.payments?.[0]
  const state = paid ? purchaseStateLabel(paid.payment, order?.gift_voucher ?? null, locale) : null, madeOn = formatTimestamp(purchase.created_at, locale, purchase.timezone, { dateStyle: 'medium' })
  // A booking's payment reads as Airbnb's payout: what the business receives of it, then a card of its state and receipt, and one of the guest, when and where they stay, the confirmation code that opens the booking, and what the amount is made of.
  const booking = booked.booking_id
  const received = paid && paymentMoney(paid.payment.captured_amount ? booked.net_amount : paid.payment.amount, paid.payment.currency, locale)
  if (booking && paid) {
    const whole = paid.payment.captured_amount > 0 && paid.payment.refunded_amount === paid.payment.captured_amount
    add({ id: 'amount', group: 'amount', heading: true, portrait: true, label: received!, icon: whole ? 'i-lucide-undo-2' : 'i-lucide-credit-card', ...(paid.payment.captured_amount && !whole ? { status: 'success' as const } : {}) })
    const guest = booked.guest_name ?? purchase.guest_name, home = booked.booked_name ?? purchase.name
    add({ id: 'state', group: 'state', label: state!, summary: madeOn, ...(paid.payment.receipt_url ? { external_url: paid.payment.receipt_url, open_label: paymentReceiptLabel(locale) } : {}) })
    if (purchase.guest_name && purchase.guest_name !== guest) add({ id: 'payer', group: 'state', label: t('paid_by_value_1', { value_1: purchase.guest_name }), avatar: true, avatar_name: purchase.guest_name, image: purchase.guest_image_url })
    const picture = booked.product_id && mediaStillUrl(groupMediaPlacements(JSON.parse(booked.pictures) as unknown[]).get(booked.product_id)?.[0])
    add({ id: 'summary', group: 'summary', heading: true, portrait: true, image_size: 64, label: guest ?? home, summary: [booked.booked_kind === 'stay' ? t('home') : null, bookedDays(booked, locale)].filter(Boolean).join(' · '),
      ...(guest ? { lines: [home], avatars: [{ label: guest, image: booked.guest_name ? booked.guest_image_url : purchase.guest_image_url }], ...(picture ? { image: cfImageVariant(picture, { width: 96, height: 96, fit: 'cover' }) } : {}) } : {}) })
    add({ id: 'booking', group: 'summary', label: t('confirmation_code'), summary: booked.channel_booking_id ?? booking.slice(0, 8).toUpperCase(), open_label: t('details'), to: destination.to })
  } else add({ id: 'summary', group: 'summary', label: [state, madeOn].filter(Boolean).join(' · ') })
  // Who paid. A booking's payment names them on its first card, and only when they are not the guest.
  if (purchase.guest_name && !booking) {
    add({ id: 'buyer', group: 'buyer', label: purchase.guest_name, avatar: true, image: purchase.guest_image_url })
    if (purchase.conversation_id) add({ id: 'message', group: 'buyer', label: t('message_value_1', { value_1: t('buyer') }), icon: 'i-lucide-message-circle', to: `/dashboard/${org}/messages/${encodeURIComponent(purchase.conversation_id)}` })
    if (purchase.guest_phone) add({ id: 'call', group: 'buyer', label: t('call_value_1', { value_1: t('buyer') }), icon: 'i-lucide-phone', external_url: `tel:${purchase.guest_phone}` })
  }

  let sectionTitle = ''
  if (membership) {
    const money = (amount: number) => formatMinorAmount(amount, membership.currency as never, locale)
    sectionTitle = membership.title
    add({ id: 'membership-member', group: 'membership', label: t('member'), value: membership.member_name })
    // What the last payment paid for, as the offering's Members list words it; whether the subscription renews is Stripe's, in its dashboard.
    add({ id: 'membership-access', group: 'membership', label: t('access_until'), value: day(membership.paid_through) })
    for (const payment of membership.payments) add({ id: `membership-payment-${payment.id}`, group: 'membership', icon: 'i-lucide-receipt-text',
      label: payment.period_start && payment.period_end ? `${day(payment.period_start)} – ${day(payment.period_end)}` : day(payment.created_at),
      value: `${money(payment.amount)}${payment.refunded_amount ? ` ${t('refunded_value_1_2cf2b7', { value_1: money(payment.refunded_amount) })}` : ''}`, value_align: 'end',
      to: `/dashboard/${org}/bookings/payment/${encodeURIComponent(payment.id)}` })
    const cancel = (when: 'at_period_end' | 'now', label: string, title: string, detail: string): CatalogRow['action'] => ({ kind: 'request', label,
      requests: [{ path: `/api/dashboard/memberships/${encodeURIComponent(membership.id)}/cancel?org=${org}`, method: 'POST', body: { when } }],
      confirm: { title, detail, confirm_label: when === 'now' ? t('end_now') : t('cancel_at_period_end'), cancel_label: t('keep_it') } })
    // Any membership can be asked to end, a past-due one after a failed renewal included; Stripe answers a subscription that already ended.
    // Ending at the period's end is offered only while the paid period runs into the future.
    if (membership.paid_through >= new Date().toISOString()) add({ id: 'membership-cancel-period', group: 'membership_actions', label: t('cancel_at_the_end_of_the_period'), icon: 'i-lucide-calendar-x',
      action: cancel('at_period_end', t('cancel_at_the_end_of_the_period'), t('cancel_at_the_end_of_the_period_63959d'), t('no_more_payments_are_taken_value_1_keeps_access_until_value_2', { value_1: membership.member_name, value_2: day(membership.paid_through) })) })
    add({ id: 'membership-cancel-now', group: 'membership_actions', label: t('end_membership_now'), icon: 'i-lucide-ban',
      action: cancel('now', t('end_membership_now'), t('end_this_membership_now'), t('access_ends_today_and_no_more_payments_are_taken_what_was_already')) })
    // The subscription's state, price and next payment are in the business's Stripe dashboard.
    if (canManageStripe) add({ ...stripeDashboardRow(locale, slug), id: 'membership-stripe', group: 'membership_actions' })
  } else if (order) {
    const money = (amount: number) => formatMinorAmount(amount, order.currency as never, locale)
    const orderDay = (date: string) => formatCalendarDate(date, locale, { weekday: 'short', month: 'short', day: 'numeric' })
    sectionTitle = t('order_value_1', { value_1: order.number })
    const pickup = pickupOrderStatus(order)
    const status = order.status === 'cancelled' ? [tx('shop.order_cancelled'), order.payment?.refunded_amount ? t('refunded_value_1', { value_1: money(order.payment.refunded_amount) }) : null].filter(Boolean).join(' · ')
      : pickup && pickup !== 'shop.order_paid' ? tx(pickup) : order.fulfilled_at ? tx('shop.order_shipped')
        : [tx('shop.order_paid'), order.ship_by ? tx(order.delivery_method === 'shipping' ? 'cms_metadata.today.ship_by_date' : 'cms.order_ready_by_date', { date: orderDay(order.ship_by) }) : null].filter(Boolean).join(' · ')
    add({ id: 'order-status', group: 'order', label: status, ...(order.fulfilled_at ? { value: formatTimestamp(order.fulfilled_at, locale, purchase.timezone, { weekday: 'short', month: 'short', day: 'numeric' }) } : {}) })
    for (const line of order.lines) add({ id: `line-${line.id}`, group: 'order', label: `${line.title}${line.variant_title ? ` · ${line.variant_title}` : ''} × ${line.quantity}`,
      value: money(line.unit_amount * line.quantity), value_align: 'end', ...(line.made_to_order_quantity ? { summary: t('value_1_made_to_order', { value_1: line.made_to_order_quantity }) } : {}) })
    if (order.delivery_method === 'shipping') add({ id: 'shipping', group: 'order', label: t('shipping_value_1', { value_1: order.shipping_rate_name ?? '' }), value: money(order.shipping_amount), value_align: 'end' })
    add({ id: 'total', group: 'order', label: t('total'), value: money(order.subtotal_amount + order.shipping_amount), value_align: 'end' })
    if (order.gift_voucher) add({ id: 'gift_voucher', group: 'order', label: tx(order.gift_voucher.refunded ? 'gift_vouchers.returned' : 'gift_vouchers.paid_by_voucher'), value: money(order.gift_voucher.refunded || order.gift_voucher.paid), value_align: 'end' })
    if (order.payment?.refunded_amount) add({ id: 'refunded', group: 'order', label: t('refunded'), value: `−${money(order.payment.refunded_amount)}`, value_align: 'end' })
    const details = order.shipping_details
    if (details) add({ id: 'ship-to', group: 'order', label: t('ship_to'), lines: [...shippingAddressLines(details), details.phone].filter((line): line is string => Boolean(line)) })
    else if (order.delivery_method === 'email') add({ id: 'email-delivery', group: 'order', label: tx('gift_vouchers.email_delivery'), ...(booked.voucher_recipient_email ? { lines: [booked.voucher_recipient_email] } : {}) })
    else add({ id: 'pickup', group: 'order', label: t('pickup_at'), lines: [order.location_title, order.location_address].filter((line): line is string => Boolean(line)) })
    if (order.fulfilled_at && order.delivery_method === 'shipping') add({ id: 'tracking', group: 'order', label: order.carrier ?? '', ...(order.tracking_number ? { value: order.tracking_number } : {}), ...(order.tracking_url ? { external_url: order.tracking_url } : {}) })
    else if (!order.fulfilled_at && capabilities.can_mark_order_ready) add({ id: 'ready', group: 'order_actions', label: tx('order.mark_ready'), icon: 'i-lucide-package-check',
      action: { kind: 'request', label: tx('order.mark_ready'), requests: [{ path: `/api/dashboard/orders/${encodeURIComponent(order.id)}/ready?org=${org}`, method: 'POST' }] } })
    else if (!order.fulfilled_at && capabilities.can_fulfill_order) {
      if (order.delivery_method === 'shipping') add({ id: 'ship', group: 'order_actions', label: t('mark_as_shipped'), icon: 'i-lucide-truck', ...link('fulfil') })
      else add({ id: 'collected', group: 'order_actions', label: t('mark_as_collected'), icon: 'i-lucide-package-check',
        action: { kind: 'request', label: t('mark_as_collected'), requests: [{ path: `/api/dashboard/orders/${encodeURIComponent(order.id)}/fulfill?org=${org}`, method: 'POST', body: { carrier: null, tracking_number: null, tracking_url: null } }] } })
    }
    if (canRefund && capabilities.can_cancel_order) add({ id: 'cancel', group: 'order_actions', label: tx('order.cancel'), icon: 'i-lucide-ban',
      action: { kind: 'request', label: tx('order.cancel'), requests: [{ path: `/api/dashboard/orders/${encodeURIComponent(order.id)}/cancel?org=${org}`, method: 'POST' }],
        confirm: { title: tx('order.cancel'), detail: tx('order.cancel_voucher_detail'), confirm_label: tx('order.cancel'), cancel_label: t('keep_it') } } })
    if (canRefund && capabilities.can_return_voucher) add({ id: 'return_voucher', group: 'order_actions', label: tx('gift_vouchers.return_value'), icon: 'i-lucide-undo-2',
      action: { kind: 'request', label: tx('gift_vouchers.return_value'), requests: [{ path: `/api/dashboard/orders/${encodeURIComponent(order.id)}/cancel?org=${org}`, method: 'POST' }],
        confirm: { title: tx('gift_vouchers.return_value'), detail: tx('gift_vouchers.return_value_detail', { amount: money(order.gift_voucher!.paid) }), confirm_label: tx('gift_vouchers.return_value'), cancel_label: t('cancel') } } })
  }

  // What the payment is made of, as Airbnb's Earnings: the nights at each price, or the month of rent, tax and card surcharge it carried, then what was refunded and taken in fees, and what is left.
  for (const entry of purchase.payments ?? []) {
    const { payment } = entry
    // A voucher paid for all of it: its row is above, and no money moved.
    if (payment.amount === 0) continue
    const money = (amount: number, currency: string = payment.currency) => paymentMoney(amount, currency, locale)
    const line = (id: string, label: string, amount: number, currency?: string): CatalogRow => ({ id: `${payment.id}-${id}`, group: 'payments', label, value: money(amount, currency), value_align: 'end' })
    const [amountPaid, ...rest] = paymentRows(entry, locale, purchase.timezone)
    const nights = (booked.nightly_json ? JSON.parse(booked.nightly_json) as Array<{ date: string; price_minor: number }> : [])
      .filter(night => !booked.period_start || night.date >= booked.period_start && night.date < booked.period_end!)
    const priced = nights.length ? stayNightlyGroups(nights.map(night => night.price_minor)).map((group, at) => line(`nights-${at}`,
      tx('stay.nightly_line', { price: money(group.price), nights: group.nights === 1 ? tx('stay.one_night') : tx('stay.nights_count', { count: group.nights }) }), group.price * group.nights))
      : booked.period_start ? [line('period', paidDays(booked, locale)!, payment.amount)] : []
    const tax = payment.captured_amount - payment.amount - payment.surcharge_amount
    const made = payment.captured_amount && priced.length ? [...priced, ...(tax > 0 ? [line('tax', tx('payment.tax'), tax)] : []), ...(payment.surcharge_amount ? [line('surcharge', tx('payment.surcharge'), payment.surcharge_amount)] : [])] : []
    // Only a refund Stripe has confirmed is taken from the total; one on its way, failed or cancelled is named with its amount alone.
    const refunds = rest.filter(row => row.value).map(row => entry.refunds.some(refund => row.id === `${payment.id}-${refund.id}` && refund.status !== 'succeeded') ? row : { ...row, value: `-${row.value}` })
    const balance = booked.capture_balance_json ? JSON.parse(booked.capture_balance_json) as CaptureBalance : null
    const fees = [...balance ? [{ id: 'deducted', label: t('service_fee'), amount: -balance.deducted_fee_amount, currency: balance.currency }] : [],
      ...(readFeeReturns(booked.fee_returns_json) ?? []).map(credit => ({ id: `returned-${credit.currency}`, label: t('blawby_payment_fee_returned'), amount: credit.amount, currency: credit.currency }))]
    const billed = (JSON.parse(booked.billed_costs_json) as PaymentFeeCredit[]).map(cost => line(`fee-billed-${cost.currency}`, t('processing_fees_billed_separately'), -cost.amount, cost.currency))
    // A fee settled in another currency, or billed apart from the payment, is no part of what is received of it, so it follows the total.
    const [own, other] = [fees.filter(fee => fee.currency === payment.currency), fees.filter(fee => fee.currency !== payment.currency)]
      .map(part => part.map(fee => line(`fee-${fee.id}`, fee.label, fee.amount, fee.currency))) as [CatalogRow[], CatalogRow[]]
    const changes = [...refunds, ...own]
    // The amount alone is already said: by the title of a booking's payment, or by its own line on any other purchase.
    const lines = [...(made.length ? made : booking && !changes.length ? [] : [amountPaid!]), ...changes]
    rows.push(...[...lines, ...(payment.captured_amount && (booking || lines.length > 1) ? [line('total', `${t('total')} (${payment.currency})`,
      booked.net_amount)] : []), ...other, ...billed].map(row => booking ? { ...row, ledger: row.id === `${payment.id}-total` ? 'total' as const : 'line' as const } : row), ...booking ? [] : rest.filter(row => !row.value))
    const recipient = stayGuestFirstName(entry.payer_name)
    for (const refunded of entry.refunds) {
      if (recipient && refunded.status === 'succeeded' && refunded.amount !== null) add({ id: `sent-${refunded.id}`, group: booking ? 'refund' : 'payments',
        label: t('you_sent_value_1_to_value_2', { value_1: paymentHistoryMoney(refunded.amount, payment.currency, locale), value_2: recipient }),
        avatar: true, avatar_name: entry.payer_name!, image: purchase.guest_image_url })
    }
    if (payment.captured_amount > payment.refunded_amount) add({ id: `${payment.id}-refund`, label: t('send_a_refund'), ...(booking ? { group: 'refund', button: 'quiet' as const } : { group: 'payments', icon: 'i-lucide-undo-2' }), ...link('refund', { payment: payment.id }) })
  }

  for (const dispute of disputes) add({ id: `dispute-${dispute.id}`, group: 'disputes', label: formatMinorAmount(dispute.amount, dispute.currency.toUpperCase() as never, locale),
    summary: [DISPUTE_STATUS[dispute.status] ? tx(DISPUTE_STATUS[dispute.status]!) : dispute.status.replace(/_/g, ' '),
      dispute.evidence_due_at && dispute.status.endsWith('needs_response') ? t('due_value_1', { value_1: day(dispute.evidence_due_at) }) : null].filter(Boolean).join(' · '),
    ...(dispute.status.endsWith('needs_response') ? { status: 'error' as const } : {}) })

  const labels: Record<string, string> = booking ? { amount: '', state: '', summary: '', payments: t('earnings'), refund: '', disputes: t('disputes') } : { summary: '', buyer: t('buyer'), membership: sectionTitle, membership_actions: '', order: sectionTitle, order_actions: '', payments: t('payment_info'), disputes: t('disputes') }
  return { ...(booking && received ? { title: received, title_in_body: true as const } : { title: purchase.name }), presentation: dashboardPresentation, fields: [], rows,
    groups: Object.entries(labels).map(([id, label]) => ({ id, label, ...(booking && id === 'state' ? { card: 'state' } : booking && (id === 'summary' || id === 'payments') ? { card: 'booking' } : {}) })), back_to: `/dashboard/${org}` }
}

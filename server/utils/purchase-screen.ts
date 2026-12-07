import type { H3Event } from 'nitro'
import { HTTPError } from 'nitro'
import { applicationLocale } from '~/server/utils/localization'
import { getDashboardMemberContext } from '~/server/utils/dashboard-context'
import { roleAllows } from '~/server/utils/member-access'
import { loadDashboardPurchaseDetails } from '~/server/utils/dashboard-booking-details'
import { orderActionCapabilities, orderReceiptAccess, readOrder } from '~/server/domain/goods'
import { readOrganizationMembership } from '~/server/domain/memberships'
import { refundScreen } from '~/server/utils/booking-leaf-screen'
import { DISPUTE_STATUS } from '~/server/utils/earnings-screen'
import { paymentTransactionDestination } from '~/server/domain/payments/earnings'
import { queryAll } from '~/server/db'
import { platformText } from '~/shared/platform-locales'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { membershipStateLabels } from '~/shared/memberships'
import { pickupOrderStatus, shippingAddressLines } from '~/shared/goods'
import { formatMinorAmount } from '~/shared/prices'
import { paymentDisplayLines, paymentReceiptLabel, paymentStateLabel } from '~/shared/payment-display'
import { purchaseScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'
import { workspaceOperationsReadPermission, workspaceOperationsUpdatePermission } from '~/utils/organization-access'
import { formatCalendarDate, formatTimestamp } from '~/utils/timezone'

type Text = (key: string, values?: Record<string, string | number>) => string

/**
 * A purchase the business received, as one document: its buyer, the membership or order it paid for, and its payments with their refunds.
 * The detail and its two small forms (ship the order, send a refund) read the same rows once per request.
 */
export async function readPurchaseScreen(event: H3Event, slug: string, paymentId: string, leaf: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t: Text = (key, values) => platformText(locale, `cms.${key}`, values)
  const tx: Text = (key, values) => platformText(locale, key, values)
  const { db, env, organization } = await getDashboardMemberContext(event)
  const purchase = await loadDashboardPurchaseDetails(event, paymentId)
  const org = encodeURIComponent(slug)
  const base = `/dashboard/${org}/bookings/payment/${encodeURIComponent(paymentId)}`
  const link = (name: string, query: Record<string, string> = {}): Pick<CatalogRow, 'to' | 'document'> =>
    ({ to: `${base}/${name}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`, document: { kind: 'catalog_screen', endpoint: purchaseScreenEndpoint(slug, paymentId, name, query) } })

  const [membership, order, canUpdate, destination, disputes] = await Promise.all([
    purchase.membership_id ? readOrganizationMembership(db, env, organization.id, purchase.membership_id) : null,
    !purchase.membership_id && purchase.conversation_id && await roleAllows({ organizationId: organization.id, role: organization.role, permissions: workspaceOperationsReadPermission })
      ? readOrder(db, organization.id, { conversationId: purchase.conversation_id }).then(async found => found && (await orderReceiptAccess(organization)).project(found)) : null,
    roleAllows({ organizationId: organization.id, role: organization.role, permissions: workspaceOperationsUpdatePermission }),
    leaf === 'detail' ? paymentTransactionDestination(db, organization.id, slug, paymentId) : null,
    leaf === 'detail' && await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { payments: ['disputes'] } })
      ? queryAll<{ id: string; amount: number; currency: string; status: string; evidence_due_at: string | null }>(db, `SELECT d.id, d.amount, d.currency, d.status, d.evidence_due_at FROM payments p
        JOIN payment_disputes d ON d.payment_id = p.id WHERE p.organization_id = ? AND p.id = ? ORDER BY d.updated_at DESC, d.id DESC`, [organization.id, paymentId]) : [],
  ])
  const capabilities = orderActionCapabilities(order, canUpdate)

  if (leaf === 'refund') {
    const payment = purchase.payments?.find(entry => entry.payment.id === (event.url.searchParams.get('payment') ?? paymentId))?.payment
    if (!payment) throw new HTTPError({ statusCode: 404, message: t('payment_not_found_on_this_booking') })
    return refundScreen(locale, slug, base, payment, purchase.guest_name)
  }
  if (leaf === 'fulfil') {
    if (!order || !capabilities.can_fulfill_order || order.delivery_method !== 'shipping') throw new HTTPError({ statusCode: 404, message: t('this_order_could_not_be_found') })
    const field = (key: string, label: string, more: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'text', value: '', trim: true, omit_empty: true, optional: true, ...more })
    return { title: t('mark_as_shipped'), presentation: dashboardPresentation, rows: [], save_label: t('mark_as_shipped'), cancel_label: t('cancel'), back_to: base,
      fields: [field('carrier', t('carrier'), { placeholder: t('carrier_such_as_thailand_post_ems'), optional: false, omit_empty: undefined }),
        field('tracking_number', t('tracking_number'), { placeholder: t('tracking_number') }),
        field('tracking_url', t('tracking_link'), { placeholder: t('tracking_link_optional') })],
      commit: { kind: 'submit_request', path: `/api/dashboard/orders/${encodeURIComponent(order.id)}/fulfill`, method: 'POST', return_to: base } }
  }
  if (leaf !== 'detail') throw new HTTPError({ statusCode: 404, message: 'This purchase has no such screen' })

  const rows: CatalogRow[] = []
  const add = (row: CatalogRow) => { rows.push(row) }
  const day = (at: string, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }) => formatCalendarDate(at.slice(0, 10), locale, options)
  add({ id: 'summary', group: 'summary', label: purchase.name, summary: `Paid ${formatTimestamp(purchase.created_at, locale, 'UTC', { dateStyle: 'medium' })}` })
  // A booking's payment is one part of the booking: its record is the booking.
  if (destination && destination.to !== `/dashboard/${org}/bookings/payment/${encodeURIComponent(paymentId)}`) add({ id: 'booking', group: 'summary', label: tx('cms_metadata.today.open_booking'), icon: 'i-lucide-calendar', to: destination.to })
  if (purchase.guest_name) {
    add({ id: 'buyer', group: 'buyer', label: purchase.guest_name, avatar: true })
    if (purchase.conversation_id) add({ id: 'message', group: 'buyer', label: t('message_value_1', { value_1: t('buyer') }), icon: 'i-lucide-message-circle', to: `/dashboard/${org}/messages/${encodeURIComponent(purchase.conversation_id)}` })
    if (purchase.guest_phone) add({ id: 'call', group: 'buyer', label: t('call_value_1', { value_1: t('buyer') }), icon: 'i-lucide-phone', external_url: `tel:${purchase.guest_phone}` })
  }

  let sectionTitle = ''
  if (membership) {
    const money = (amount: number) => formatMinorAmount(amount, membership.currency as never, locale)
    sectionTitle = membership.title
    add({ id: 'membership-terms', group: 'membership', label: membership.terms })
    add({ id: 'membership-state', group: 'membership', label: t('status'), value: membershipStateLabels(locale)[membership.state] })
    if (membership.member_name) add({ id: 'membership-member', group: 'membership', label: t('member'), value: membership.member_name })
    add({ id: 'membership-joined', group: 'membership', label: t('joined'), value: day(membership.started_at) })
    if (membership.current_period_end) add({ id: 'membership-next', group: 'membership', label: membership.state === 'cancelling' ? t('access_until') : membership.state === 'payment_failed' ? t('payment_was_due') : t('next_payment'), value: day(membership.current_period_end) })
    if (membership.ended_at) add({ id: 'membership-ended', group: 'membership', label: t('ended'), value: day(membership.ended_at) })
    for (const payment of membership.payments) add({ id: `membership-payment-${payment.id}`, group: 'membership', icon: 'i-lucide-receipt-text',
      label: payment.period_start && payment.period_end ? `${day(payment.period_start)} – ${day(payment.period_end)}` : day(payment.created_at),
      value: `${money(payment.amount)}${payment.refunded_amount ? ` ${t('refunded_value_1_2cf2b7', { value_1: money(payment.refunded_amount) })}` : ''}`,
      to: `/dashboard/${org}/bookings/payment/${encodeURIComponent(payment.id)}` })
    const cancel = (when: 'at_period_end' | 'now', label: string, detail: string): CatalogRow['action'] => ({ kind: 'request', label,
      requests: [{ path: `/api/dashboard/memberships/${encodeURIComponent(membership.id)}/cancel`, method: 'POST', body: { when } }],
      confirm: { title: label, detail, confirm_label: when === 'now' ? t('end_now') : t('cancel_at_period_end'), cancel_label: t('keep_it') } })
    if (membership.state === 'active' || membership.state === 'payment_failed' || membership.state === 'cancelling') {
      if (membership.state !== 'cancelling') add({ id: 'membership-cancel-period', group: 'membership_actions', label: t('cancel_at_the_end_of_the_period'), icon: 'i-lucide-calendar-x',
        action: cancel('at_period_end', t('cancel_at_the_end_of_the_period_63959d'), t('no_more_payments_are_taken_value_1_keeps_access_until_value_2', { value_1: membership.member_name ?? t('the_member'), value_2: membership.current_period_end ? day(membership.current_period_end) : t('the_end_of_the_period') })) })
      add({ id: 'membership-cancel-now', group: 'membership_actions', label: t('end_membership_now'), icon: 'i-lucide-ban',
        action: cancel('now', t('end_this_membership_now'), t('access_ends_today_and_no_more_payments_are_taken_what_was_already')) })
    }
  } else if (order) {
    const money = (amount: number) => formatMinorAmount(amount, order.currency as never, locale)
    const orderDay = (date: string) => formatCalendarDate(date, locale, { weekday: 'short', month: 'short', day: 'numeric' })
    sectionTitle = t('order_value_1', { value_1: order.number })
    const pickup = pickupOrderStatus(order)
    const status = order.status === 'cancelled' ? [tx('shop.order_cancelled'), order.payment?.refunded_amount ? t('refunded_value_1', { value_1: money(order.payment.refunded_amount) }) : null].filter(Boolean).join(' · ')
      : pickup && pickup !== 'shop.order_paid' ? tx(pickup) : order.fulfilled_at ? tx('shop.order_shipped')
        : [tx('shop.order_paid'), order.ship_by ? tx(order.delivery_method === 'shipping' ? 'cms_metadata.today.ship_by_date' : 'cms.order_ready_by_date', { date: orderDay(order.ship_by) }) : null].filter(Boolean).join(' · ')
    add({ id: 'order-status', group: 'order', label: status, ...(order.fulfilled_at ? { value: formatTimestamp(order.fulfilled_at, locale, 'UTC', { weekday: 'short', month: 'short', day: 'numeric' }) } : {}) })
    for (const line of order.lines) add({ id: `line-${line.id}`, group: 'order', label: `${line.title}${line.variant_title ? ` · ${line.variant_title}` : ''} × ${line.quantity}`,
      value: money(line.unit_amount * line.quantity), ...(line.made_to_order_quantity ? { summary: t('value_1_made_to_order', { value_1: line.made_to_order_quantity }) } : {}) })
    if (order.delivery_method === 'shipping') add({ id: 'shipping', group: 'order', label: t('shipping_value_1', { value_1: order.shipping_rate_name ?? '' }), value: money(order.shipping_amount) })
    if (order.payment?.refunded_amount) add({ id: 'refunded', group: 'order', label: t('refunded'), value: `−${money(order.payment.refunded_amount)}` })
    const details = order.shipping_details
    if (details) add({ id: 'ship-to', group: 'order', label: t('ship_to'), lines: [...shippingAddressLines(details), details.phone].filter((line): line is string => Boolean(line)) })
    else add({ id: 'pickup', group: 'order', label: t('pickup_at'), lines: [order.location_title, order.location_address].filter((line): line is string => Boolean(line)) })
    if (order.fulfilled_at && order.delivery_method === 'shipping') add({ id: 'tracking', group: 'order', label: order.carrier ?? '', ...(order.tracking_number ? { value: order.tracking_number } : {}), ...(order.tracking_url ? { external_url: order.tracking_url } : {}) })
    else if (!order.fulfilled_at && capabilities.can_mark_order_ready) add({ id: 'ready', group: 'order_actions', label: tx('order.mark_ready'), icon: 'i-lucide-package-check',
      action: { kind: 'request', label: tx('order.mark_ready'), requests: [{ path: `/api/dashboard/orders/${encodeURIComponent(order.id)}/ready`, method: 'POST' }] } })
    else if (!order.fulfilled_at && capabilities.can_fulfill_order) {
      if (order.delivery_method === 'shipping') add({ id: 'ship', group: 'order_actions', label: t('mark_as_shipped'), icon: 'i-lucide-truck', ...link('fulfil') })
      else add({ id: 'collected', group: 'order_actions', label: t('mark_as_collected'), icon: 'i-lucide-package-check',
        action: { kind: 'request', label: t('mark_as_collected'), requests: [{ path: `/api/dashboard/orders/${encodeURIComponent(order.id)}/fulfill`, method: 'POST', body: { carrier: null, tracking_number: null, tracking_url: null } }] } })
    }
  }

  for (const entry of purchase.payments ?? []) {
    for (const line of paymentDisplayLines(entry.payment, entry.refunds, locale)) add({ id: `${entry.payment.id}-${line.id}`, group: 'payments', label: line.label, value: line.amount, ...(line.detail ? { summary: line.detail } : {}) })
    if (entry.payment.receipt_url) add({ id: `${entry.payment.id}-receipt`, group: 'payments', label: paymentReceiptLabel(locale), icon: 'i-lucide-receipt', external_url: entry.payment.receipt_url })
    if (entry.payment.captured_amount > entry.payment.refunded_amount) add({ id: `${entry.payment.id}-refund`, group: 'payments', label: t('send_a_refund'), icon: 'i-lucide-undo-2', ...link('refund', { payment: entry.payment.id }) })
  }

  for (const dispute of disputes) add({ id: `dispute-${dispute.id}`, group: 'disputes', label: formatMinorAmount(dispute.amount, dispute.currency.toUpperCase() as never, locale),
    summary: [DISPUTE_STATUS[dispute.status] ? tx(DISPUTE_STATUS[dispute.status]!) : dispute.status.replace(/_/g, ' '),
      dispute.evidence_due_at && dispute.status.endsWith('needs_response') ? t('due_value_1', { value_1: day(dispute.evidence_due_at) }) : null].filter(Boolean).join(' · '),
    ...(dispute.status.endsWith('needs_response') ? { status: 'error' as const } : {}) })

  const paid = purchase.payments?.[0]
  const labels: Record<string, string> = { summary: '', buyer: t('buyer'), membership: sectionTitle, membership_actions: '', order: sectionTitle, order_actions: '', payments: t('payment_info'), disputes: t('disputes') }
  return { title: paid ? paymentStateLabel(paid.payment, locale) : '', presentation: dashboardPresentation, fields: [], rows,
    groups: Object.entries(labels).map(([id, label]) => ({ id, label })), back_to: `/dashboard/${org}` }
}

import { readBookingDeposit } from '~/server/domain/deposits'
import { depositStatementLines } from '~/server/domain/deposit-return'
import { depositReturnSql } from './fee-treatment'
import { PLATFORM_MESSAGE_AUTHOR_KIND } from '~/shared/messages-contract'
import { publishEvent } from '~/server/events'
import type Stripe from 'stripe'
import { queryAll, queryFirst, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { isCurrencyCode } from '~/shared/currencies'
import { ownerPaymentMessage, guestPaymentMessage, subscriptionPlanMessage, type GuestPaymentNotificationKind, type PaymentNotificationEvent } from '~/server/notifications/payment-events'
import { notifyFinancialNotification, notifyOwner } from '~/server/utils/notifications'
import { appendMessage } from '~/server/domain/conversations'
import { publishConversationEvent } from '~/server/cloudflare/guest-inbox-events'
import { dashboardOrigin, platformOrigin } from '~/server/utils/dashboard-notification-links'
import { readOrganizationSubscriptions } from '~/server/utils/billing-access'
import type { StripePlanLoader } from '~/server/utils/better-auth-stripe'
import { approvedStayBooking, paymentTimezoneSql, type Payment } from './index'
import { buyerPaymentActivityPath } from './buyer'
import { paymentTransactionPath } from '~/shared/payment-display'

export interface PaymentFinancialEvent {
  kind: GuestPaymentNotificationKind | 'dispute_needs_response' | 'dispute_won' | 'dispute_lost' | 'dispute_closed'
  nativeId: string
  status: string
  amount: number
  /** The buyer's email as Stripe has it; read from the charge when the caller has not. */
  email?: string | null
  responseDueBy?: string | null
  hostedInvoiceId?: string
}

/** How a receipt names the charge's payment method: "Visa - 4242", or the method's type. */
export function chargePaymentMethod(charge: Stripe.Charge): string | null {
  const card = charge.payment_method_details?.card
  if (card) {
    const brand = card.brand ? card.brand.charAt(0).toUpperCase() + card.brand.slice(1) : ''
    return card.last4 ? (brand ? `${brand} - ${card.last4}` : `- ${card.last4}`) : brand || null
  }
  return charge.payment_method_details?.type ?? null
}

export async function publishPaymentNotification(env: CloudflareEnv, payment: Pick<Payment, 'organization_id' | 'id'>, notice: PaymentFinancialEvent): Promise<void> {
  await publishEvent(env, { type: 'payment.financial', organization_id: payment.organization_id, payment_id: payment.id, notice })
}

export async function notifyPaymentFinancialEvent(db: DbClient, stripe: Stripe, env: CloudflareEnv, payment: Payment, input: PaymentFinancialEvent) {
  const organization = await queryFirst<{ name: string; slug: string; contact_email: string | null }>(db, 'SELECT name,slug,contact_email FROM organization WHERE id=?', [payment.organization_id])
  if (!organization && !await queryFirst(db, 'SELECT organization_id FROM payment_servicing_tenants WHERE organization_id=? AND stripe_account_id=? AND livemode=?', [payment.organization_id, payment.stripe_account_id, payment.livemode])) throw new Error('Payments notification has no tenant or retained servicing identity')
  // A booking or stay paid on the site is alerted to its owner and
  // confirmed to its guest by the visit notification, which states what was
  // paid. A failure is told here only when a booking was committed: an
  // in-flight checkout decline is resolved on the pay page, not alerted to the
  // business.
  // An order is a checkout too: its own placed notice states what was paid, and a decline before capture is the pay page's.
  const checkout = payment.subject_type === 'booking' || payment.subject_type === 'order'
  if (checkout && input.kind === 'payment_failed' && payment.subject_type === 'booking' && !payment.subject_id) return
  // An order's failed payment is told as the order's cancellation (order.cancelled), which says it was not charged; a decline before then is the pay page's.
  if (input.kind === 'payment_failed' && payment.subject_type === 'order') return
  const guestKind = (input.kind.startsWith('refund_') || input.kind === 'payment_failed' || (!checkout && input.kind.startsWith('payment_'))) ? input.kind as GuestPaymentNotificationKind : null
  const ownerAlert = !checkout || input.kind !== 'payment_captured'
  // A deleted merchant and an unclaimed contact have no application audience.
  // The verified return can still claim the purchase and then notify its buyer.
  if (!organization && (!payment.buyer_user_id || !guestKind)) return
  const failedInvoice = input.hostedInvoiceId
    ? await stripe.invoices.retrieve(input.hostedInvoiceId, {}, { stripeAccount: payment.stripe_account_id })
    : null
  if (failedInvoice && (failedInvoice.metadata?.blawby_payment_id !== payment.id ||
      failedInvoice.metadata.blawby_booking_id !== payment.subject_id || failedInvoice.livemode !== Boolean(payment.livemode))) {
    throw new Error('Stripe installment invoice does not match its payment notice')
  }
  if (failedInvoice && failedInvoice.status !== 'open') return
  const recovery = failedInvoice?.hosted_invoice_url ? new URL(failedInvoice.hosted_invoice_url) : null
  if (failedInvoice && (!recovery || !['https://invoice.stripe.com', 'https://pay.stripe.com'].includes(recovery.origin))) {
    throw new Error('Stripe did not return a hosted payment link for the open installment')
  }
  const snapshot = JSON.parse(payment.price_snapshot_json) as Record<string, unknown> & { title?: unknown; stay?: { guest?: { email?: unknown } }; order?: { guest?: { email?: unknown } } }
  if (typeof snapshot.title !== 'string' || !snapshot.title.trim() || !isCurrencyCode(payment.currency)) throw new Error('Payments notification requires its immutable item and currency')
  const booking = payment.subject_type === 'booking' && payment.subject_id && organization
    ? await queryFirst<{ conversation_id: string | null; guest_email: string | null }>(db, `SELECT c.id AS conversation_id,
      json_extract(c.payload_json, '$.guest.email') AS guest_email FROM bookings b
      LEFT JOIN conversations c ON c.booking_id=b.id AND c.organization_id=b.organization_id AND c.kind='booking'
      WHERE b.organization_id=? AND b.id=?`, [payment.organization_id, payment.subject_id]) : null
  const installment = payment.subject_type === 'booking' && Boolean(snapshot.installment || failedInvoice)
  if (installment && organization && !booking?.conversation_id) throw new Error('Rent payment notification has no guest conversation')
  let email: string | null = null
  if (guestKind && installment) {
    email = booking?.guest_email ?? input.email ?? null
  } else if (guestKind && checkout) {
    // The address the guest booked with, which their confirmation went to.
    const booked = snapshot.order ? snapshot.order.guest?.email : snapshot.stay
      ? snapshot.stay.guest?.email
      : (await queryFirst<{ email: string | null }>(db, `SELECT json_extract(r.payload_json, '$.guest.email') AS email FROM payment_checkout_holds h JOIN conversations r ON r.id = h.conversation_id AND r.organization_id = h.organization_id WHERE h.payment_id = ? AND h.organization_id = ?`, [payment.id, payment.organization_id]))?.email
    if (typeof booked !== 'string' || !booked) throw new Error('Paid checkout has no guest email to notify')
    email = booked
  } else if (guestKind) {
    if (input.email !== undefined) email = input.email
  }
  let charge: Stripe.Charge | null = null
  if (!failedInvoice && payment.stripe_charge_id && (guestKind || !email)) {
    charge = await stripe.charges.retrieve(payment.stripe_charge_id, {}, { stripeAccount: payment.stripe_account_id })
    if (charge.livemode !== Boolean(payment.livemode) || charge.currency.toUpperCase() !== payment.currency || (payment.stripe_payment_intent_id && charge.payment_intent !== payment.stripe_payment_intent_id)) throw new Error('Stripe charge does not match the payment')
    if (!email && charge.billing_details.email) email = charge.billing_details.email
  }
  let receiptNumber: string | null = null
  let invoiceNumber: string | null = failedInvoice?.number ?? null
  let paymentMethod: string | null = null
  // A deleted business's payment can have no booking or place left to read its day in: the message then names no day.
  const paid = await queryFirst<{ timezone: string | null }>(db, `SELECT ${paymentTimezoneSql('p')} AS timezone FROM payments p WHERE p.id=?`, [payment.id])
  const paidOn = (at: number | string) => paid?.timezone ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: paid.timezone }).format(new Date(at)) : null
  let paidAt: string | null = null
  if (charge) {
    receiptNumber = charge.receipt_number ?? null
    const rawCharge = charge as unknown as Record<string, unknown>
    if (typeof rawCharge.invoice === 'string') invoiceNumber = rawCharge.invoice
    paymentMethod = chargePaymentMethod(charge)
    if (charge.created) paidAt = paidOn(charge.created * 1000)
  }
  if (!failedInvoice && !paidAt && payment.created_at) paidAt = paidOn(payment.created_at)
  const eventKey = `payments:${payment.stripe_account_id}:${payment.livemode}:${input.nativeId}:${input.status}:${input.kind}`
  // Session and approved stay checkouts already have a guest conversation.
  const nights = Boolean(snapshot.stay)
  const waitingInConversation = payment.subject_type === 'booking' && !installment && (!nights || approvedStayBooking(snapshot) !== null)
  const hold = waitingInConversation && organization ? await queryFirst<{ conversation_id: string | null }>(db, 'SELECT conversation_id FROM payment_checkout_holds WHERE payment_id=? AND organization_id=?', [payment.id, payment.organization_id]) : null
  if (waitingInConversation && organization && !hold?.conversation_id) throw new Error('Booking payment notification has no guest conversation')
  // An order's conversation is opened when it is paid.
  const order = payment.subject_type === 'order' && organization ? await queryFirst<{ conversation_id: string | null }>(db, 'SELECT conversation_id FROM orders WHERE organization_id=? AND id=?', [payment.organization_id, payment.subject_id]) : null
  const threadId = hold?.conversation_id ?? booking?.conversation_id ?? order?.conversation_id ?? null
  if (booking && booking.conversation_id !== threadId) throw new Error('Booking payment notification conversation does not match its booking')
  const deepLink = organization ? `${platformOrigin(env)}${paymentTransactionPath(organization.slug, payment.id, booking ? payment.subject_id : null)}` : null
  // A purchase refunded because its capacity had gone is refunded without being asked, so the buyer is told why.
  const refundedForCapacity = (input.kind === 'refund_pending' || input.kind === 'refund_succeeded') && await queryFirst(db, "SELECT 1 FROM payment_refunds WHERE payment_id=? AND stripe_refund_id=? AND idempotency_key LIKE 'unfulfillable:%'", [payment.id, input.nativeId])
  // A deposit's refund says it is one, with what was kept of it and why.
  const depositRefund = input.kind.startsWith('refund_') && payment.subject_type === 'booking' && payment.subject_id && await queryFirst(db, `SELECT 1 FROM payment_refunds r WHERE r.payment_id=? AND r.stripe_refund_id=? AND ${depositReturnSql('r')}`, [payment.id, input.nativeId])
  const deposit = depositRefund ? await readBookingDeposit(db, payment.organization_id, payment.subject_id!) : null
  const refundReason = deposit ? depositStatementLines(deposit).join('. ') : !refundedForCapacity ? null : `What you paid for was taken before your payment completed, so your ${payment.subject_type === 'order' ? 'order' : 'booking'} could not be made and your payment ${input.kind === 'refund_pending' ? 'will be' : 'has been'} refunded in full.`
  const actionLabel = input.kind === 'payment_captured' ? 'View in Dashboard' : 'View details'
  const details = {
    organizationName: organization?.name ?? null, amount: input.amount, currency: payment.currency, productTitle: snapshot.title, action: deepLink ? { url: deepLink, label: actionLabel } : null,
    refundReason,
    customerEmail: email,
    paymentId: failedInvoice?.id ?? payment.stripe_payment_intent_id ?? input.nativeId,
    receiptNumber,
    invoiceNumber,
    paymentMethod,
    paidAt,
    supportEmail: organization?.contact_email ?? null,
  }
  const event: PaymentNotificationEvent = input.kind === 'dispute_needs_response' ? { ...details, kind: input.kind, responseDueBy: input.responseDueBy } : { ...details, kind: input.kind }
  const ownerMessage = deepLink ? ownerPaymentMessage({ ...event, action: { url: deepLink, label: actionLabel } }) : undefined
  let sourceEntryId: string | null = null
  // An order's conversation opens with the order itself; Stripe's "Congratulations" capture notice would only repeat it there.
  if (threadId && ownerMessage && !(payment.subject_type === 'order' && input.kind === 'payment_captured')) {
    const message = await appendMessage(db, {
      conversationId: threadId, authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: null,
      eventName: `payment.${input.kind}`,
      body: [ownerMessage.title, ...ownerMessage.facts.filter(fact => fact.key === 'amount' || fact.key === 'productTitle').map(fact => `${fact.label}: ${fact.value}`)].join('\n'),
      payload: { payment_id: payment.id, native_object_id: input.nativeId, status: input.status, amount: input.amount, currency: payment.currency },
      dedupeKey: `financial-operation:${eventKey}`,
    })
    sourceEntryId = message.id
    await publishConversationEvent(env, db, { conversationId: threadId, type: 'MESSAGE_CREATE' })
  }
  // An account opens its own activity; a guest who never made one reads Stripe's receipt.
  const buyer = guestKind ? payment.buyer_user_id : null
  const account = buyer ? await queryFirst<{ isAnonymous: number }>(db, 'SELECT isAnonymous FROM user WHERE id=?', [buyer]) : null
  const receiptUrl = payment.receipt_url ?? charge?.receipt_url ?? null
  const guestAction = recovery ? { url: recovery.href, label: 'Pay invoice' }
    : buyer && account && !account.isAnonymous
    ? {url:new URL(await buyerPaymentActivityPath(db,buyer,payment.id),env.NUXT_PUBLIC_PLATFORM_DOMAIN).toString(),label:'View details'}
    : receiptUrl?{url:receiptUrl,label:'View receipt'}:null
  await notifyFinancialNotification(env, db, {
    ownerRequiredBillingEmail: input.kind === 'dispute_needs_response',
    organizationId: organization ? payment.organization_id : null,
    eventKey,
    ownerMessage: ownerAlert ? ownerMessage : undefined,
    deepLink,
    // The payment's message in its booking's conversation; otherwise the audit row of the payment event.
    source: threadId && sourceEntryId ? { conversationId: threadId, messageId: sourceEntryId } : null,
    entity: { type: 'payment', id: payment.id },
    guest: guestKind ? { email, message: guestPaymentMessage({ ...details, kind: guestKind, action: guestAction }) } : undefined,
  })
}

type PayoutScope = { organizationId: string; stripeAccountId: string; livemode: boolean }

export async function reconcilePayoutEvent(db: DbClient, stripe: Stripe, env: CloudflareEnv, scope: PayoutScope, event: Stripe.Event) {
  if ((event.type !== 'payout.paid' && event.type !== 'payout.failed') || event.livemode !== scope.livemode || (event.account && event.account !== scope.stripeAccountId)) throw new Error('Payout event native scope mismatch')
  const object = event.data.object as Stripe.Payout
  if (object.object !== 'payout' || !object.id) throw new Error('Payout event has no native payout identity')
  const payout = await stripe.payouts.retrieve(object.id, { expand: ['destination'] }, { stripeAccount: scope.stripeAccountId })
  if (payout.id !== object.id) throw new Error('Payout native identity mismatch')
  await notifyPayoutState(db, env, scope, payout)
}

export async function notifyPayoutState(db: DbClient, env: CloudflareEnv, scope: PayoutScope, payout: Stripe.Payout) {
  if (payout.livemode !== scope.livemode) throw new Error('Payout notification native mode mismatch')
  if (payout.status !== 'paid' && payout.status !== 'failed') return
  const organization = await queryFirst<{ name: string; slug: string }>(db, 'SELECT name,slug FROM organization WHERE id=?', [scope.organizationId])
  if (!organization) {
    if (!await queryFirst(db, 'SELECT organization_id FROM payment_servicing_tenants WHERE organization_id=? AND stripe_account_id=? AND livemode=?', [scope.organizationId, scope.stripeAccountId, Number(scope.livemode)])) throw new Error('Payout notification has no tenant or retained servicing identity')
    return
  }
  const currency = payout.currency.toUpperCase()
  if (!isCurrencyCode(currency)) throw new Error('Payout currency is unsupported')
  const deepLink = `${dashboardOrigin(env, { orgSlug: organization.slug, locationSlug: null })}/payments/payout-method`
  let destinationBank: string | null = null
  let destinationLast4: string | null = null
  if (payout.destination && typeof payout.destination === 'object') {
    const dest = payout.destination as unknown as Record<string, unknown>
    if (typeof dest.bank_name === 'string') destinationBank = dest.bank_name
    if (typeof dest.last4 === 'string') destinationLast4 = dest.last4
  }
  const details = {
    organizationName: organization.name,
    amount: payout.amount,
    currency,
    destinationBank,
    destinationLast4,
    payoutId: payout.id,
    action: { url: deepLink, label: 'Track payout' },
  }
  const event: PaymentNotificationEvent = payout.status === 'paid'
    ? {
        ...details,
        kind: 'payout_paid',
        arrivalDate: new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(payout.arrival_date * 1000)),
      }
    : {
        ...details,
        kind: 'payout_failed',
        failureMessage: payout.failure_message,
        failureCode: payout.failure_code,
      }
  await notifyFinancialNotification(env, db, {
    ownerRequiredBillingEmail: payout.status === 'failed',
    organizationId: scope.organizationId,
    eventKey: `payments:${scope.stripeAccountId}:${Number(scope.livemode)}:${payout.id}:${payout.status}`,
    ownerMessage: ownerPaymentMessage({ ...event, action: details.action }),
    entity: { type: 'payout', id: payout.id },
    deepLink,
  })
}

/** Send the three Blawby plan notices from Better Auth's signed event hook, after its subscription handlers run. */
export async function notifySubscriptionPlanForEvent(env: CloudflareEnv, db: DbClient, event: Stripe.Event, loadPlans: StripePlanLoader) {
  if (event.account) return
  if (event.type === 'checkout.session.completed') {
    const checkout = event.data.object
    if (checkout.mode !== 'subscription' || !checkout.metadata?.subscriptionId) return
    const organizationId = checkout.client_reference_id || checkout.metadata.referenceId
    if (!organizationId) throw new Error(`Subscription checkout ${event.id} has no reference`)
    const organization = await queryFirst<{ customer: string | null }>(db, 'SELECT "stripeCustomerId" AS customer FROM organization WHERE id=?', [organizationId])
    if (!organization) return
    const subscriptionId = typeof checkout.subscription === 'string' ? checkout.subscription : checkout.subscription?.id
    const rows = (await readOrganizationSubscriptions(env, [organizationId])).get(organizationId)
    const saved = rows?.find(row => row.id === checkout.metadata?.subscriptionId && row.stripeSubscriptionId === subscriptionId)
    if (!subscriptionId || !organization.customer || !saved?.plan || saved.stripeCustomerId !== organization.customer) {
      throw new Error(`Subscription checkout ${event.id} has no matching Better Auth subscription`)
    }
    await notifySubscriptionPlan(env, db, { kind: 'started', eventId: event.id, organizationId, subscriptionId, plan: saved.plan, date: saved.status === 'trialing' ? saved.trialEnd : null })
    return
  }
  if (event.type !== 'customer.subscription.created' && event.type !== 'customer.subscription.updated') return
  const native = event.data.object
  // Better Auth's Checkout already announces its own subscription on completion.
  if (event.type === 'customer.subscription.created' && native.metadata?.subscriptionId) return
  const previous = event.type === 'customer.subscription.updated' ? event.data.previous_attributes : undefined
  const willNotRenew = (native.status === 'active' || native.status === 'trialing')
    && Boolean(native.cancel_at_period_end || native.cancel_at)
    && !((previous?.cancel_at_period_end ?? native.cancel_at_period_end)
      || (previous?.cancel_at !== undefined ? previous.cancel_at : native.cancel_at))
  const priorItems = previous?.items?.data
  if (event.type === 'customer.subscription.updated' && !willNotRenew && !priorItems) return

  const customerId = typeof native.customer === 'string' ? native.customer : native.customer.id
  const organizations = await queryAll<{ id: string }>(db, 'SELECT id FROM organization WHERE "stripeCustomerId"=? LIMIT 2', [customerId])
  if (organizations.length > 1) throw new Error('Stripe customer belongs to more than one organization')
  const organization = organizations[0]
  if (!organization) return
  const plans = await loadPlans()
  const planItem = (items: Stripe.SubscriptionItem[]) => items.flatMap(item => {
    const plan = plans.find(candidate => candidate.priceId === item.price.id)
    return plan ? [{ item, plan }] : []
  })
  const current = planItem(native.items.data)
  if (!current.length) return
  if (current.length !== 1) throw new Error(`Stripe subscription ${native.id} has multiple plan items`)
  const { item, plan } = current[0]!
  const notice = { eventId: event.id, organizationId: organization.id, subscriptionId: native.id, plan: plan.name }
  if (event.type === 'customer.subscription.created') {
    await notifySubscriptionPlan(env, db, { ...notice, kind: 'started', date: native.status === 'trialing' && native.trial_end !== null ? new Date(native.trial_end * 1000) : null })
    return
  }
  const before = priorItems ? planItem(priorItems) : []
  if (before.length > 1) throw new Error(`Stripe subscription event ${event.id} has multiple prior plan items`)
  if (before[0] && before[0].plan.name !== plan.name) {
    await notifySubscriptionPlan(env, db, { ...notice, kind: 'changed', previousPlan: before[0].plan.name })
  }
  if (willNotRenew) {
    const until = native.cancel_at ?? item.current_period_end
    if (!Number.isFinite(until)) throw new Error(`Stripe subscription event ${event.id} has no cancellation date`)
    await notifySubscriptionPlan(env, db, { ...notice, kind: 'ending', date: new Date(until * 1000) })
  }
}

async function notifySubscriptionPlan(env: CloudflareEnv, db: DbClient, input: {
  kind: 'started' | 'changed' | 'ending'
  eventId: string
  organizationId: string
  /** The Stripe subscription the event is about: the audit row its sends are recorded on names it. */
  subscriptionId: string
  plan: string
  previousPlan?: string
  /** When a new plan's free trial ends, or when a plan that will not renew ends. */
  date?: Date | null
}) {
  const organization = await queryFirst<{ name: string; slug: string; timezone: string }>(db, 'SELECT name,slug,timezone FROM organization WHERE id=?', [input.organizationId])
  if (!organization) throw new Error(`Subscription notification has no organization ${input.organizationId}`)
  const name = (plan: string) => plan.charAt(0).toUpperCase() + plan.slice(1)
  const action = { url: `${dashboardOrigin(env, { orgSlug: organization.slug, locationSlug: null })}/billing`, label: 'Open Plan and billing' }
  const message = subscriptionPlanMessage({
    kind: input.kind, organizationName: organization.name, plan: name(input.plan), action,
    ...(input.previousPlan ? { previousPlan: name(input.previousPlan) } : {}),
    date: input.date ? new Intl.DateTimeFormat('en-US', { timeZone: organization.timezone, dateStyle: 'medium' }).format(input.date) : null,
  })
  const eventKey = `subscription:${input.eventId}:${input.kind}`
  await notifyOwner(env, db, {
    organizationId: input.organizationId,
    organizationName: organization.name,
    requiredBillingEmail: true,
    template: `subscription.plan_${input.kind}`,
    title: message.title,
    payload: { deep_link: action.url },
    message,
    entity: { type: 'subscription', id: input.subscriptionId },
    idempotencyKey: `${eventKey}:owner`,
    deliveryEventKey: `${eventKey}:owner`,
    surfaceDeliveryFailures: true,
  })
}

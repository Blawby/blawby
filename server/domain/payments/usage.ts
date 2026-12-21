import type Stripe from 'stripe'
import { HTTPError } from 'nitro'
import { execute, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { getStripe } from '~/server/utils/billing'
import type { CloudflareEnv } from '~/server/utils/auth'
import { ratePercent, type BillingMeterKey } from '~/shared/billing-model'
import { planSubscriptionItem } from '~/server/utils/stripe-catalog'
import { readStripeMeterContract, reportStripeMeterUsage } from '~/server/utils/stripe-meter-usage'
import { tokenHash } from './buyer'
import { readPaymentsBillingBasis } from './fx'
import { usageEventInsert } from '~/server/utils/usage-metering'

const USAGE_METER = {
  captured_volume: 'captured_volume',
  stripe_cost: 'stripe_cost',
  stripe_cost_adjustment: 'stripe_cost',
  ad_spend: 'ad_spend',
} satisfies Record<string, BillingMeterKey>

export interface PaymentUsage {
  organizationId: string; paymentId?: string | null; kind: keyof typeof USAGE_METER; currency: string; amount: number
  sourceId: string; occurredAt: string; billingBasis?: unknown
}

export function paymentUsageEventQuery(event: PaymentUsage, guard?: BatchQuery) {
  return usageEventInsert({
    organizationId: event.organizationId, resource: event.kind, source: 'payments', provider: 'stripe',
    quantity: event.amount, unit: event.currency, idempotencyKey: event.sourceId,
  }, { paymentId: event.paymentId, billingBasis: event.billingBasis, occurredAt: event.occurredAt }, guard)
}

/** Send the amount to the existing subscription meter using the originating financial record's key. */
export async function submitPaymentUsage(db: DbClient, env: CloudflareEnv, event: PaymentUsage) {
  const organization = await queryFirst<{ customer: string | null }>(db, 'SELECT "stripeCustomerId" AS customer FROM organization WHERE id=?', [event.organizationId])
  if (!organization?.customer) throw new Error('The business has no Stripe customer to bill this usage to')
  const basis = readPaymentsBillingBasis(event.billingBasis == null ? null : JSON.stringify(event.billingBasis), event.amount, event.currency)
  if (!basis.amount) return
  const stripe = getStripe(env)
  const contract = await readStripeMeterContract(stripe, env, event.organizationId, organization.customer)
  await reportStripeMeterUsage(stripe, USAGE_METER[event.kind], organization.customer, basis.amount, contract, `payments:${await tokenHash(event.sourceId)}`)
}

export async function recordPaymentUsage(db: DbClient, env: CloudflareEnv, event: PaymentUsage) {
  const receipt = await queryFirst<{ organization_id: string; quantity: number; unit: string; resource: string }>(
    db, 'SELECT organization_id,quantity,unit,resource FROM usage_events WHERE idempotency_key=? AND provider_occurred_at IS NOT NULL', [event.sourceId],
  )
  if (receipt) {
    if (receipt.organization_id !== event.organizationId || receipt.quantity !== event.amount || receipt.unit !== event.currency || receipt.resource !== event.kind) {
      throw new Error('Recorded Stripe usage does not match its source')
    }
    return
  }
  await submitPaymentUsage(db, env, event)
  const write = paymentUsageEventQuery(event)
  await execute(db, write.query, write.params)
}

/** Read the price actually attached to this subscription, including contracted rates. */
export function subscriptionMeterRate(subscription: Stripe.Subscription, key: BillingMeterKey): number | null {
  if (subscription.items.has_more) throw new Error('Stripe subscription items are incomplete')
  const items = subscription.items.data.filter(row => typeof row.price.product !== 'string' && !row.price.product.deleted && row.price.product.metadata.product_family === key)
  if (!items.length) return null
  const price = items[0]!.price
  const value = price.unit_amount_decimal === null ? NaN : Number(String(price.unit_amount_decimal))
  if (items.length !== 1 || !price.recurring?.meter || price.currency !== 'usd' || price.recurring.interval !== 'month' ||
    price.recurring.usage_type !== 'metered' || price.billing_scheme !== 'per_unit' || !Number.isFinite(value) || value < 0) {
    throw new HTTPError({ statusCode: 502, statusMessage: 'Stripe subscription has invalid metered pricing', data: { code: 'PAYMENT_PRICING_INVALID', field: key } })
  }
  return value
}

export function paymentUsagePricing(subscription: Stripe.Subscription) {
  planSubscriptionItem(subscription)
  const capturedVolume = subscriptionMeterRate(subscription, 'captured_volume')
  const stripeCost = subscriptionMeterRate(subscription, 'stripe_cost')
  if (capturedVolume === null || stripeCost === null) throw new HTTPError({ statusCode: 409, statusMessage: 'The subscription is missing required payment prices', data: { code: 'PAYMENT_PRICING_INVALID', field: capturedVolume === null ? 'captured_volume' : 'stripe_cost' } })
  return {
    currency: 'USD' as const,
    units: 'cents' as const,
    captured_volume_rate: capturedVolume,
    captured_volume_rate_percent: ratePercent(capturedVolume),
    stripe_cost_rate: stripeCost,
    livemode: subscription.livemode,
  }
}

import type Stripe from 'stripe'
import { HTTPError } from 'nitro'
import { execute, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { getStripe } from '~/server/utils/billing'
import type { CloudflareEnv } from '~/server/utils/auth'
import { ratePercent, type BillingMeterKey } from '~/shared/billing-model'
import { planSubscriptionItem } from '~/server/utils/stripe-catalog'
import { readStripeMeterContract, reportStripeMeterUsage, stripeMeterContract } from '~/server/utils/stripe-meter-usage'
import { tokenHash } from './buyer'
import { readPaymentsBillingBasis } from './fx'
import { usageEventInsert } from '~/server/utils/usage-metering'
import { readCheckoutSeller } from '~/server/utils/billing-access'

const USAGE_METER = {
  captured_volume: 'captured_volume',
  stripe_cost: 'stripe_cost',
  stripe_cost_adjustment: 'stripe_cost',
  ad_spend: 'ad_spend',
} satisfies Record<string, BillingMeterKey>

export interface PaymentUsage {
  organizationId: string; paymentId?: string | null; kind: keyof typeof USAGE_METER; currency: string; amount: number
  sourceId: string; occurredAt: string; billingBasis?: unknown; captureRefundableFee?: boolean
}

export function paymentUsageEventQuery(event: PaymentUsage, guard?: BatchQuery, contract?: { customer: string; subscription: string; price: string; metered_at: number }) {
  return usageEventInsert({
    organizationId: event.organizationId, resource: event.kind, source: 'payments', provider: 'stripe',
    quantity: event.amount, unit: event.currency, idempotencyKey: event.sourceId,
    ...(contract ? { metadata: contract } : {}),
  }, { paymentId: event.paymentId, billingBasis: event.billingBasis, occurredAt: event.occurredAt }, guard)
}

/** Send the amount to the existing subscription meter using the originating financial record's key. */
export async function submitPaymentUsage(db: DbClient, env: CloudflareEnv, event: PaymentUsage) {
  const organization = await queryFirst<{ customer: string | null }>(db, 'SELECT "stripeCustomerId" AS customer FROM organization WHERE id=?', [event.organizationId])
  if (!organization?.customer) throw new Error('The business has no Stripe customer to bill this usage to')
  const basis = readPaymentsBillingBasis(event.billingBasis == null ? null : JSON.stringify(event.billingBasis), event.amount, event.currency)
  const stripe = getStripe(env)
  let original: Stripe.Subscription | undefined
  let price: Stripe.Price | null = null
  if (event.captureRefundableFee) {
    const seller = await readCheckoutSeller(db, event.organizationId)
    if (!seller?.subscription?.stripeSubscriptionId || seller.stripeCustomerId !== organization.customer) {
      throw new Error('Captured payment has no active Stripe billing contract')
    }
    original = await stripe.subscriptions.retrieve(seller.subscription.stripeSubscriptionId, { expand: ['items.data.price.product'] })
    if (original.customer !== organization.customer || !['active', 'trialing'].includes(original.status)) {
      throw new Error('Captured payment does not match its Stripe billing contract')
    }
    price = subscriptionMeterPrice(original, 'captured_volume')
    if (!price) throw new Error('Captured payment has no Stripe volume price')
  }
  if (basis.amount) {
    const contract = original && env.STRIPE_BILLING_METER_MIGRATION === 'true'
      ? await stripeMeterContract(stripe, env, original)
      : await readStripeMeterContract(stripe, env, event.organizationId, organization.customer)
    const meter = await reportStripeMeterUsage(stripe, USAGE_METER[event.kind], organization.customer, basis.amount, contract, `payments:${await tokenHash(event.sourceId)}`)
    if (original && price) {
      if (!Number.isSafeInteger(meter.timestamp) || meter.timestamp <= 0 || meter.livemode !== original.livemode) {
        throw new Error('Stripe did not identify the captured volume billing period')
      }
      return { customer: organization.customer, subscription: original.id, price: price.id, metered_at: meter.timestamp }
    }
  }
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
  const contract = await submitPaymentUsage(db, env, event)
  const write = paymentUsageEventQuery(event, undefined, contract)
  await execute(db, write.query, write.params)
}

/** Read the price actually attached to this subscription, including contracted rates. */
function subscriptionMeterPrice(subscription: Stripe.Subscription, key: BillingMeterKey): Stripe.Price | null {
  if (subscription.items.has_more) throw new Error('Stripe subscription items are incomplete')
  const items = subscription.items.data.filter(row => typeof row.price.product !== 'string' && !row.price.product.deleted && row.price.product.metadata.product_family === key)
  if (!items.length) return null
  const price = items[0]!.price
  const value = price.unit_amount_decimal === null ? NaN : Number(String(price.unit_amount_decimal))
  if (items.length !== 1 || !price.recurring?.meter || price.currency !== 'usd' || price.recurring.interval !== 'month' ||
    price.recurring.usage_type !== 'metered' || price.billing_scheme !== 'per_unit' || !Number.isFinite(value) || value < 0) {
    throw new HTTPError({ statusCode: 502, statusMessage: 'Stripe subscription has invalid metered pricing', data: { code: 'PAYMENT_PRICING_INVALID', field: key } })
  }
  return price
}

export function subscriptionMeterRate(subscription: Stripe.Subscription, key: BillingMeterKey): number | null {
  const price = subscriptionMeterPrice(subscription, key)
  return price ? Number(String(price.unit_amount_decimal)) : null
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

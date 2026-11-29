import type Stripe from 'stripe'
import { HTTPError } from 'nitro'
import { execute, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { getStripe } from '~/server/utils/billing'
import type { CloudflareEnv } from '~/server/utils/auth'
import { ratePercent, type BillingMeterKey } from '~/shared/billing-model'
import { planSubscriptionItem } from '~/server/utils/stripe-catalog'
import { readStripeMeterContract, reportStripeMeterUsage } from '~/server/utils/stripe-meter-usage'
import { recordPaymentsVolumeBilled } from '~/server/domain/booking-analytics'
import { tokenHash } from './buyer'
import { readPaymentsBillingBasis } from './fx'
import { usageEventInsert } from '~/server/utils/usage-metering'

/**
 * Payments usage is billed by Stripe meters on the business's own plan
 * subscription: captured volume, Stripe's costs and managed ad spend are
 * reported in USD cents as they occur, and the subscription's metered prices
 * bill them on its invoice at the end of the period. `usage_events` holds the quantity and its Stripe delivery state.
 */
type UsageKind = 'captured_volume' | 'stripe_cost' | 'stripe_cost_adjustment' | 'ad_spend'

export function paymentUsageEventQuery(event: {
  organizationId: string; paymentId?: string | null; kind: UsageKind; currency: string; amount: number
  sourceId: string; occurredAt: string; createdAt?: string; billingBasis?: unknown
}, guard?: BatchQuery): BatchQuery {
  return usageEventInsert({
    organizationId: event.organizationId, resource: event.kind, source: 'payments', provider: 'stripe',
    quantity: event.amount, unit: event.currency, idempotencyKey: event.sourceId, createdAt: event.createdAt,
  }, { paymentId: event.paymentId, billingBasis: event.billingBasis, occurredAt: event.occurredAt }, guard)
}

const USAGE_METER: Record<UsageKind, BillingMeterKey> = {
  captured_volume: 'captured_volume',
  stripe_cost: 'stripe_cost',
  stripe_cost_adjustment: 'stripe_cost',
  ad_spend: 'ad_spend',
}

interface UsageEvent { id: string; payment_id: string | null; kind: UsageKind; currency: string; amount: number; source_id: string; billing_basis_json: string | null }

/**
 * Send each undelivered usage event to its meter, timestamped now so it lands
 * in the period Stripe has open; a cost correction is a negative value. The
 * identifier and idempotency key are the source's, and Stripe takes a repeat
 * of an identifier within at least 24 hours as the same event
 * (https://docs.stripe.com/api/billing/meter-event/create). An event Stripe does not take keeps the reason and
 * the others are still sent; the delivery then fails with every reason, and
 * the next delivery sends those events again.
 */
export async function deliverPaymentsUsage(db: DbClient, env: CloudflareEnv, organizationId: string): Promise<{ delivered: number }> {
  const events = await queryAll<UsageEvent>(db, 'SELECT id,payment_id,resource AS kind,unit AS currency,quantity AS amount,idempotency_key AS source_id,billing_basis_json FROM usage_events WHERE organization_id=? AND provider_occurred_at IS NOT NULL AND delivery_at IS NULL ORDER BY created_at', [organizationId])
  if (!events.length) return { delivered: 0 }
  const organization = await queryFirst<{ customer: string | null }>(db, 'SELECT "stripeCustomerId" AS customer FROM organization WHERE id=?', [organizationId])
  if (!organization?.customer) {
    const reason = 'The business has no Stripe customer to bill this usage to'
    await execute(db, 'UPDATE usage_events SET error=? WHERE organization_id=? AND provider_occurred_at IS NOT NULL AND delivery_at IS NULL', [reason, organizationId])
    throw new Error(`${reason}: ${organizationId}`)
  }
  const stripe = getStripe(env)
  const contract = await readStripeMeterContract(stripe, env, organizationId, organization.customer)
  let delivered = 0
  const refused: string[] = []
  for (const event of events) {
    const basis = readPaymentsBillingBasis(event.billing_basis_json, event.amount, event.currency)
    if (basis.currency !== 'USD') throw new Error(`Payments usage ${event.id} has no USD billing amount`)
    const identifier = `payments:${await tokenHash(event.source_id)}`
    try {
      await reportStripeMeterUsage(stripe, USAGE_METER[event.kind], organization.customer, basis.amount, contract, identifier)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await execute(db, 'UPDATE usage_events SET error=? WHERE id=?', [reason, event.id])
      refused.push(`${event.id}: ${reason}`)
      continue
    }
    if (event.kind === 'captured_volume') {
      if (!event.payment_id) throw new Error(`Captured volume ${event.id} has no payment`)
      await recordPaymentsVolumeBilled(db, { organizationId, paymentId: event.payment_id, volumeMinor: basis.amount, currency: basis.currency })
    }
    await execute(db, 'UPDATE usage_events SET delivery_at=?,error=NULL WHERE id=?', [new Date().toISOString(), event.id])
    delivered++
  }
  if (refused.length) throw new Error(`Stripe did not take ${refused.length} of ${events.length} usage events for ${organizationId}: ${refused.join('; ')}`)
  return { delivered }
}

/** The metered price terms shared by Payments usage and service eligibility. */
export function paymentUsagePricing(subscription: Stripe.Subscription) {
  planSubscriptionItem(subscription)
  const rate = (key: BillingMeterKey): number | null => {
    const item = subscription.items.data.find(row => typeof row.price.product !== 'string' && !row.price.product.deleted && row.price.product.metadata.product_family === key)
    if (!item) return null
    // The SDK reads a decimal amount as a Decimal; its string is the exact amount.
    const value = item.price.unit_amount_decimal === null ? NaN : Number(String(item.price.unit_amount_decimal))
    if (item.price.recurring?.usage_type !== 'metered' || item.price.billing_scheme !== 'per_unit' || !Number.isFinite(value) || value < 0) throw new HTTPError({ statusCode: 502, statusMessage: 'Stripe subscription has invalid payment pricing', data: { code: 'PAYMENT_PRICING_INVALID', field: key } })
    return value
  }
  const capturedVolume = rate('captured_volume')
  const stripeCost = rate('stripe_cost')
  const adSpend = rate('ad_spend')
  if (capturedVolume === null || stripeCost === null) throw new HTTPError({ statusCode: 502, statusMessage: 'The subscription is missing required payment prices', data: { code: 'PAYMENT_PRICING_INVALID', field: capturedVolume === null ? 'captured_volume' : 'stripe_cost' } })
  return {
      currency: 'USD' as const,
      units: 'cents' as const,
      captured_volume_rate: capturedVolume,
      captured_volume_rate_percent: ratePercent(capturedVolume),
      stripe_cost_rate: stripeCost,
      ad_spend_rate: adSpend,
      ad_spend_rate_percent: adSpend === null ? null : ratePercent(adSpend),
      livemode: subscription.livemode,
  }
}

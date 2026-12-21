/**
 * The Stripe plan catalog Better Auth's Stripe plugin is configured from.
 *
 * Subscription state itself is the plugin's: its webhook handlers own the
 * `subscription` table, and server/utils/billing-access.ts is the only reader.
 * This module resolves plan identity and canonical prices, nothing more.
 *
 * Each plan is a flat monthly price at quantity 1 (Better Auth's `seats` is
 * always 1), and its metered prices are the plan's `lineItems`: Better Auth's
 * Checkout adds them, its `upgrade` adds and removes the ones that differ
 * between two plans, and a metered item carries no quantity. What they bill is
 * reported to their meters (server/utils/stripe-meter-usage.ts) and charged on the
 * subscription's invoice at the end of the period.
 */
import type Stripe from 'stripe'
import type { StripePlan } from '@better-auth/stripe'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { BILLING_METER_KEYS, isKnownRecurringPlan, isNewSalePlan, planMeters } from '~/shared/billing-model'
import { assertStripeCatalogPrice, readStripeCatalog, selectMeteredPrices, selectStripeCatalogPrice, type MeteredPrices, type StripeCatalog } from '~/server/utils/stripe-catalog'

export async function getBetterAuthStripePlans(stripe: Stripe): Promise<StripePlan[]> {
  return plansFromCatalog(await readStripeCatalog(stripe))
}

function plansFromCatalog(catalog: StripeCatalog, metered: Partial<MeteredPrices> = selectMeteredPrices(catalog)): StripePlan[] {
  const plans: StripePlan[] = []
  const planIds = new Set<string>()

  for (const product of catalog.products) {
    const planId = product.metadata?.plan_id?.trim()
    // Archived products and prices still identify existing contracts. Better
    // Auth needs their exact price IDs to process those subscription webhooks.
    if (!planId || !isKnownRecurringPlan(planId)) continue
    if (planIds.has(planId)) throw new Error(`Stripe has multiple products for plan ${planId}`)
    const productPrices = catalog.prices.filter(price => (typeof price.product === 'string' ? price.product : price.product.id) === product.id)
    let monthly: Stripe.Price | null
    if (isNewSalePlan(planId)) {
      if (!product.active) throw new Error(`Stripe product ${product.id} for plan ${planId} is archived`)
      monthly = selectStripeCatalogPrice(product, productPrices)
      assertStripeCatalogPrice(planId, monthly)
    } else {
      monthly = productPrices.find(price => price.id === product.metadata?.monthly_price_id?.trim()) ?? null
      if (!monthly) throw new Error(`Stripe product ${product.id} has an invalid monthly_price_id contract price`)
    }
    const lineItems = planMeters(planId).flatMap(key => metered[key] ? [{ price: metered[key].id }] : [])
    const plan = { limits: getPlanEntitlements(planId), ...(lineItems.length ? { lineItems } : {}) }
    // Put the current offer first: Better Auth selects upgrades by plan name,
    // but resolves webhook identity by every configured exact price ID.
    plans.push({ name: planId, priceId: monthly.id, ...plan })
    for (const price of productPrices) {
      if (price.id !== monthly.id) plans.push({ name: planId, priceId: price.id, ...plan })
    }
    planIds.add(planId)
  }

  return plans
}

export type StripePlanLoader = (existingItems?: ReadonlySet<string>, separateBilling?: boolean) => Promise<StripePlan[]>

interface PlanSnapshot {
  plans: StripePlan[]
  offers: Partial<MeteredPrices>
  legacy?: Partial<MeteredPrices>
  replacement?: Partial<MeteredPrices>
}

function selectContractPlans(snapshot: PlanSnapshot, existingItems?: ReadonlySet<string>, separateBilling = false): StripePlan[] {
  const prices = new Map<string, string>()
  if (existingItems && snapshot.legacy && snapshot.replacement) {
    for (const key of BILLING_METER_KEYS) {
      const offer = snapshot.offers[key]
      if (!offer) continue
      const attached = [snapshot.legacy[key]?.id, snapshot.replacement[key]?.id].filter((id): id is string => Boolean(id && existingItems.has(id)))
      if (attached.length > 1) throw new Error(`The Stripe subscription has two prices for the ${key} meter`)
      if (attached[0]) prices.set(offer.id, attached[0])
    }
  }
  const paymentPrices = [snapshot.offers.captured_volume?.id, snapshot.offers.stripe_cost?.id]
  if (separateBilling && paymentPrices.some(id => !id)) throw new Error('Separate fee billing requires both payment meters in Stripe')
  return snapshot.plans.map(plan => ({
    ...plan,
    ...(plan.lineItems ? { lineItems: plan.lineItems.filter(item => typeof item.price !== 'string' || !paymentPrices.includes(item.price) || separateBilling || existingItems?.has(prices.get(item.price) ?? item.price)).map(item => ({
      ...item, ...(typeof item.price === 'string' ? { price: prices.get(item.price) ?? item.price } : {}),
    })) } : {}),
  }))
}

const STRIPE_PLAN_CACHE_TTL_MS = 60_000
const stripePlanSnapshots = new Map<string, PlanSnapshot & { expiresAt: number }>()
const stripePlanPending = new Map<string, Promise<PlanSnapshot>>()

function stripePlanCacheScope(env?: ApiRecord): string {
  const account = typeof env?.STRIPE_ACCOUNT_ID === 'string' && env.STRIPE_ACCOUNT_ID.trim()
    ? env.STRIPE_ACCOUNT_ID.trim()
    : 'platform'
  const secretKey = typeof env?.STRIPE_SECRET_KEY === 'string' ? env.STRIPE_SECRET_KEY : ''
  const mode = /^(?:sk|rk)_live_/.test(secretKey)
    ? 'live'
    : /^(?:sk|rk)_test_/.test(secretKey)
      ? 'test'
      : 'unknown'
  return `${account}:${mode}`
}

/**
 * Keeps one validated Stripe catalog snapshot per account and coalesces
 * concurrent refreshes. A refresh failure remains an error; callers must not
 * turn an unavailable or invalid catalog into an apparently valid checkout.
 * Each call answers its own copy, so no request can change another's plans.
 */
export function createStripePlanLoader(
  stripe: Stripe,
  env?: ApiRecord,
  ttlMs = STRIPE_PLAN_CACHE_TTL_MS,
  cacheScope = stripePlanCacheScope(env),
): StripePlanLoader {
  return async (existingItems, separateBilling) => selectContractPlans(await readStripePlanSnapshot(stripe, env, ttlMs, cacheScope), existingItems, separateBilling)
}

export async function attachedBlawbyMeters(stripe: Stripe, env: ApiRecord, subscription: Stripe.Subscription) {
  const { replacement } = await readStripePlanSnapshot(stripe, env)
  if (subscription.items.has_more || !replacement) throw new Error(`Could not read the meters on Stripe subscription ${subscription.id}`)
  const priceIds = new Set(subscription.items.data.map(item => item.price.id))
  return new Set(BILLING_METER_KEYS.filter(key => Boolean(replacement[key] && priceIds.has(replacement[key].id))))
}

async function readStripePlanSnapshot(
  stripe: Stripe, env?: ApiRecord, ttlMs = STRIPE_PLAN_CACHE_TTL_MS, cacheScope = stripePlanCacheScope(env),
): Promise<PlanSnapshot> {
  const migrateMeters = env?.STRIPE_BILLING_METER_MIGRATION === 'true'
  const key = `${cacheScope}:${migrateMeters}`
  const snapshot = stripePlanSnapshots.get(key)
  if (snapshot && snapshot.expiresAt > Date.now()) return snapshot
  const pending = stripePlanPending.get(key)
  if (pending) return pending

  const refresh = readStripeCatalog(stripe)
    .then((catalog) => {
      const keys = BILLING_METER_KEYS.filter(key => key === 'homes' || key === 'ad_spend'
        || catalog.products.some(product => product.active && product.metadata.product_family === key))
      const offers = selectMeteredPrices(catalog, 'offer', keys)
      const refreshed = {
        plans: plansFromCatalog(catalog, offers),
        offers,
        legacy: migrateMeters ? selectMeteredPrices(catalog, 'legacy', keys) : undefined,
        replacement: migrateMeters ? selectMeteredPrices(catalog, 'blawby', keys) : undefined,
      }
      stripePlanSnapshots.set(key, { ...refreshed, expiresAt: Date.now() + ttlMs })
      return refreshed
    })
    .finally(() => stripePlanPending.delete(key))
  stripePlanPending.set(key, refresh)
  return refresh
}

/** Add the two existing usage prices to the same Business subscription during enrollment. */
export async function attachPaymentMeterPrices(stripe: Stripe, env: ApiRecord, subscription: Stripe.Subscription) {
  if (subscription.items.has_more) throw new Error('Stripe subscription items are incomplete')
  const keys = ['captured_volume', 'stripe_cost'] as const
  const missing = keys.filter(key => !subscription.items.data.some(({ price }) => typeof price.product !== 'string' && !price.product.deleted && price.product.metadata.product_family === key))
  if (!missing.length) return subscription
  if (subscription.schedule || subscription.pending_update || subscription.cancel_at_period_end || subscription.cancel_at) {
    throw new Error('Finish the scheduled subscription change before enrolling in Separate fee billing')
  }
  const { offers } = await readStripePlanSnapshot(stripe, env)
  const items = missing.map(key => {
    const price = offers[key]
    if (!price) throw new Error(`Separate fee billing requires a Stripe price for ${key}`)
    return { price: price.id }
  })
  return stripe.subscriptions.update(subscription.id, { items, proration_behavior: 'none', expand: ['items.data.price.product'] }, {
    idempotencyKey: `payments-fee-enrollment:${subscription.id}:${items.map(item => item.price).join(':')}`,
  })
}

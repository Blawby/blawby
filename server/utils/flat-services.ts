import { HTTPError } from 'nitro'
import type Stripe from 'stripe'
import { execute, queryAll, type DbClient } from '~/server/db'
import { FLAT_SERVICES, SERVICE_PRICES, type FlatService } from '~/shared/billing-model'
import type { CloudflareEnv } from '~/server/utils/auth'
import { getOrganizationBillingStatus, getStripe } from '~/server/utils/billing'

/**
 * A service Blawby's people perform at a flat monthly price (Julia's SEO and
 * marketing strategy, Zach as account executive), sold as its own item on the
 * business's plan subscription. Stripe owns the billing — the item is what is
 * charged, its invoice lines are the record, and reading it back from the
 * subscription is the state. An `organization_services` row holds what Stripe
 * cannot: who agreed and when, and it serializes activation, since its unique
 * partial index lets only one current agreement exist per organization and
 * service. Each catalog product carries `product_family=services` and
 * `service=<id>`, never a `plan_id`, so Better Auth keeps resolving the plan
 * from the plan item.
 */
export interface FlatServiceItem { item_id: string; price_id: string; amount: number; currency: string; interval: string; since: string }

/** Bump a service's version when the terms a business agrees to change. */
export const FLAT_SERVICE_TERMS_VERSION: Readonly<Record<FlatService, string>> = Object.freeze({ strategy: '2026-10-18', account_executive: '2027-01-02' })

/** How errors name each service. */
const NAMES: Readonly<Record<FlatService, string>> = Object.freeze({ strategy: 'strategy service', account_executive: 'account executive service' })

/** The one active price for the service in this Stripe account's catalog. */
export async function flatServicePrice(stripe: Stripe, service: FlatService): Promise<Stripe.Price> {
  const products = await stripe.products.search({ query: `active:'true' AND metadata['product_family']:'services' AND metadata['service']:'${service}'`, limit: 2 })
  if (products.data.length !== 1) throw new Error(`Stripe catalog has ${products.data.length} active ${NAMES[service]} products; exactly one is required`)
  const product = products.data[0]!
  const priceId = typeof product.default_price === 'string' ? product.default_price : product.default_price?.id
  if (!priceId) throw new Error(`Stripe product ${product.id} has no default price`)
  const price = await stripe.prices.retrieve(priceId)
  if (!price.active || price.recurring?.interval !== 'month' || typeof price.unit_amount !== 'number') throw new Error(`Stripe price ${price.id} is not an active monthly ${NAMES[service]} price`)
  // The consent dialog states the catalog's price; Stripe's must be that price or nobody is charged.
  const shown = SERVICE_PRICES[service].monthly
  if (price.unit_amount !== shown || price.currency !== 'usd') throw new Error(`Stripe ${NAMES[service]} price ${price.id} is ${price.unit_amount} ${price.currency}, not the ${shown} usd the business was shown`)
  return price
}

function serviceItem(subscription: Stripe.Subscription, service: FlatService): Stripe.SubscriptionItem | null {
  return subscription.items.data.find((item) => {
    const product = item.price.product
    return typeof product === 'object' && !product.deleted && product.metadata?.product_family === 'services' && product.metadata?.service === service
  }) ?? null
}

async function planSubscription(env: CloudflareEnv, db: DbClient, organizationId: string): Promise<{ stripe: Stripe; subscription: Stripe.Subscription } | null> {
  const billing = await getOrganizationBillingStatus(env, db, organizationId)
  if (!billing.stripeSubscriptionId) return null
  const stripe = getStripe(env)
  const subscription = await stripe.subscriptions.retrieve(billing.stripeSubscriptionId, { expand: ['items.data.price.product'] })
  return { stripe, subscription }
}

/** What the business is on, read from its subscription: each service's item, or null without a plan or without the item. */
export async function readFlatServices(env: CloudflareEnv, db: DbClient, organizationId: string): Promise<Record<FlatService, FlatServiceItem | null>> {
  const [found, agreements] = await Promise.all([planSubscription(env, db, organizationId),
    queryAll<{ service: string }>(db, `SELECT service FROM organization_services WHERE organization_id=? AND ended_at IS NULL AND service IN (${FLAT_SERVICES.map(() => '?').join(',')})`, [organizationId, ...FLAT_SERVICES])])
  return Object.fromEntries(FLAT_SERVICES.map(service => [service, fromSubscription(found?.subscription ?? null, service, agreements.some(row => row.service === service))])) as Record<FlatService, FlatServiceItem | null>
}

/** Each service as the business agreed to it, from its current agreement rows: the catalog price the consent stated, which `flatServicePrice` requires Stripe to charge. */
export function flatServicesFromRows(rows: ReadonlyArray<{ service: string; agreed_at: string }>) {
  return Object.fromEntries(FLAT_SERVICES.map(service => {
    const agreement = rows.find(row => row.service === service)
    return [service, agreement ? { amount: SERVICE_PRICES[service].monthly, currency: 'USD', interval: 'month', since: agreement.agreed_at } : null]
  })) as Record<FlatService, { amount: number; currency: string; interval: string; since: string } | null>
}

function fromSubscription(subscription: Stripe.Subscription | null, service: FlatService, agreement: boolean): FlatServiceItem | null {
  const item = subscription ? serviceItem(subscription, service) : null
  if (!item) {
    if (agreement) throw new Error(`A ${NAMES[service]} agreement is recorded but its Stripe item is missing`)
    return null
  }
  if (!agreement) throw new Error(`Stripe subscription item ${item.id} is the ${NAMES[service]} but no agreement is recorded`)
  if (typeof item.price.unit_amount !== 'number' || !Number.isSafeInteger(item.price.unit_amount) || item.price.unit_amount < 0) throw new HTTPError({ statusCode: 502, statusMessage: `The ${NAMES[service]} subscription has no valid amount`, data: { code: 'SERVICE_BILLING_INVALID', field: `services.${service}.amount` } })
  if (item.price.recurring?.interval !== 'month' || item.price.recurring.interval_count !== 1) throw new HTTPError({ statusCode: 502, statusMessage: `The ${NAMES[service]} subscription has no valid monthly interval`, data: { code: 'SERVICE_BILLING_INVALID', field: `services.${service}.interval` } })
  return { item_id: item.id, price_id: item.price.id, amount: item.price.unit_amount, currency: item.price.currency.toUpperCase(), interval: item.price.recurring.interval, since: new Date(item.created * 1000).toISOString() }
}

/** One consent attempt: the browser names it, so a retry of the same attempt is deduplicated and a later attempt is not. */
export function isAttemptId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9-]{8,64}$/u.test(value)
}

export async function startFlatService(env: CloudflareEnv, db: DbClient, organizationId: string, service: FlatService, userId: string, attempt: string): Promise<FlatServiceItem> {
  const found = await planSubscription(env, db, organizationId)
  if (!found || !['active', 'trialing'].includes(found.subscription.status)) throw new HTTPError({ statusCode: 409, statusMessage: `Choose a plan before adding the ${NAMES[service]}; it is billed with the plan.`, data: { code: 'SERVICE_OPERATION_REFUSED', field: 'service' } })
  if (serviceItem(found.subscription, service)) throw new HTTPError({ statusCode: 409, statusMessage: `The ${NAMES[service]} is already on`, data: { code: 'SERVICE_ALREADY_ACTIVE', field: 'service' } })
  const price = await flatServicePrice(found.stripe, service)
  // The agreement row goes first: its unique index admits one activation at a time, so two clicks cannot both add an item.
  const agreementId = crypto.randomUUID()
  try {
    await execute(db, 'INSERT INTO organization_services(id,organization_id,service,terms_version,agreed_by_user_id,agreed_at) VALUES(?,?,?,?,?,?)', [agreementId, organizationId, service, FLAT_SERVICE_TERMS_VERSION[service], userId, new Date().toISOString()])
  } catch (cause) {
    throw new HTTPError({ statusCode: 409, statusMessage: `The ${NAMES[service]} is already being turned on`, cause, data: { code: 'SERVICE_CHANGE_IN_PROGRESS', field: 'service' } })
  }
  let updated: Stripe.Subscription
  try {
    // Stripe invoices today's prorated share at once and charges the plan's card; a declined card fails here and adds nothing.
    updated = await found.stripe.subscriptions.update(found.subscription.id, {
      items: [{ price: price.id, quantity: 1 }],
      proration_behavior: 'always_invoice',
      payment_behavior: 'error_if_incomplete',
      expand: ['items.data.price.product'],
    }, { idempotencyKey: `${service}-start:${organizationId}:${attempt}` })
  } catch (cause) {
    // A rejection means Stripe added nothing; a lost answer may hide an item that was added. The subscription says which.
    const after = await found.stripe.subscriptions.retrieve(found.subscription.id, { expand: ['items.data.price.product'] })
    if (serviceItem(after, service)) throw new Error(`Stripe added the ${NAMES[service]} item despite answering with an error: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    try {
      await execute(db, 'DELETE FROM organization_services WHERE id=?', [agreementId])
    } catch (cleanup) {
      throw new Error(`${cause instanceof Error ? cause.message : String(cause)} — and the ${NAMES[service]} agreement row could not be removed: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`, { cause: cleanup })
    }
    throw cause
  }
  const item = serviceItem(updated, service)
  if (!item) throw new Error(`Stripe did not add the ${NAMES[service]} item to the subscription`)
  const read = (await readFlatServices(env, db, organizationId))[service]
  if (!read || read.item_id !== item.id) throw new Error(`The ${NAMES[service]} item did not read back from the subscription`)
  return read
}

export async function endFlatService(env: CloudflareEnv, db: DbClient, organizationId: string, service: FlatService, userId: string, attempt: string): Promise<void> {
  const found = await planSubscription(env, db, organizationId)
  const item = found && serviceItem(found.subscription, service)
  if (!found || !item) throw new HTTPError({ statusCode: 409, statusMessage: `The ${NAMES[service]} is not on`, data: { code: 'SERVICE_NOT_ACTIVE', field: 'service' } })
  await found.stripe.subscriptionItems.del(item.id, { proration_behavior: 'create_prorations' }, { idempotencyKey: `${service}-end:${organizationId}:${attempt}` })
  // The subscription itself says the item is gone; only then does the agreement close.
  const after = await found.stripe.subscriptions.retrieve(found.subscription.id, { expand: ['items.data.price.product'] })
  if (serviceItem(after, service)) throw new Error(`The ${NAMES[service]} item is still on the subscription`)
  const closed = await execute(db, 'UPDATE organization_services SET ended_at=?,ended_by_user_id=? WHERE organization_id=? AND service=? AND ended_at IS NULL', [new Date().toISOString(), userId, organizationId, service])
  if (!closed.meta.changes) throw new Error(`The ${NAMES[service]} agreement row was not open to close`)
}

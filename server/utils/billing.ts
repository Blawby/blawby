import { prepareServices, type ServiceAgreement } from '~/server/utils/organization-services'
import { strategyFromAgreement } from '~/server/utils/strategy-service'
import type { PaymentMethodRow } from '~/server/utils/billing-customer'
import { catalogPlans } from '~/server/utils/billing-plans'
import type Stripe from 'stripe'
import { HTTPError } from 'nitro';
import { executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import { hasPermission } from 'better-auth/plugins'
import { organizationAdapter } from '~/server/utils/member-access'
import { getPlanEntitlements, type EntitlementsMap } from '~/server/utils/billing-entitlements'
import { entitlingSubscription, getOrganizationEntitlements, planFromSubscriptions, prepareOrganizationSubscriptionTerms, readOrganizationSubscriptions, type OrganizationSubscriptionTerms } from '~/server/utils/billing-access'
import { BASIC_HOMES, BILLING_METER_KEYS, BUSINESS_PLAN_ID, GROWTH_PLAN_ID, HOME_PRICE, isKnownRecurringPlan, isNewSalePlan, billingPlanActions, services as offers, type BillingMeterKey } from '~/shared/billing-model'
import { isCurrencyCode, type CurrencyCode } from '~/shared/currencies'
import { createStripeClient } from '~/server/utils/stripe-client'
import { stripeMeterContract, reportStripeMeterUsage } from '~/server/utils/stripe-meter-usage'
import { createStripePlanLoader } from '~/server/utils/better-auth-stripe'
import { planSubscriptionItem, recurringPriceAmount } from '~/server/utils/stripe-catalog'
import { organizationAccessControl, organizationRoles, roleMatchesSql } from '~/utils/organization-access'

/** Plan and billing's full screen, reused by a service's permitted plan review. */
export function prepareOrganizationBillingScreen(organization: string | { sql: string }) {
  const plan = prepareOrganizationBillingStatus(organization)
  const services = prepareServices(organization)
  const queries = [...plan.queries, services.query, {
    query: `SELECT u.name,u.email FROM member m JOIN user u ON u.id=m.userId WHERE m.organizationId=${typeof organization === 'string' ? '?' : organization.sql} AND ${roleMatchesSql('m.role', ['owner'])} ORDER BY m.id`,
    params: typeof organization === 'string' ? [organization] : [],
  }]
  return { queries,
    status: (rows: D1Result[], organizationId: string) => plan.read(rows.slice(0, plan.queries.length), organizationId),
    services: (rows: D1Result[]) => rows[plan.queries.length]!.results as ServiceAgreement[],
    /** What the dashboard document shows: stored rows only, no provider call. */
    async stored(rows: D1Result[], organization: { id: string; role: string }) {
      const status = plan.read(rows.slice(0, plan.queries.length), organization.id)
      const homes = rows[1]!.results[0] as { used: number; drafts: number }
      const owners = rows[plan.queries.length + 1]!.results as Array<{ name: string; email: string }>
      if (!owners.length) throw new Error('This organization has no owner')
      return { status, homes, agreements: rows[plan.queries.length]!.results as ServiceAgreement[],
        owner_name: owners.map(owner => owner.name || owner.email).join(', '), can_update: await hasBillingUpdatePermission(organization.id, organization.role) }
    },
    /**
     * The native plan screen: the stored subscription, priced by this build's catalog, with no Stripe call. Cards, invoices and the exact
     * charge are Stripe's portal, which the screen links to; `payment_methods` is empty.
     */
    async read(rows: D1Result[], organization: { id: string; name: string; role: string }, locale: string) {
      const status = plan.read(rows.slice(0, plan.queries.length), organization.id)
      const serviceRows = rows[plan.queries.length]!.results as ServiceAgreement[]
      const owners = rows[plan.queries.length + 1]!.results as Array<{ name: string; email: string }>
      if (!owners.length) throw new Error('This organization has no owner')
      const plans = catalogPlans(locale)
      const sold = isNewSalePlan(status.plan) ? plans.find(entry => entry.id === status.plan) : undefined
      const trialEnd = status.trialEnd && Date.parse(status.trialEnd) > Date.now() ? status.trialEnd : null
      // What Stripe does when the trial ends without a card is not stored; as the dashboard's plan screen says, a subscription set to cancel ends with the trial.
      const subscription_price: OrganizationBillingStatus['subscription_price'] = status.stripeSubscriptionId && sold ? { name: sold.name, amount: sold.prices[0]!.amount, currency: 'USD', interval: 'month',
        meters: [...BILLING_METER_KEYS], trial: trialEnd ? { end: trialEnd, missing_payment_method: status.cancelAtPeriodEnd ? 'cancel' : 'create_invoice' } : null } : undefined
      // The one schedule Blawby makes: Business moves to Growth when its period ends.
      const scheduled_plan = status.stripeScheduleId && status.plan === BUSINESS_PLAN_ID && status.periodEnd ? { plan: GROWTH_PLAN_ID, at: status.periodEnd } : null
      return { success: true, user_role: organization.role, organization_name: organization.name, owner_name: owners.map(owner => owner.name || owner.email).join(', '),
        billing: { ...status, subscription_price, scheduled_plan, organization_id: organization.id,
          can_update: await hasBillingUpdatePermission(organization.id, organization.role), actions: billingPlanActions(status) },
        plans, homes: plan.homes.catalog(rows.slice(1, plan.queries.length), organization.id, 0), payment_methods: [] as PaymentMethodRow[],
        services: { ...services.read(serviceRows), strategy: strategyFromAgreement(serviceRows.find(row => row.service as string === 'strategy')) }, offers: offers(),
      }
    },
  }
}

export interface BillingEnv {
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
}

export interface OrganizationBillingStatus {
  plan: string
  stripeCustomerId?: string
  stripeSubscriptionId?: string
  status?: string
  periodEnd?: string
  cancelAtPeriodEnd?: boolean
  /** Better Auth's subscription schedule for a plan change at the end of the period. */
  stripeScheduleId?: string
  /** Better Auth's copy of the trial end while the subscription is in one. */
  trialEnd?: string
  billingInterval?: 'month'
  /** The plan item's own charge, and the metered prices the subscription carries: an earlier contract may lack one added since. */
  subscription_price?: { name: string; amount: number; currency: CurrencyCode; interval: 'month'; meters: BillingMeterKey[]; trial: SubscriptionTrial | null }
  /** What the plan bills by count: its live homes. */
  usage: BillingCapacity
  entitlements: EntitlementsMap
}

/** A free trial as Stripe runs it: when it ends, and what Stripe does then when no card is on file. */
export interface SubscriptionTrial {
  end: string
  missing_payment_method: Stripe.Subscription.TrialSettings.EndBehavior.MissingPaymentMethod
}

const billingAuthorizationOptions = {
  ac: organizationAccessControl,
  roles: organizationRoles,
} as const

export function getStripe(env: BillingEnv, requestDb?: D1Database): Stripe {
  if (!env.STRIPE_SECRET_KEY) throw new Error('Stripe secret key not configured')
  return createStripeClient(env.STRIPE_SECRET_KEY, 'canonical', requestDb)
}


export async function getOrganizationBillingStatus(
  env: CloudflareEnv,
  db: DbClient,
  organizationId: string,
): Promise<OrganizationBillingStatus> {
  const plan = prepareOrganizationBillingStatus(organizationId)
  return plan.read(await executeBatch(db, plan.queries, { operation: 'Read organization billing' }), organizationId)
}

/** The plan, subscription and live-home facts share the screen's membership batch. */
export function prepareOrganizationBillingStatus(organizationId: string | { sql: string }) {
  const homes = prepareHomesQuote(organizationId)
  const terms = prepareOrganizationSubscriptionTerms(organizationId)
  const org: BatchQuery = { query: `SELECT stripeCustomerId FROM organization WHERE id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}`,
    params: typeof organizationId === 'string' ? [organizationId] : [] }
  return { queries: [org, ...homes.queries], homes, read([organizationRows, usageRows, subscriptionRows]: D1Result[], resolvedId: string): OrganizationBillingStatus {
    const organization = organizationRows!.results[0] as { stripeCustomerId: string | null } | undefined
    if (!organization) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
    const usage = usageRows!.results[0] as { used: number } | undefined
    if (!usage) throw new Error('Billing usage could not be read')
    const subscriptions = terms.read(subscriptionRows!)
    const current = subscriptions.filter(row => row.status !== 'canceled' && row.status !== 'incomplete_expired'
      && (row.status !== 'incomplete' || row.stripeSubscriptionId))
    if (current.length > 1) throw new Error('Organization has multiple current subscriptions')
    const subscription = current[0]
    const plan = planFromSubscriptions(resolvedId, subscriptions)
    const customerId = organization.stripeCustomerId ?? undefined
    if (subscription?.stripeCustomerId && subscription.stripeCustomerId !== customerId) throw new Error('Subscription customer does not match its organization')
    return { plan, stripeCustomerId: customerId, stripeSubscriptionId: subscription?.stripeSubscriptionId ?? undefined,
      status: subscription?.status, periodEnd: subscription?.periodEnd?.toISOString(), cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd,
      stripeScheduleId: subscription?.stripeScheduleId ?? undefined, trialEnd: subscription?.status === 'trialing' ? subscription.trialEnd?.toISOString() : undefined, billingInterval: billingInterval(subscription?.billingInterval ?? undefined),
      usage: { plan, homes: usage.used }, entitlements: getPlanEntitlements(plan) }
  } }
}


/** Explicit dashboard price read: the plan item's own charge, as Stripe bills it. */
export async function getOrganizationSubscriptionPrice(
  env: CloudflareEnv,
  status: OrganizationBillingStatus,
  subscription?: Stripe.Subscription,
): Promise<OrganizationBillingStatus['subscription_price']> {
  if (!status.stripeSubscriptionId) return undefined
  const native = subscription ?? await getStripe(env).subscriptions.retrieve(status.stripeSubscriptionId, { expand: ['items.data.price.product', 'items.data.price.tiers'] })
  const customerId = typeof native.customer === 'string' ? native.customer : native.customer.id
  if (customerId !== status.stripeCustomerId) throw new Error('Stripe subscription customer does not match its organization')
  const item = planSubscriptionItem(native)
  const product = item.price.product
  if (typeof product === 'string' || product.deleted) throw new Error('Stripe subscription product is unavailable')
  if (status.plan !== 'free' && product.metadata.plan_id !== status.plan) throw new Error('Stripe subscription plan does not match Better Auth')
  const interval = billingInterval(item.price.recurring?.interval)
  if (!interval || item.price.recurring?.interval_count !== 1) throw new Error('Stripe subscription has an unsupported billing interval')
  const currency = item.price.currency.toUpperCase()
  if (!isCurrencyCode(currency)) throw new Error(`Stripe subscription has unsupported currency ${item.price.currency}`)
  return { name: product.name, amount: recurringPriceAmount(item.price, item.quantity), currency, interval, meters: subscriptionMeters(native), trial: subscriptionTrial(native) }
}

/** The subscription's free trial while it is in one. */
function subscriptionTrial(native: Stripe.Subscription): SubscriptionTrial | null {
  if (native.status !== 'trialing') return null
  if (!native.trial_end || !native.trial_settings) throw new Error(`Stripe subscription ${native.id} is trialing without its trial end and settings`)
  return { end: new Date(native.trial_end * 1000).toISOString(), missing_payment_method: native.trial_settings.end_behavior.missing_payment_method }
}

/** The metered prices a subscription carries, read from its items' products (expanded): one from before a meter was added lacks it. */
function subscriptionMeters(native: Stripe.Subscription): BillingMeterKey[] {
  return BILLING_METER_KEYS.filter(key => native.items.data.some(row => typeof row.price.product !== 'string' && !row.price.product.deleted && row.price.product.metadata.product_family === key))
}

/** Every plan is monthly: a subscription on any other interval is not one Blawby sells. */
function billingInterval(value: string | undefined): 'month' | undefined {
  if (value === undefined || value === 'month') return value
  throw new Error(`Subscription billing interval ${value} is not a plan interval`)
}

/**
 * Whether the stay product `alias` is a live home, the one definition billing,
 * the plan's limit and every home's `live` read: an active home at its active
 * location that is published on the site or syncs with Airbnb (its Channex
 * mapping is enabled). Any other home is a draft, which is free.
 */
export function liveHomeSql(alias: string): string {
  return `(${alias}.kind = 'stay' AND ${alias}.active = 1
    AND EXISTS (SELECT 1 FROM product_stay_configs lc JOIN business_locations ll ON ll.organization_id = lc.organization_id AND ll.id = lc.location_id
      WHERE lc.organization_id = ${alias}.organization_id AND lc.product_id = ${alias}.id AND ll.status = 'active')
    AND (EXISTS (SELECT 1 FROM product_publications lp WHERE lp.organization_id = ${alias}.organization_id AND lp.product_id = ${alias}.id AND lp.published = 1)
      OR EXISTS (SELECT 1 FROM product_channel_mappings lm WHERE lm.organization_id = ${alias}.organization_id AND lm.product_id = ${alias}.id AND lm.enabled = 1)))`
}

const ACTIVE_HOMES_SQL = `SELECT COALESCE(SUM(MAX(1, (SELECT COUNT(*) FROM product_airbnb_listings l
  WHERE l.organization_id = p.organization_id AND l.product_id = p.id AND l.enabled = 1))), 0)
  FROM products p WHERE p.organization_id = ? AND ${liveHomeSql('p')}`
const DRAFT_HOMES_SQL = `SELECT COUNT(*) FROM products p WHERE p.organization_id = ? AND p.kind = 'stay' AND NOT ${liveHomeSql('p')}`

/** Each live home counts once, plus each active Airbnb listing after the first on that home. */
export async function countActiveHomes(db: DbClient, organizationId: string): Promise<number> {
  const row = await queryFirst<{ homes: number }>(db, `SELECT (${ACTIVE_HOMES_SQL}) AS homes`, [organizationId])
  if (!row) throw new Error('Billing usage could not be read')
  return row.homes
}

/**
 * What a plan bills by count: its live homes. A paid plan bills those past
 * the included ones at the end of the period; Basic includes its homes and no
 * more. Locations are not counted: every plan has as many as it needs.
 */
export interface BillingCapacity {
  plan: string
  homes: number
}

/**
 * Report the organization's live homes to their Stripe meter. The meter keeps
 * the last count reported in the billing period, and the subscription's
 * metered price bills it on the invoice at the end of the period, so there is
 * no charge in the middle of one. Called after every write that can change
 * the count and at each subscription change, which starts each period with
 * its count. An organization on Basic has no subscription and nothing to
 * report. A subscription from before homes were metered carries no homes
 * price: Stripe keeps the count and bills nothing for it.
 * A caller completing an already committed write supplies that context so a
 * failed report tells it the write is saved and still needs completion.
 */
export async function reportBillingUsage(env: CloudflareEnv, db: DbClient, organizationId: string, context?: { committed: true }): Promise<void> {
  try {
    // An organization that never had a Stripe customer has never subscribed.
    const organization = await queryFirst<{ customer: string | null }>(db, 'SELECT "stripeCustomerId" AS customer FROM organization WHERE id=?', [organizationId])
    if (!organization?.customer) return
    const rows = (await readOrganizationSubscriptions(env, [organizationId])).get(organizationId) ?? []
    const billed = rows.filter(row => row.status === 'active' || row.status === 'trialing' || row.status === 'past_due')
    if (billed.length > 1) throw new Error(`Organization ${organizationId} has more than one billed subscription`)
    const subscription = billed[0]
    if (!subscription) return
    if (subscription.stripeCustomerId !== organization.customer) throw new Error(`Subscription ${subscription.id} does not belong to its organization's Stripe customer`)
    const stripe = getStripe(env)
    const homes = await countActiveHomes(db, organizationId)
    const contract = env.STRIPE_BILLING_METER_MIGRATION === 'true' && subscription.stripeSubscriptionId
      ? await stripe.subscriptions.retrieve(subscription.stripeSubscriptionId)
      : undefined
    if (contract && contract.customer !== subscription.stripeCustomerId) throw new Error('The Stripe subscription belongs to a different customer')
    await reportStripeMeterUsage(stripe, 'homes', subscription.stripeCustomerId, homes, await stripeMeterContract(stripe, env, contract))
  } catch (cause) {
    if (!context?.committed) throw cause
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new HTTPError({ statusCode: 503, message: `The changes were saved, but their billing usage report did not complete. ${reason}`,
      data: { code: 'POST_WRITE_COMPLETION_FAILED', field: 'billing_usage', committed: true, organization_id: organizationId, reason }, cause })
  }
}

/** A subscription created or changed, a new period among them: its organization's count is reported again. */
export async function reportBillingUsageForSubscriptionEvent(env: CloudflareEnv, db: DbClient, event: Stripe.Event): Promise<string | undefined> {
  if (event.account || (event.type !== 'customer.subscription.created' && event.type !== 'customer.subscription.updated')) return
  const subscription = event.data.object
  const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id
  const organizations = await queryAll<{ id: string }>(db, 'SELECT id FROM organization WHERE "stripeCustomerId"=?', [customerId])
  if (organizations.length > 1) throw new Error('Stripe customer belongs to more than one organization')
  const organizationId = organizations[0]?.id
  if (organizationId) await reportBillingUsage(env, db, organizationId)
  return organizationId
}

// A NOT NULL failure aborts the whole D1 batch. A restricted write first checks
// its observed count still holds, even if every home was concurrently deleted;
// the final guard then refuses a count above its bound.
function homeGuard(organizationId: string, bound: number, mode: 'upper_bound' | 'unchanged' = 'upper_bound'): BatchQuery {
  if (mode === 'unchanged') return {
    query: `UPDATE organization SET status = NULL WHERE id = ? AND (${ACTIVE_HOMES_SQL}) <> ?`,
    params: [organizationId, organizationId, bound],
  }
  return {
    query: `UPDATE products SET active = NULL WHERE organization_id = ? AND kind = 'stay' AND active = 1 AND (${ACTIVE_HOMES_SQL}) > ?`,
    params: [organizationId, organizationId, bound],
  }
}

function guardFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /NOT NULL constraint failed: products\.active/.test(message)
}

export interface CapacityRefusal {
  status: 402
  data: { error: string; code: 'HOME_LIMIT'; homes: { used: number; covered: number } }
}

/** The refusal for a home past what Basic allows. */
export function homeLimit(used: number): CapacityRefusal {
  return {
    status: 402,
    data: {
      error: `Basic includes ${BASIC_HOMES} live home.`,
      code: 'HOME_LIMIT',
      homes: { used, covered: BASIC_HOMES },
    },
  }
}

export function capacityRefusalError(refusal: CapacityRefusal): HTTPError {
  return new HTTPError({ statusCode: refusal.status, statusMessage: refusal.data.error, data: refusal.data })
}

/** A refusal thrown by `executeWithinCapacity`, for callers that answer with a result instead. */
export function capacityRefusalOf(error: unknown): CapacityRefusal | null {
  if (!(error instanceof HTTPError) || error.status !== 402) return null
  const data = error.data as CapacityRefusal['data'] | undefined
  return data?.code === 'HOME_LIMIT' ? { status: 402, data } : null
}

/** The most homes one quote may ask about: an Airbnb account's listings, not a count to bill. */
export const MAX_HOMES_QUOTE = 500

/**
 * What adding homes costs, as the host sees it before adding them and as the
 * capacity check decides it: the plan, the homes in use now, the included
 * ones and the price of each further one; for the `count` being added, how
 * many fall beyond the included ones and what they add to the bill, and
 * whether the plan allows them at all; and the end of the current period,
 * when a paid plan's invoice bills them. Nothing is prorated: a meter bills
 * the count at the end of the period.
 */
export interface HomesQuote {
  plan: string
  currency: 'USD'
  /** The published paid-plan home charge after upgrading from Basic; explicit null on a paid plan. */
  upgrade: { billable_homes: number; unit_amount_minor: number; amount_minor: number } | null
  /** `additional_price_minor` is what each home past the included ones costs: 0 on a paid subscription from before homes were priced. */
  /** `used` counts live homes; `drafts` the homes not live, which are free. */
  homes: { used: number; drafts: number; included: number; limit: number | null; additional_price_minor: number; amount_minor: number }
  /** `count` is homes about to go live. */
  adding: { count: number; additional_homes: number; amount_minor: number; allowed: boolean }
  /** `trial_end` is when a subscription's free trial ends, `null` when it has none: usage in a trial is not billed. */
  billing: { period_end: string | null; trial_end: string | null; prorated: false }
}

export function homeActivationTerms(quote: HomesQuote) {
  return { plan: quote.plan, currency: quote.currency, amount_minor: quote.adding.amount_minor, unit_amount_minor: quote.homes.additional_price_minor,
    trial_end: quote.billing.trial_end, period_end: quote.billing.period_end }
}

/** The `adding` query of a homes quote, homes about to go live: absent is one home; otherwise an integer from 0 to the most one quote covers. */
export function parseHomesAdding(value: unknown): number {
  if (value === undefined) return 1
  const count = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(count) || count > MAX_HOMES_QUOTE) {
    throw new HTTPError({ statusCode: 422, statusMessage: `adding must be a whole number from 0 to ${MAX_HOMES_QUOTE}`, data: { code: 'INVALID_QUERY', field: 'adding' } })
  }
  return count
}

/** Homes beyond the `included` ones, priced: what `used` homes cost now, or what `adding` more would add. */
function additionalHomes(included: number, used: number, adding: number): number {
  return Math.max(0, used + adding - included) - Math.max(0, used - included)
}

/**
 * A homes price as Stripe bills it: the same amount for every live home. Any
 * other shape is not one Blawby sells and fails visibly.
 */
function homePriceMinor(price: Stripe.Price): number {
  const amount = Number(String(price.unit_amount_decimal))
  if (price.billing_scheme !== 'per_unit' || !Number.isSafeInteger(amount)) throw new Error(`Stripe homes price ${price.id} must bill each home at one amount`)
  return amount
}

/**
 * Whether this organization's plan allows `adding` more homes: Basic refuses
 * past the homes it allows, a paid plan never does. The capacity check and
 * the quote both decide by this, so a quote that allows the homes is one the
 * write will allow. Reads the subscription rows and nothing from Stripe.
 */
export async function homeAllowance(env: CloudflareEnv, db: DbClient, organizationId: string, adding: number) {
  const [used, subscriptions] = await Promise.all([countActiveHomes(db, organizationId), readOrganizationSubscriptions(env, [organizationId])])
  return homeAllowanceFrom(organizationId, used, subscriptions.get(organizationId) ?? [], adding)
}

function homeAllowanceFrom<T extends Parameters<typeof planFromSubscriptions>[1][number]>(organizationId: string, used: number, rows: T[], adding: number) {
  const plan = planFromSubscriptions(organizationId, rows)
  const paid = isKnownRecurringPlan(plan)
  return { plan, used, subscription: paid ? entitlingSubscription(organizationId, rows) : null, allowed: paid || used + adding <= BASIC_HOMES }
}

/**
 * The quote for adding `adding` homes to this organization, priced as Stripe
 * bills them. A paid plan bills every live home at the end of the period
 * through the homes price on its subscription; a subscription from before
 * homes were priced carries none and is charged nothing for them, so its price
 * per home is 0. A subscription in its free trial bills no usage until the
 * trial ends, which `trial_end` says. Basic is never billed: it includes the
 * homes it allows, and is quoted the published homes price from the Stripe
 * catalog, what each home costs once Growth or Business is chosen.
 */
export function prepareHomesQuote(organizationId: string | { sql: string }) {
  const scope = typeof organizationId === 'string' ? '?' : organizationId.sql
  const usage: BatchQuery = { query: `SELECT (${ACTIVE_HOMES_SQL.replace('?', scope)}) AS used, (${DRAFT_HOMES_SQL.replace('?', scope)}) AS drafts`,
    params: typeof organizationId === 'string' ? [organizationId, organizationId] : [] }
  const subscriptions = prepareOrganizationSubscriptionTerms(organizationId)
  return { queries: [usage, subscriptions.query], async read([usageRows, subscriptionRows]: D1Result[], env: CloudflareEnv, resolvedId: string, adding: number, native?: Stripe.Subscription): Promise<HomesQuote> {
    const usage = usageRows!.results[0] as { used: number; drafts: number } | undefined
    if (!usage) throw new Error('Billing usage could not be read')
    const allowance = homeAllowanceFrom(resolvedId, usage.used, subscriptions.read(subscriptionRows!), adding)
    return await priceHomesQuote(env, allowance, usage.drafts, adding, native)
  }, catalog([usageRows, subscriptionRows]: D1Result[], resolvedId: string, adding: number): HomesQuote {
    // The stored subscription priced by this build's catalog, for a screen read with no Stripe call: Stripe's portal shows what it bills.
    const usage = usageRows!.results[0] as { used: number; drafts: number } | undefined
    if (!usage) throw new Error('Billing usage could not be read')
    const allowance = homeAllowanceFrom(resolvedId, usage.used, subscriptions.read(subscriptionRows!), adding)
    const trialEnd = allowance.subscription?.trialEnd && allowance.subscription.trialEnd.getTime() > Date.now() ? allowance.subscription.trialEnd.toISOString() : null
    return homesQuoteFrom(allowance, usage.drafts, adding, { included: allowance.subscription ? 0 : BASIC_HOMES, additional: HOME_PRICE }, trialEnd)
  }, stored([usageRows, subscriptionRows]: D1Result[], resolvedId: string, adding: number) {
    // What the stored subscription says alone, for a screen's document, with no Stripe call.
    const usage = usageRows!.results[0] as { used: number } | undefined
    if (!usage) throw new Error('Billing usage could not be read')
    const { used, subscription, allowed } = homeAllowanceFrom(resolvedId, usage.used, subscriptions.read(subscriptionRows!), adding)
    const included = subscription ? 0 : BASIC_HOMES
    return { used, included, allowed, additional_homes: additionalHomes(included, used, adding),
      period_end: subscription?.periodEnd?.toISOString() ?? null, trial_end: subscription?.trialEnd && subscription.trialEnd.getTime() > Date.now() ? subscription.trialEnd.toISOString() : null }
  } }
}

export async function homesQuote(env: CloudflareEnv, db: DbClient, organizationId: string, adding: number, preloaded?: D1Result[]): Promise<HomesQuote> {
  const plan = prepareHomesQuote(organizationId)
  return await plan.read(preloaded ?? await executeBatch(db, plan.queries, { operation: 'Read homes quote facts' }), env, organizationId, adding)
}

async function priceHomesQuote(env: CloudflareEnv, { plan, used, subscription, allowed }: ReturnType<typeof homeAllowanceFrom<OrganizationSubscriptionTerms>>, drafts: number, adding: number, preloaded?: Stripe.Subscription): Promise<HomesQuote> {
  const stripe = getStripe(env, env.DB)
  let terms: { included: number; additional: number }
  let trialEnd: string | null = null
  if (subscription) {
    if (!subscription.stripeSubscriptionId) throw new Error(`Subscription ${subscription.id} has no Stripe subscription`)
    const native = preloaded ?? await stripe.subscriptions.retrieve(subscription.stripeSubscriptionId, { expand: ['items.data.price.product', 'items.data.price.tiers'] })
    const customerId = typeof native.customer === 'string' ? native.customer : native.customer.id
    if (customerId !== subscription.stripeCustomerId) throw new Error('Stripe subscription customer does not match its organization')
    const homes = native.items.data.find(row => typeof row.price.product !== 'string' && !row.price.product.deleted && row.price.product.metadata.product_family === 'homes')
    terms = { included: 0, additional: homes ? homePriceMinor(homes.price) : 0 }
    trialEnd = subscriptionTrial(native)?.end ?? null
  } else {
    const prices = await stripe.prices.list({ active: true, type: 'recurring', currency: 'usd', limit: 100, expand: ['data.product'] }).autoPagingToArray({ limit: 10_000 })
    const homes = prices.filter(price => typeof price.product !== 'string' && !price.product.deleted && price.product.active
      && price.product.metadata.product_family === 'homes' && price.id === price.product.metadata.monthly_price_id
      && price.recurring?.usage_type === 'metered' && price.recurring.interval === 'month' && price.recurring.interval_count === 1)
    if (homes.length !== 1) throw new Error(`Stripe catalog has ${homes.length} published homes prices; exactly one is required`)
    terms = { included: BASIC_HOMES, additional: homePriceMinor(homes[0]!) }
  }
  return homesQuoteFrom({ plan, used, subscription, allowed }, drafts, adding, terms, trialEnd)
}

function homesQuoteFrom({ plan, used, subscription, allowed }: Pick<ReturnType<typeof homeAllowanceFrom<OrganizationSubscriptionTerms>>, 'plan' | 'used' | 'subscription' | 'allowed'>, drafts: number, adding: number,
  terms: { included: number; additional: number }, trialEnd: string | null): HomesQuote {
  const added = additionalHomes(terms.included, used, adding)
  return {
    plan,
    currency: 'USD',
    upgrade: subscription ? null : { billable_homes: used + adding, unit_amount_minor: terms.additional, amount_minor: (used + adding) * terms.additional },
    homes: { used, drafts, included: terms.included, limit: subscription ? null : terms.included, additional_price_minor: terms.additional, amount_minor: additionalHomes(terms.included, 0, used) * terms.additional },
    adding: { count: adding, additional_homes: added, amount_minor: added * terms.additional, allowed },
    billing: { period_end: subscription?.periodEnd?.toISOString() ?? null, trial_end: trialEnd, prorated: false },
  }
}

/**
 * Refuse, before any provider is asked to sync it, the home going live that
 * Basic does not include: Activate asks here before Channex maps the listing.
 * A home already live adds none. The allowance the quote reports decides; the
 * write that makes the home live is still guarded by `executeWithinCapacity`.
 */
export async function requireHomeCapacity(env: CloudflareEnv, db: DbClient, organizationId: string, productId: string): Promise<void> {
  const live = await queryFirst<{ live: number }>(db, `SELECT ${liveHomeSql('p')} AS live FROM products p WHERE p.organization_id = ? AND p.id = ?`, [organizationId, productId])
  if (!live) throw new HTTPError({ statusCode: 404, statusMessage: 'Home not found', data: { code: 'PRODUCT_NOT_FOUND' } })
  if (live.live) return
  const { used, allowed } = await homeAllowance(env, db, organizationId, 1)
  if (!allowed) throw capacityRefusalError(homeLimit(used))
}

/**
 * Run a write that may make a home live: creating one, turning its location
 * back on, publishing it or enabling its Airbnb sync. A paid plan meters homes
 * and runs it as is. Basic refuses a count past the homes it includes with the
 * 402, and a caller that cannot activate homes refuses any count above the one
 * it observed, inside the same batch.
 */
export async function executeWithinCapacity(
  env: CloudflareEnv,
  db: DbClient,
  organizationId: string,
  writes: BatchQuery[],
  options: { operation?: string; action: string; allowHomeActivation?: boolean },
): Promise<D1Result[]> {
  const { used: homes, plan } = await homeAllowance(env, db, organizationId, 0)
  const restricted = options.allowHomeActivation === false
  const startingGuard = restricted ? [homeGuard(organizationId, homes, 'unchanged')] : []
  const guard = restricted ? [homeGuard(organizationId, homes)] : isKnownRecurringPlan(plan) ? [] : [homeGuard(organizationId, Math.max(homes, BASIC_HOMES))]
  let results: D1Result[]
  try {
    results = (await executeBatch(db, [...startingGuard, ...writes, ...guard], { operation: options.operation })).slice(startingGuard.length)
  } catch (error) {
    if (/NOT NULL constraint failed: organization\.status/.test(error instanceof Error ? error.message : String(error))) {
      throw new HTTPError({ statusCode: 409, message: 'The live homes changed before this edit. Reload the current state and try again.', data: {
        code: 'HOME_STATE_CHANGED', operation_completed: false,
      }, cause: error })
    }
    if (!guardFailure(error)) throw error
    if (restricted) {
      throw new HTTPError({ statusCode: 409, message: 'Make homes live in the dashboard.', data: {
        code: 'HOME_ACTIVATION_REQUIRES_DASHBOARD', action_required: true, operation_completed: false,
      }, cause: error })
    }
    throw capacityRefusalError(homeLimit(homes))
  }
  await reportBillingUsage(env, db, organizationId, { committed: true })
  return results
}

// ── Organization entitlements ─────────────────────────────────────────────────

export async function hasOrganizationEntitlement(
  env: CloudflareEnv,
  organizationId: string,
  key: string,
): Promise<boolean> {
  return (await getOrganizationEntitlements(env, organizationId))[key] === true
}

// ── Stripe helpers ────────────────────────────────────────────────────────────

/** The plan a Better Auth subscription schedule moves to at the end of the period, read from Stripe. */
export async function scheduledPlanChange(env: CloudflareEnv, scheduleId: string): Promise<{ plan: string; at: string } | null> {
  const stripe = getStripe(env)
  const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId)
  if (schedule.status !== 'active' && schedule.status !== 'not_started') return null
  const next = schedule.phases.find(phase => phase.start_date * 1000 > Date.now())
  if (!next) return null
  // The phase also carries the metered items and any service item; the plan is the item on a plan price.
  const plans = await createStripePlanLoader(stripe, env)()
  const priceIds = next.items.map(item => typeof item.price === 'string' ? item.price : item.price.id)
  const matched = plans.filter(row => priceIds.includes(row.priceId!))
  if (new Set(matched.map(row => row.name)).size !== 1) throw new Error(`Subscription schedule ${scheduleId} does not move to exactly one plan in the catalog`)
  const plan = matched[0]!
  return { plan: plan.name.toLowerCase(), at: new Date(next.start_date * 1000).toISOString() }
}

export async function requireBillingAccess(
  env: CloudflareEnv,
  db: DbClient,
  organizationId: string,
  userId: string,
): Promise<void> {
  void db
  const adapter = await organizationAdapter(env)
  const membership = await adapter.findMemberByOrgId({
    userId,
    organizationId,
  })
  if (!membership) throw new HTTPError({ statusCode: 403, statusMessage: 'Access denied: Not a member of this organization' })
  if (!await hasBillingUpdatePermission(organizationId, String(membership.role))) {
    throw new HTTPError({ statusCode: 403, statusMessage: 'Access denied: Only owners can manage billing' })
  }
}

export async function hasBillingUpdatePermission(organizationId: string, role: string): Promise<boolean> {
  return await hasPermission({
    organizationId,
    role,
    options: billingAuthorizationOptions,
    permissions: { billing: ['update'] },
  }, undefined as never)
}


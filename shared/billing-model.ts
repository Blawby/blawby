/**
 * Canonical billing-plan policy shared by server loaders and client billing
 * callers. Stripe may retain products for plans that are no longer sold; those
 * catalog records remain runtime identities only for the contracts already
 * using them; only the current offers may be purchased.
 */

export const STARTER_PLAN_ID = 'free' as const
export const GROWTH_PLAN_ID = 'growth' as const
export const COMMERCE_PLAN_ID = 'commerce' as const
export const MARKETING_PLAN_ID = 'marketing' as const
export const BUSINESS_PLAN_ID = 'business' as const

/** Paid plans that may be purchased or attached to a new handoff. */
export const NEW_SALE_PAID_PLAN_IDS = Object.freeze([GROWTH_PLAN_ID, BUSINESS_PLAN_ID] as const)

/** Recurring plan identities accepted by runtime billing projections. */
export const KNOWN_RECURRING_PLAN_IDS = Object.freeze([
  ...NEW_SALE_PAID_PLAN_IDS,
  COMMERCE_PLAN_ID,
  MARKETING_PLAN_ID,
] as const)

export type StarterPlanId = typeof STARTER_PLAN_ID
export type NewSalePlanId = typeof NEW_SALE_PAID_PLAN_IDS[number]
export type KnownRecurringPlanId = typeof KNOWN_RECURRING_PLAN_IDS[number]
export type BillingPlanId = StarterPlanId | KnownRecurringPlanId

/** The choices both account clients show; Better Auth still owns and authorizes each change. */
export function billingPlanActions(status: {
  plan: string; stripeSubscriptionId?: string; status?: string; cancelAtPeriodEnd?: boolean
}, scheduledPlan: { plan: string; at: string } | null) {
  if (status.cancelAtPeriodEnd || scheduledPlan) return { label: null, changes: [], restore: true } as const
  if (status.status === 'past_due') return { label: null, changes: [], restore: false } as const
  if (status.plan === STARTER_PLAN_ID && !status.stripeSubscriptionId) return {
    label: 'Choose a plan', changes: NEW_SALE_PAID_PLAN_IDS.map(plan => ({ plan, timing: 'immediate' as const })), restore: false,
  }
  if (status.plan === BUSINESS_PLAN_ID) return {
    label: 'Change plan', changes: [{ plan: GROWTH_PLAN_ID, timing: 'period_end' as const }], restore: false,
  }
  return { label: 'Upgrade to Business', changes: [{ plan: BUSINESS_PLAN_ID, timing: 'immediate' as const }], restore: false }
}

/** Fixed USD monthly offers: each plan is one flat price at quantity 1. */
export const PAID_PLAN_PRICES: Readonly<Record<NewSalePlanId, { monthly: number }>> = Object.freeze({
  [GROWTH_PLAN_ID]: Object.freeze({ monthly: 4900 }),
  [BUSINESS_PLAN_ID]: Object.freeze({ monthly: 14900 }),
})

/** Services Blawby's people perform, priced in USD cents per month and sold beside the plan. */
export const SERVICE_PRICES = Object.freeze({
  strategy: Object.freeze({ monthly: 200000 }),
})

/** Live homes (places to stay, each a lodging unit) Basic allows; Growth and Business bill every live home. */
export const BASIC_HOMES = 1

/** USD cents for each live home, per month, the same on Growth and Business. */
export const HOME_PRICE = 400

/** Business's Payments fee: a share of the payment volume it captures. */
export const PAYMENTS_FEE_RATE = 0.014

/** Managed ads' share of the connected Google Ads account's spend. */
export const AD_SPEND_RATE = 0.1

/** Newsletter contact storage follows Resend's model, including retained opt-outs. */
export const NEWSLETTER_CONTACTS = Object.freeze({ included: 1000, block_size: 1000, block_price: 2000 })

/** The last reported number of additional contact blocks bills once per period. */
export function newsletterContactBlocks(contacts: number): number {
  if (!Number.isSafeInteger(contacts) || contacts < 0) throw new Error('Newsletter contacts must be a nonnegative integer')
  return Math.ceil(Math.max(contacts - NEWSLETTER_CONTACTS.included, 0) / NEWSLETTER_CONTACTS.block_size)
}

export const NEWSLETTER_PRICING = `${NEWSLETTER_CONTACTS.included.toLocaleString('en-US')} contacts included; ${formatPlanPrice(NEWSLETTER_CONTACTS.block_price)} per additional ${NEWSLETTER_CONTACTS.block_size.toLocaleString('en-US')} contacts/month`
export const NEWSLETTER_BILLING = 'Additional contacts are billed in blocks, rounded up, at the end of the period. Retained unsubscribed contacts count toward your allowance.'

/** USD cents as the pricing page writes a plan price: "$49", "$2,000". The catalog sells in USD only. */
export function formatPlanPrice(cents: number): string {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 0 })
}

/** The existing plan-price formatter for views that already have their provider amount. */
export function formatPlanRecurring(cents: number, currency: string): string {
  if (currency.toUpperCase() !== 'USD') throw new Error(`Plan prices are sold in USD, not ${currency}`)
  return `${formatPlanPrice(cents)}/mo`
}

/** A rate as the percent Stripe writes it: 0.014 → "1.4". */
export function ratePercent(rate: number): string {
  return String(Math.round(rate * 1e6) / 1e4)
}

/** Stripe's phrasing for the per-unit charge: "$4 per home per month". */
export function homePrice(): string {
  return `$${HOME_PRICE / 100} per home per month`
}

/** The pricing page's and its Markdown's beta notice: new subscribers get each later price; a subscription keeps its prices for 12 months. */
export const PRICING_NOTICE = 'Beta pricing. Prices will rise for new subscribers as Blawby grows; you keep the price you subscribe at for 12 months.'

/**
 * Beta spots: each business that starts a paid plan from BETA_STARTED_AT takes
 * one of BETA_SPOTS. Once they are taken, new subscribers pay NEXT_HOME_PRICE
 * (USD cents) per home.
 */
export const BETA_SPOTS = 10
export const BETA_STARTED_AT = '2026-10-30T00:00:00.000Z'
export const NEXT_HOME_PRICE = 1200

/** The per-home price after the beta spots, as the struck price shows it: "$12". */
export function nextHomePrice(): string {
  return `$${NEXT_HOME_PRICE / 100}`
}

/** The notice under the plans and in their Markdown: the beta spots left, or the beta notice once none are. */
export function pricingNotice(betaSpotsLeft: number): string {
  if (betaSpotsLeft < 1) return PRICING_NOTICE
  return `Beta pricing: ${betaSpotsLeft} of ${BETA_SPOTS} spots left. After that, new subscribers pay ${nextHomePrice()} per home per month. You keep the price you subscribe at for 12 months.`
}

/** The fee as the pricing page and the plan screen state it. */
export const PAYMENTS_FEE = `${ratePercent(PAYMENTS_FEE_RATE)}% of payment volume, plus Stripe fees`

/** What Business adds to Growth, each with its one line: what an upgrade gains and a change to Growth ends. */
export const BUSINESS_ADDITIONS = Object.freeze([
  { id: 'payments', label: 'Online payments and direct stay booking', summary: PAYMENTS_FEE },
  { id: 'google-ads', label: 'Google Ads campaigns', summary: 'List and inspect campaigns; create Search campaigns and update status or budgets' },
  { id: 'calendar-sync', label: 'Google Calendar sync', summary: 'Busy on your calendar? Booked out on your website. New bookings show up on your calendar' },
  { id: 'airbnb-sync', label: 'Airbnb sync', summary: 'Reservations, nightly rates and open dates stay in step with Airbnb' },
  { id: 'newsletter', label: 'Newsletters', summary: NEWSLETTER_PRICING },
] as const)

/**
 * What a plan subscription bills beside its flat price, each a Stripe meter
 * and the monthly metered price that bills it at the end of the period:
 *
 * - homes report their live count (`last`), each billed at the home price;
 *   locations are never billed;
 * - captured volume, Stripe cost and ad spend report USD cents as they occur
 *   (`sum`), billed at a flat rate per cent.
 *
 * `plans` names the plans whose subscription carries the price.
 */
export const BILLING_METERS = Object.freeze({
  homes: Object.freeze({
    name: 'Home',
    eventName: 'krabiclaw_homes',
    replacementEventName: 'blawby_homes',
    formula: 'last',
    unitLabel: 'home',
    plans: [GROWTH_PLAN_ID, BUSINESS_PLAN_ID],
    unitAmountDecimal: String(HOME_PRICE),
    description: `${homePrice()}.`,
  }),
  captured_volume: Object.freeze({
    name: 'Payments fee',
    eventName: 'krabiclaw_captured_volume',
    replacementEventName: 'blawby_captured_volume',
    formula: 'sum',
    unitLabel: 'cent',
    plans: [BUSINESS_PLAN_ID],
    unitAmountDecimal: String(PAYMENTS_FEE_RATE),
    description: `${ratePercent(PAYMENTS_FEE_RATE)}% of payment volume.`,
  }),
  stripe_cost: Object.freeze({
    name: 'Stripe fees',
    eventName: 'krabiclaw_stripe_cost',
    replacementEventName: 'blawby_stripe_cost',
    formula: 'sum',
    unitLabel: 'cent',
    plans: [BUSINESS_PLAN_ID],
    unitAmountDecimal: '1',
    description: 'Stripe fees on your payments, at cost.',
  }),
  ad_spend: Object.freeze({
    name: 'Managed ads',
    eventName: 'krabiclaw_ad_spend',
    replacementEventName: 'blawby_ad_spend',
    formula: 'sum',
    unitLabel: 'cent',
    plans: [BUSINESS_PLAN_ID],
    unitAmountDecimal: String(AD_SPEND_RATE),
    description: `${ratePercent(AD_SPEND_RATE)}% of monthly ad spend for campaigns we manage.`,
  }),
  newsletter_contacts: Object.freeze({
    name: 'Newsletter contacts',
    eventName: 'blawby_newsletter_contacts',
    replacementEventName: 'blawby_newsletter_contacts',
    formula: 'last',
    unitLabel: '1k contacts',
    plans: [BUSINESS_PLAN_ID],
    unitAmountDecimal: String(NEWSLETTER_CONTACTS.block_price),
    description: `${NEWSLETTER_PRICING}. ${NEWSLETTER_BILLING}`,
  }),
} as const)

export type BillingMeterKey = keyof typeof BILLING_METERS
export const BILLING_METER_KEYS = Object.freeze(Object.keys(BILLING_METERS) as BillingMeterKey[])

/** The metered prices a plan's subscription carries, in catalog order. */
export function planMeters(planId: string): BillingMeterKey[] {
  return BILLING_METER_KEYS.filter(key => (BILLING_METERS[key].plans as readonly string[]).includes(planId))
}

/**
 * The services as they are offered everywhere — the pricing page and its
 * Markdown, the plan screen, Insights and Today — each turned on and off only
 * in Plan and billing.
 */
export const SERVICES = Object.freeze({
  managed_ads: Object.freeze({
    name: 'Managed ads',
    description: 'Chris hand-manages the campaigns in your connected Google Ads account — budgets, creative direction and conversion rate — and meets with you weekly.',
    price: `${ratePercent(AD_SPEND_RATE)}% of monthly ad spend`,
    billing: 'Billed at the end of each month on your Business subscription. Connecting Google Ads and reading its results in Insights is free.',
    consent: 'By turning it on you agree to the stated share of monthly ad spend, read from Google each day and billed on your plan invoice. Google bills the ad spend itself to your Google Ads account.',
    ending: 'Turning it off stops Chris managing your campaigns. Today’s spend is excluded if you turn it off before the day closes in your Google Ads account’s time zone; earlier managed days are still billed. Keep Google Ads connected until earlier managed spend has been counted; each day is counted after two days.',
  }),
  strategy: Object.freeze({
    name: 'SEO and marketing strategy',
    description: 'Julia leads your SEO strategy, hand-writes blog posts written to rank, meets with you weekly and is on chat with you.',
    price: `$${(SERVICE_PRICES.strategy.monthly / 100).toLocaleString('en-US')} per month`,
    billing: 'Added to your plan subscription and billed monthly by Stripe, prorated from the day you agree.',
    consent: 'By turning it on you agree to the stated monthly price, added to your plan subscription and charged to its card. Stripe charges today’s prorated share immediately.',
    ending: 'Turning it off ends Julia’s service now. Stripe credits the unused part of this period to your next invoice.',
  }),
})

export function normalizeBillingPlanId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  return normalized || null
}

export function isKnownBillingPlan(value: unknown): value is BillingPlanId {
  return value === STARTER_PLAN_ID || isKnownRecurringPlan(value)
}

export function isKnownRecurringPlan(value: unknown): value is KnownRecurringPlanId {
  return typeof value === 'string'
    && (KNOWN_RECURRING_PLAN_IDS as readonly string[]).includes(value)
}

export function isNewSalePlan(value: unknown): value is NewSalePlanId {
  return typeof value === 'string'
    && (NEW_SALE_PAID_PLAN_IDS as readonly string[]).includes(value)
}

/**
 * Validate a paid plan used by a new sale, checkout, or ownership handoff.
 * Starter is intentionally not accepted here because it has no subscription;
 * callers that support cancellation/free state should handle `free` explicitly.
 */
export function assertNewSalePlan(value: unknown): NewSalePlanId {
  const normalized = normalizeBillingPlanId(value)
  if (isNewSalePlan(normalized)) return normalized
  throw new Error(`Unknown paid plan "${normalized ?? String(value)}"`)
}

/** Surcharge policy shared by web and native clients; fee explanations live on the pricing page. */
export const SURCHARGE_POLICY = Object.freeze({
  surcharge: 'Pass credit card fees on to the buyer. The surcharge is shown before they pay and included in the total. Stripe caps it for each card and never adds one to debit or prepaid cards.',
  minimum_basis_points: 1,
  maximum_basis_points: 10_000,
})

/** Ordered service requirements and the permitted next step, shared by web and native. */
export function billingServiceScreen(service: 'managed_ads' | 'strategy', requirements: Record<string, boolean>, input: { on: boolean; can_update: boolean; org_slug: string; subscription_status?: string }) {
  const definitions = service === 'managed_ads' ? [
    { id: 'google_ads_usd', label: 'Google Ads connected and billed in USD' },
    { id: 'business_plan', label: 'Business subscription with managed-ads billing' },
    { id: 'default_payment_method', label: 'Default billing payment method' },
  ] : [{ id: 'paid_plan', label: 'Active paid subscription' }]
  const rows = definitions.map(row => {
    const met = requirements[row.id]
    if (typeof met !== 'boolean') throw new Error(`Service requirement ${row.id} was not read`)
    return { ...row, met }
  })
  const base = `/dashboard/${encodeURIComponent(input.org_slug)}`
  let next_action: { id: 'connect_google_ads' | 'review_plan' | 'payment_method'; label: string; detail: string; to: string | null } | null = null
  if (input.can_update && !input.on) {
    if (service === 'managed_ads' && !requirements.google_ads_usd) next_action = {
      id: 'connect_google_ads', label: 'Connect Google Ads', detail: 'Choose the Google Ads account you want Chris to manage. Managed ads uses accounts billed in USD.', to: `${base}/integrations/google-ads?service=managed-ads`,
    }
    else if (input.subscription_status === 'past_due') next_action = {
      id: 'payment_method', label: 'Resolve overdue payment', detail: 'Review the unpaid subscription in Stripe before turning on this service.', to: null,
    }
    else if (service === 'managed_ads' ? !requirements.business_plan : !requirements.paid_plan) next_action = {
      id: 'review_plan', label: service === 'managed_ads' ? 'Review Business plan' : 'Choose a plan',
      detail: service === 'managed_ads' ? 'Business includes the billing support for managed ads.' : 'Choose a paid plan to add this service to your subscription.',
      to: `${base}/billing/upgrade?service=${service === 'managed_ads' ? 'managed-ads' : 'strategy'}`,
    }
    else if (service === 'managed_ads' && !requirements.default_payment_method) next_action = {
      id: 'payment_method', label: 'Add payment method', detail: 'Save a default payment method for your plan in Stripe.', to: null,
    }
  }
  return { requirements: rows, next_action, can_agree: input.can_update && !input.on && rows.every(row => row.met), can_end: input.can_update && input.on }
}

import { memoize } from './memoize'
import { platformText } from '~/shared/platform-locales'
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
  plan: string; stripeSubscriptionId?: string; status?: string; cancelAtPeriodEnd?: boolean; cancelAt?: string; stripeScheduleId?: string
}) {
  if (status.cancelAtPeriodEnd || status.cancelAt || status.stripeScheduleId) return {
    label: null, changes: [], restore: Boolean(status.stripeSubscriptionId && (status.status === 'active' || status.status === 'trialing')),
  } as const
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

export const PAYMENTS_FEE_MODES = ['standard', 'separate'] as const
export type PaymentsFeeMode = typeof PAYMENTS_FEE_MODES[number]
export const PAYMENTS_FEE_TERMS_VERSION = '2026-12-21'

/** The versioned payment terms shown before a business starts Stripe onboarding. */
export const PAYMENTS_FEE_TERMS = `Blawby Payments is a Business plan feature. Stripe processes payments through your connected account. With Standard, Stripe deducts its processing fees and Blawby's ${ratePercent(PAYMENTS_FEE_RATE)}% application fee from each captured payment. The percentage applies to the amount captured, including tax and any separately disclosed card surcharge. Blawby's fee is rounded to the nearest minor unit of the payment currency, with half units rounded up. The buyer does not pay the Blawby application fee as an extra charge.

If you choose Separate fee billing, the captured amount is credited to your connected account before refunds, disputes or other adjustments. Blawby pays the Stripe costs attributable to your account and bills them and ${ratePercent(PAYMENTS_FEE_RATE)}% of captured payment volume on your Business subscription. Attributable costs can include payment processing, payout, account and dispute costs. Stripe costs or credits received after an invoice closes are applied to a later billing period. The terms in your existing agreement continue to apply to payments taken under that agreement. Outstanding charges and credits still apply after cancellation or a change in fee method.

Stripe provides onboarding, processing and payouts under the applicable Stripe terms. Stripe attempts to debit the connected account for refunds and disputed direct charges. Stripe's processing and currency conversion fees are generally retained when a payment is refunded. Blawby's Standard application fee is retained on full and partial refunds and disputes. Separate fee billing reports the captured payment volume without reducing that volume for refunds or disputes. Stripe handles negative balances according to the account's Stripe agreement. Separate fee billing applies to how payment fees are collected. Confirm with your own adviser and bank that your account and payment arrangements meet the rules that apply to client funds.`

export function isPaymentsFeeMode(value: unknown): value is PaymentsFeeMode {
  return value === 'standard' || value === 'separate'
}

/** Managed ads' share of the connected Google Ads account's spend. */
export const AD_SPEND_RATE = 0.1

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
export const PAYMENTS_FEE = `${ratePercent(PAYMENTS_FEE_RATE)}% per payment, plus Stripe processing fees`

export const PAYMENTS_FEE_COLLECTION_LINES = [
  'By default, both fees are deducted from each payment.',
  'Separate monthly billing is available during setup.',
] as const
export const PAYMENTS_FEE_COLLECTION = PAYMENTS_FEE_COLLECTION_LINES.join(' ')

/** What Business adds to Growth, each with its one line: what an upgrade gains and a change to Growth ends. */
export const BUSINESS_ADDITIONS = Object.freeze([
  { id: 'payments', label: 'Blawby Payments and direct stay booking', summary: `${PAYMENTS_FEE}. ${PAYMENTS_FEE_COLLECTION}` },
  { id: 'google-ads', label: 'Google Ads campaigns', summary: 'List and inspect campaigns; create Search campaigns and update status or budgets' },
  { id: 'calendar-sync', label: 'Google Calendar sync', summary: 'Busy on your calendar? Booked out on your website. New bookings show up on your calendar' },
  { id: 'airbnb-sync', label: 'Airbnb sync', summary: 'Reservations, nightly rates and open dates stay in step with Airbnb' },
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
export const services = memoize((locale: string = 'en') => (Object.freeze({
  managed_ads: Object.freeze({
    name: platformText(locale, 'cms_metadata.registry.managed_ads_2e972e'),
    description: platformText(locale, 'cms_metadata.registry.chris_hand_manages_the_campaigns_in_your_connected_google_ads_account_budgets_9a1165'),
    price: platformText(locale, 'cms_metadata.registry.value_1_of_monthly_ad_spend_8b2be7', { value_1: ratePercent(AD_SPEND_RATE) }),
    billing: platformText(locale, 'cms_metadata.registry.billed_at_the_end_of_each_month_on_your_business_subscription_connecting_a66a90'),
    consent: platformText(locale, 'cms_metadata.registry.by_turning_it_on_you_agree_to_the_stated_share_of_monthly_5e9203'),
    ending: platformText(locale, 'cms_metadata.registry.turning_it_off_stops_chris_managing_your_campaigns_today_s_spend_is_7fb181'),
  }),
  strategy: Object.freeze({
    name: platformText(locale, 'cms_metadata.registry.seo_and_marketing_strategy_703d7f'),
    description: platformText(locale, 'cms_metadata.registry.julia_leads_your_seo_strategy_hand_writes_blog_posts_written_to_rank_cb8f70'),
    price: platformText(locale, 'cms_metadata.registry.value_1_per_month_05274f', { value_1: (SERVICE_PRICES.strategy.monthly / 100).toLocaleString('en-US') }),
    billing: platformText(locale, 'cms_metadata.registry.added_to_your_plan_subscription_and_billed_monthly_by_stripe_prorated_from_2b93ff'),
    consent: platformText(locale, 'cms_metadata.registry.by_turning_it_on_you_agree_to_the_stated_monthly_price_added_c20fd1'),
    ending: platformText(locale, 'cms_metadata.registry.turning_it_off_ends_julia_s_service_now_stripe_credits_the_unused_0e9dbd'),
  }),
})), { getKey: (locale: string = 'en') => locale })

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
    { id: 'google_ads', label: 'Google Ads connected' },
    { id: 'business_plan', label: 'Business subscription' },
  ] : [{ id: 'paid_plan', label: 'Active paid subscription' }]
  const rows = definitions.map(row => {
    const met = requirements[row.id]
    if (typeof met !== 'boolean') throw new Error(`Service requirement ${row.id} was not read`)
    return { ...row, met }
  })
  const base = `/dashboard/${encodeURIComponent(input.org_slug)}`
  let next_action: { id: 'connect_google_ads' | 'review_plan' | 'payment_method'; label: string; detail: string; to: string | null } | null = null
  if (input.can_update && !input.on) {
    if (service === 'managed_ads' && !requirements.google_ads) next_action = {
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
  }
  return { requirements: rows, next_action, can_agree: input.can_update && !input.on && rows.every(row => row.met), can_end: input.can_update && input.on }
}

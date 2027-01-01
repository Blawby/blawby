import { HTTPError } from 'nitro'
import type Stripe from 'stripe'
import { execute, executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import type { CloudflareEnv } from '~/server/utils/auth'
import { readCheckoutSeller } from '~/server/utils/billing-access'
import { connectedBuyerCustomer, type ConnectedBuyer } from '~/server/utils/billing-customer'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { createStripeClient } from '~/server/utils/stripe-client'
import { isPaymentsFeeMode, PAYMENTS_FEE_TERMS_VERSION, planMeters, type PaymentsFeeMode } from '~/shared/billing-model'
import { attachPaymentMeterPrices } from '~/server/utils/better-auth-stripe'
import { paymentUsagePricing } from '~/server/domain/payments/usage'
import { isDemoOrganization } from '~/shared/demo'
import { paymentsSetup } from '~/shared/offers'
import { connectStatusPresentation } from '~/shared/payment-display'
import { platformText } from '~/shared/platform-locales'
import { normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'

export type StripeConnectStatus =
  | 'creating'
  | 'creation_failed'
  | 'action_required'
  | 'pending_review'
  | 'restricted'
  | 'ready'

// Stripe's generally available payments countries: https://stripe.com/global.
// CountrySpecs also returns VN with card support, but Connect Onboarding rejects it.
// Preview and extended-network markets aren't self-serve merchant onboarding.
export const STRIPE_CONNECT_ONBOARDING_COUNTRIES: readonly string[] = [
  'AU', 'AT', 'BE', 'BR', 'BG', 'CA', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR',
  'DE', 'GI', 'GR', 'HK', 'HU', 'IE', 'IT', 'JP', 'LV', 'LI', 'LT', 'LU', 'MY',
  'MT', 'MX', 'NL', 'NZ', 'NO', 'PL', 'PT', 'RO', 'SG', 'SK', 'SI', 'ES', 'SE',
  'CH', 'TH', 'AE', 'GB', 'US',
]

export type StripeCapabilityStatus = 'active' | 'pending' | 'restricted' | 'unsupported'
export type StripeCapabilityResolution = 'contact_stripe' | 'no_resolution' | 'provide_info'

export interface StripeConnectRequirement {
  awaiting_action_from: 'stripe' | 'user'
  deadline_status: 'currently_due' | 'eventually_due' | 'past_due'
  description: string
  errors: string[]
}

export interface StripeConnectedAccount {
  id: string
  organization_id: string
  stripe_account_id: string | null
  fee_mode: PaymentsFeeMode
  fee_terms_version: string | null
  /** The country selected at setup and verified against Stripe. */
  country: string | null
  livemode: boolean
  status: StripeConnectStatus
  card_payments_status: StripeCapabilityStatus | null
  /** Pass on credit card fees: the surcharge rate in basis points, bounded by Stripe's maximum per card; null is off. */
  surcharge_basis_points: number | null
  requirements: StripeConnectRequirement[]
  stripe_refreshed_at: string | null
  last_error: string | null
  created_at: string
  updated_at: string
}

export function validatedSurchargeBasisPoints(points: number | null): number | null {
  if (points !== null && (!Number.isSafeInteger(points) || points <= 0 || points > 10_000)) throw new Error('Surcharge rate is invalid')
  return points
}

interface StripeConnectedAccountRow {
  id: string
  organization_id: string
  stripe_account_id: string | null
  fee_mode: PaymentsFeeMode
  fee_terms_version: string | null
  country: string | null
  livemode: number | boolean
  status: StripeConnectStatus
  card_payments_status: StripeCapabilityStatus | null
  surcharge_basis_points: number | null
  requirements_json: string
  stripe_refreshed_at: string | null
  last_error: string | null
  created_at: string
  updated_at: string
}

export interface StripeConnectProjection {
  reservationId: string
  organizationId: string
  stripeAccountId: string
  country: string | null
  livemode: boolean
  cardPaymentsStatus: StripeCapabilityStatus | null
  /** Stripe's resolution for each reason the card payments capability is not active. */
  cardPaymentsResolutions: StripeCapabilityResolution[]
  requirements: StripeConnectRequirement[]
  stripeRefreshedAt: string
  financialContractSupported?: boolean
}

export function parseRequirements(value: string): StripeConnectRequirement[] {
  const parsed = JSON.parse(value) as unknown
  if (!Array.isArray(parsed)) throw new Error('Stored Stripe Connect requirements are invalid')
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Stored Stripe Connect requirement is invalid')
    const requirement = item as Record<string, unknown>
    if (
      (requirement.awaiting_action_from !== 'stripe' && requirement.awaiting_action_from !== 'user')
      || (requirement.deadline_status !== 'currently_due' && requirement.deadline_status !== 'eventually_due' && requirement.deadline_status !== 'past_due')
      || typeof requirement.description !== 'string'
      || !Array.isArray(requirement.errors)
      || !requirement.errors.every(error => typeof error === 'string')
    ) throw new Error('Stored Stripe Connect requirement is invalid')
  }
  return parsed as StripeConnectRequirement[]
}

function mapConnectedAccount(row: StripeConnectedAccountRow): StripeConnectedAccount {
  const { livemode, requirements_json, ...account } = row
  if (!isPaymentsFeeMode(account.fee_mode)) throw new Error('Invalid Stripe account fee mode')
  return { ...account, livemode: Boolean(livemode), requirements: parseRequirements(requirements_json) }
}

export function stripeLivemodeFromKey(secretKey: string): boolean {
  if (/^(?:sk|rk)_live_/u.test(secretKey)) return true
  if (/^(?:sk|rk)_test_/u.test(secretKey)) return false
  throw new Error('Stripe key mode cannot be determined')
}

/** The platform's own mode, set by its key. Platform billing and usage only ever run in this mode. */
export function platformLivemode(env: CloudflareEnv): boolean {
  if (!env.STRIPE_SECRET_KEY) throw new HTTPError({ statusCode: 503, statusMessage: 'Payments are unavailable' })
  return stripeLivemodeFromKey(env.STRIPE_SECRET_KEY)
}

/** A demo organization takes payments in Stripe test mode; every other business in the platform's mode. */
export function organizationPaymentsLivemode(env: CloudflareEnv, organization: { subdomain?: string | null }): boolean {
  return isDemoOrganization(organization) ? false : platformLivemode(env)
}

/**
 * The tenant-payments Stripe keys for one mode, or null when that mode is not
 * configured. The platform mode uses the platform's keys; a live platform also
 * holds the same Stripe account's test-mode keys (STRIPE_TEST_*) for demo
 * organizations.
 */
type PaymentsStripeEnv = Partial<Pick<CloudflareEnv, 'DB' | 'STRIPE_SECRET_KEY' | 'NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY'
  | 'STRIPE_PAYMENTS_METHOD_CONFIGURATION' | 'STRIPE_CONNECT_WEBHOOK_SECRET' | 'STRIPE_PAYMENTS_WEBHOOK_SECRET'
  | 'STRIPE_TEST_SECRET_KEY' | 'STRIPE_TEST_PUBLISHABLE_KEY' | 'STRIPE_TEST_PAYMENTS_METHOD_CONFIGURATION'
  | 'STRIPE_TEST_CONNECT_WEBHOOK_SECRET' | 'STRIPE_TEST_PAYMENTS_WEBHOOK_SECRET'>>

export function paymentsStripeKeys(env: PaymentsStripeEnv, livemode: boolean) {
  if (!env.STRIPE_SECRET_KEY) return null
  const keys = livemode === stripeLivemodeFromKey(env.STRIPE_SECRET_KEY)
    ? { secretKey: env.STRIPE_SECRET_KEY, publishableKey: env.NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY, methodConfiguration: env.STRIPE_PAYMENTS_METHOD_CONFIGURATION, connectWebhookSecret: env.STRIPE_CONNECT_WEBHOOK_SECRET, paymentsWebhookSecret: env.STRIPE_PAYMENTS_WEBHOOK_SECRET }
    : { secretKey: env.STRIPE_TEST_SECRET_KEY, publishableKey: env.STRIPE_TEST_PUBLISHABLE_KEY, methodConfiguration: env.STRIPE_TEST_PAYMENTS_METHOD_CONFIGURATION, connectWebhookSecret: env.STRIPE_TEST_CONNECT_WEBHOOK_SECRET, paymentsWebhookSecret: env.STRIPE_TEST_PAYMENTS_WEBHOOK_SECRET }
  if (!keys.secretKey || stripeLivemodeFromKey(keys.secretKey) !== livemode) return null
  return { ...keys, secretKey: keys.secretKey }
}

export function paymentsStripe(env: PaymentsStripeEnv, livemode: boolean): Stripe {
  const keys = paymentsStripeKeys(env, livemode)
  if (!keys) throw new HTTPError({ statusCode: 503, statusMessage: 'Payments are unavailable in this mode' })
  return createStripeClient(keys.secretKey, 'payments', env.DB)
}

function platformOriginUrl(platformOrigin: string, allowLocalHttp = false): URL {
  let origin: URL
  try {
    origin = new URL(platformOrigin)
  } catch {
    throw new Error('Stripe Connect platform origin is invalid')
  }
  const localHttp = allowLocalHttp && origin.protocol === 'http:' && origin.hostname === 'localhost'
  if (origin.protocol !== 'https:' && !localHttp) throw new Error('Stripe Connect platform origin must use HTTPS')
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('Stripe Connect platform origin must be an origin without credentials, path, query, or fragment')
  }
  return origin
}

/** Where Stripe-hosted onboarding started in the iPhone app returns: a platform page that hands back to the app. */
export function buildAppPayoutsOnboardingUrls(platformOrigin: string): { returnUrl: string; refreshUrl: string } {
  const origin = platformOriginUrl(platformOrigin)
  const url = (outcome: 'done' | 'refresh') => {
    const target = new URL('/app/return/payouts', origin)
    target.searchParams.set('outcome', outcome)
    return target.toString()
  }
  return { returnUrl: url('done'), refreshUrl: url('refresh') }
}

export function buildStripeConnectOnboardingUrls(
  platformOrigin: string,
  organizationSlug: string,
  livemode: boolean,
  /** The screen payout setup was opened from, which its return keeps. */
  from?: string,
): { returnUrl: string; refreshUrl: string } {
  // Stripe accepts localhost return and refresh URLs in test mode.
  const origin = platformOriginUrl(platformOrigin, !livemode)
  if (!organizationSlug.trim() || /[\/\\]/u.test(organizationSlug) || Array.from(organizationSlug).some(character => character.codePointAt(0)! < 32)) {
    throw new Error('Stripe Connect organization slug is invalid')
  }
  const returnUrl = new URL(`/dashboard/${encodeURIComponent(organizationSlug)}/payments`, origin)
  returnUrl.searchParams.set('tab', 'payouts')
  returnUrl.searchParams.set('stripe_connect', 'returned')
  const refreshUrl = new URL('/api/dashboard/connect/refresh', origin)
  refreshUrl.searchParams.set('org', organizationSlug)
  if (from) for (const url of [returnUrl, refreshUrl]) url.searchParams.set('from', from)
  return { returnUrl: returnUrl.toString(), refreshUrl: refreshUrl.toString() }
}

/**
 * The account's state from Stripe's own reasons. A restricted capability whose
 * every reason Stripe resolves itself (`no_resolution`: verification pending,
 * status being determined) is under review, not waiting on the business; only
 * `provide_info` asks the business to act, and `contact_stripe` restricts it.
 */
export function deriveStripeConnectStatus(input: {
  cardPaymentsStatus: StripeCapabilityStatus | null
  cardPaymentsResolutions: StripeCapabilityResolution[]
  requirements: StripeConnectRequirement[]
}): Exclude<StripeConnectStatus, 'creating' | 'creation_failed'> {
  const userActionDue = input.requirements.some(requirement =>
    requirement.awaiting_action_from === 'user'
    && (requirement.deadline_status === 'currently_due' || requirement.deadline_status === 'past_due'))
  if (userActionDue || input.cardPaymentsResolutions.includes('provide_info')) return 'action_required'
  if (input.cardPaymentsStatus === 'active') return 'ready'
  if (input.cardPaymentsStatus === 'unsupported' || input.cardPaymentsResolutions.includes('contact_stripe')) return 'restricted'
  if (input.cardPaymentsStatus === 'restricted' && input.cardPaymentsResolutions.length === 0) return 'restricted'
  return 'pending_review'
}

const CONNECTED_ACCOUNT_COLUMNS = `id, organization_id, stripe_account_id, country, livemode, fee_mode, fee_terms_version, status,
  card_payments_status, surcharge_basis_points, requirements_json, stripe_refreshed_at,
  last_error, created_at, updated_at`

export function stripeConnectedAccountQuery(organizationId: string | { sql: string }) {
  const bound = typeof organizationId === 'string'
  return { query: `SELECT ${CONNECTED_ACCOUNT_COLUMNS} FROM stripe_connected_accounts
    WHERE organization_id = ${bound ? '?' : organizationId.sql} LIMIT 1`, params: bound ? [organizationId] : [] }
}

export function stripeConnectedAccountFromRow(row: unknown): StripeConnectedAccount | null {
  return row ? mapConnectedAccount(row as StripeConnectedAccountRow) : null
}

export async function getStripeConnectedAccount(
  db: DbClient,
  organizationId: string,
): Promise<StripeConnectedAccount | null> {
  const { query, params } = stripeConnectedAccountQuery(organizationId)
  return stripeConnectedAccountFromRow(await queryFirst(db, query, params))
}

/**
 * What setup shows for a stored account. Stripe is reviewing it only once Stripe has answered about its card payments and asks the business for
 * nothing; before that setup is still the business's to finish.
 */
export function connectStatus(account: Pick<StripeConnectedAccount, 'status' | 'card_payments_status' | 'requirements' | 'stripe_refreshed_at'> | null | undefined): StripeConnectStatus | undefined {
  if (account?.status !== 'pending_review') return account?.status
  if (!account.stripe_refreshed_at || !account.card_payments_status) return 'creating'
  return account.requirements.some(requirement => requirement.awaiting_action_from === 'user') ? 'action_required' : 'pending_review'
}

/** The same account projection for the catalogue and checkout, maintained by Stripe Connect events. */
export async function readStripeCheckoutSetup(db: DbClient, organizationId: string, env: CloudflareEnv, prepared?: Awaited<ReturnType<typeof readCheckoutSeller>>) {
  const seller = prepared === undefined ? await readCheckoutSeller(db, organizationId) : prepared
  if (!seller) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
  if (seller.organizationId !== organizationId) throw new Error('Checkout seller belongs to another organization')
  const { slug, subdomain, servicing, stripeCustomerId, account, plan, subscription } = seller
  const connected = account ? mapConnectedAccount(account as StripeConnectedAccountRow) : null
  const missing: string[] = []
  if (getPlanEntitlements(plan).payments !== true) missing.push('payments.entitlement')
  const livemode = env.STRIPE_SECRET_KEY ? organizationPaymentsLivemode(env, { subdomain }) : null
  const keys = livemode === null ? null : paymentsStripeKeys(env, livemode)
  if (!keys?.publishableKey || (connected?.fee_mode !== 'standard' && !keys.methodConfiguration) || !env.NUXT_PUBLIC_PLATFORM_DOMAIN) missing.push('payments.configuration')
  if (servicing) missing.push('payments.servicing')
  if (!connected?.stripe_account_id) missing.push('payments.account')
  else if (connected.status !== 'ready' || connected.card_payments_status !== 'active' || !connected.stripe_refreshed_at) missing.push('payments.account_ready')
  if (connected && livemode !== null && connected.livemode !== livemode) missing.push('payments.account_mode')
  return { connected, slug, missing, livemode, subscription, plan, stripeCustomerId }
}

/** The next step a booking that waits on payments names: a plan that has them first, then where Stripe's setup stands. */
export function paymentsNextStep(setup: Pick<Awaited<ReturnType<typeof readStripeCheckoutSetup>>, 'connected' | 'missing'> | null, locale: string, slug: string, from: string) {
  const status = setup?.missing.includes('payments.entitlement') ? undefined : connectStatus(setup?.connected)
  const words = connectStatusPresentation(status, locale)
  const reviewing = status === 'pending_review'
  const path = reviewing ? 'payments/payout-method' : 'billing/payments'
  return { label: reviewing ? words.label : words.action,
    to: `/dashboard/${encodeURIComponent(slug)}/${path}?${new URLSearchParams({ from })}` }
}

/** Why a business cannot set up payments on Stripe now, or null when it can: its kind is not offered them, or its plan has none and `upgrade` leads there. */
export function connectSetupRefusal(organization: { slug: string; vertical: string | null }, setup: Pick<Awaited<ReturnType<typeof readStripeCheckoutSetup>>, 'connected' | 'missing'>, locale: string) {
  const state = paymentsSetup({ vertical: normalizeVertical(organization.vertical) as OrganizationVertical, connected: Boolean(setup.connected), entitled: !setup.missing.includes('payments.entitlement') })
  if (state === 'open') return null
  if (state === 'none') return { upgrade: null, error: new HTTPError({ statusCode: 403, message: platformText(locale, 'cms.payments_not_offered'), data: { code: 'PAYMENTS_NOT_OFFERED' } }) }
  const upgrade = `/dashboard/${encodeURIComponent(organization.slug)}/billing/payments`
  return { upgrade, error: new HTTPError({ statusCode: 403, message: platformText(locale, 'cms.upgrade_to_business'), data: { code: 'financial_action_required', dashboard_url: upgrade, missing: setup.missing } }) }
}

export async function getStripeConnectedAccountByStripeId(
  db: DbClient,
  stripeAccountId: string,
): Promise<StripeConnectedAccount | null> {
  const row = await queryFirst<StripeConnectedAccountRow>(db, `
    SELECT id, organization_id, stripe_account_id, country, livemode, fee_mode, fee_terms_version, status,
           card_payments_status, surcharge_basis_points, requirements_json, stripe_refreshed_at,
           last_error, created_at, updated_at
    FROM stripe_connected_accounts
    WHERE stripe_account_id = ?
    LIMIT 1
  `, [stripeAccountId])
  return row ? mapConnectedAccount(row) : null
}

/** How long one start holds the account creation before another may take it over. */
const CONNECT_CREATION_CLAIM_MS = 60_000

/**
 * The business's one connected account, claimed for creation until Stripe has
 * made it. Stripe creates it once, under one idempotency key, so a second
 * start while the first is still creating it is refused rather than sent to
 * Stripe. A failed creation, or one unfinished after a minute, is claimed again.
 */
export async function reserveStripeConnectedAccount(
  db: DbClient,
  input: { organizationId: string; livemode: boolean; feeMode?: PaymentsFeeMode; acceptedBy?: string; country?: string | null },
): Promise<StripeConnectedAccount> {
  const now = new Date()
  const claim = await execute(db, `
    INSERT INTO stripe_connected_accounts
      (id, organization_id, livemode, country, fee_mode, fee_terms_version, fee_terms_accepted_by, fee_terms_accepted_at, status, requirements_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'creating', '[]', ?, ?)
    ON CONFLICT(organization_id) DO UPDATE SET status = 'creating', last_error = NULL, updated_at = excluded.updated_at
    WHERE stripe_account_id IS NULL AND livemode = excluded.livemode AND (fee_mode = excluded.fee_mode OR ? IS NULL) AND (status = 'creation_failed' OR updated_at < ?)
  `, [crypto.randomUUID(), input.organizationId, input.livemode ? 1 : 0, input.country ?? null, input.feeMode ?? 'standard', input.acceptedBy ? PAYMENTS_FEE_TERMS_VERSION : null, input.acceptedBy ?? null, input.acceptedBy ? now.toISOString() : null, now.toISOString(), now.toISOString(), input.feeMode ?? null, new Date(now.getTime() - CONNECT_CREATION_CLAIM_MS).toISOString()])
  const row = await getStripeConnectedAccount(db, input.organizationId)
  if (!row) throw new Error('Stripe Connect account reservation was not persisted')
  if (row.livemode !== input.livemode) {
    throw new HTTPError({ statusCode: 409, statusMessage: 'Your payments account can’t be used in this mode' })
  }
  if (input.feeMode !== undefined && row.fee_mode !== input.feeMode) {
    throw new HTTPError({ statusCode: 409, statusMessage: 'Contact Blawby to change your payment fee method.' })
  }
  if (!row.stripe_account_id && Number(claim.meta.changes) !== 1) {
    throw new HTTPError({ statusCode: 409, statusMessage: 'Payout setup is already starting for this business. Finish it in the window where it opened, or try again in a minute.', data: { code: 'CONNECT_SETUP_IN_PROGRESS' } })
  }
  return row
}

export async function markStripeConnectedAccountCreationFailed(
  db: DbClient,
  reservationId: string,
  message: string,
): Promise<void> {
  await execute(db, `
    UPDATE stripe_connected_accounts
    SET status = 'creation_failed', last_error = ?, updated_at = ?
    WHERE id = ? AND stripe_account_id IS NULL
  `, [message.slice(0, 1000), new Date().toISOString(), reservationId])
}

async function recordStripeConnectedAccountId(
  db: DbClient,
  reservation: StripeConnectedAccount,
  stripeAccountId: string,
): Promise<StripeConnectedAccount> {
  const updated = await execute(db, `
    UPDATE stripe_connected_accounts
    SET stripe_account_id = ?, status = 'pending_review', last_error = NULL, updated_at = ?
    WHERE id = ? AND organization_id = ?
      AND (stripe_account_id IS NULL OR stripe_account_id = ?)
  `, [stripeAccountId, new Date().toISOString(), reservation.id, reservation.organization_id, stripeAccountId])
  if (Number(updated.meta.changes) !== 1) throw new Error('Stripe Connect account ID did not match its reservation')
  const connected = await getStripeConnectedAccount(db, reservation.organization_id)
  if (!connected || connected.stripe_account_id !== stripeAccountId) {
    throw new Error('Stripe Connect account ID was not persisted')
  }
  return connected
}

export async function projectStripeConnectedAccount(
  db: DbClient,
  input: StripeConnectProjection,
): Promise<StripeConnectedAccount> {
  const status = input.financialContractSupported === false ? 'restricted' : deriveStripeConnectStatus(input)
  // Whether a paid offering can be bought is on the site's pages.
  const [written] = await executeBatch(db, [{ query: `
    UPDATE stripe_connected_accounts
    SET stripe_account_id = ?, country = ?, status = ?, card_payments_status = ?,
        requirements_json = ?, stripe_refreshed_at = ?, last_error = NULL,
        updated_at = ?
    WHERE id = ? AND organization_id = ? AND livemode = ?
      AND (stripe_account_id IS NULL OR stripe_account_id = ?)
    RETURNING ${CONNECTED_ACCOUNT_COLUMNS}
  `, params: [
    input.stripeAccountId,
    input.country,
    status,
    input.cardPaymentsStatus,
    JSON.stringify(input.requirements),
    input.stripeRefreshedAt,
    new Date().toISOString(),
    input.reservationId,
    input.organizationId,
    input.livemode ? 1 : 0,
    input.stripeAccountId,
  ] }, publicResourceCacheInvalidationQuery(input.organizationId, 'payments-account', { query: 'changes() = 1', params: [] })], { operation: 'Save the connected Stripe account' })
  const updated = written!.results[0] as StripeConnectedAccountRow | undefined
  if (!updated) throw new Error('Stripe Connect account projection did not match its reservation')
  return mapConnectedAccount(updated)
}

function normalizeAccountRequirements(account: Stripe.V2.Core.Account): StripeConnectRequirement[] {
  const entries = account.requirements?.entries
  if (!entries) return []
  return entries.map(requirement => ({
    awaiting_action_from: requirement.awaiting_action_from,
    deadline_status: requirement.minimum_deadline.status,
    description: requirement.description,
    errors: requirement.errors.map(error => error.description),
  }))
}

export const CONNECT_ORGANIZATION_KEY = 'blawby_organization_id'

const CONNECT_ACCOUNT_CONTRACT = {
  standard: { dashboard: 'full', feesCollector: 'stripe' },
  separate: { dashboard: 'express', feesCollector: 'application' },
} as const

export function accountProjection(
  reservation: StripeConnectedAccount,
  account: Stripe.V2.Core.Account,
  refreshedAt = new Date().toISOString(),
): StripeConnectProjection {
  const contract = CONNECT_ACCOUNT_CONTRACT[reservation.fee_mode]
  const country = account.identity?.country?.toUpperCase()
  const cardPayments = account.configuration?.merchant?.capabilities?.card_payments
  const cardPaymentsStatus = cardPayments?.status
  return {
    reservationId: reservation.id,
    organizationId: reservation.organization_id,
    stripeAccountId: account.id,
    // Persist only the country Stripe reports for the created account.
    country: country ?? null,
    livemode: account.livemode,
    cardPaymentsStatus: cardPaymentsStatus === undefined ? null : cardPaymentsStatus,
    cardPaymentsResolutions: (cardPayments?.status_details ?? []).map(detail => detail.resolution),
    financialContractSupported: !account.closed && Boolean(country) && (reservation.country === null || country === reservation.country) && account.dashboard === contract.dashboard
      && account.defaults?.responsibilities?.fees_collector === contract.feesCollector && account.defaults.responsibilities.losses_collector === 'stripe',
    requirements: normalizeAccountRequirements(account),
    stripeRefreshedAt: refreshedAt,
  }
}

export const STRIPE_CONNECT_ACCOUNT_INCLUDE: Stripe.V2.Core.AccountRetrieveParams.Include[] = [
  'configuration.merchant',
  'defaults',
  'identity',
  'requirements',
]

// "Your business location: Supported" in https://docs.stripe.com/tax/supported-countries
const STRIPE_TAX_BUSINESS_COUNTRIES: ReadonlySet<string> = new Set([
  'AE', 'AT', 'AU', 'BE', 'BG', 'CA', 'CH', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GR', 'HK', 'HR', 'HU', 'IE',
  'IT', 'JP', 'LI', 'LT', 'LU', 'LV', 'MT', 'MX', 'NL', 'NO', 'NZ', 'PL', 'PR', 'PT', 'RO', 'SE', 'SG', 'SI', 'SK', 'US',
])

/** The business's one active Stripe payment method configuration, inheriting the platform's Payments parent. */
// Stripe's own failures propagate; only a configuration the business must fix is returned as a problem.
async function connectedMethodConfiguration(stripe: Stripe, stripeAccountId: string, parent: string | undefined): Promise<{ configuration: Stripe.PaymentMethodConfiguration } | { problem: string }> {
  const configurations = await stripe.paymentMethodConfigurations.list({ limit: 100 }, { stripeAccount: stripeAccountId })
  if (configurations.has_more) return { problem: 'Connected checkout configuration needs bounded operator review' }
  const matching = configurations.data.filter(configuration => parent ? configuration.parent === parent || configuration.id === parent : configuration.is_default && !configuration.parent)
  if (matching.length !== 1 || !matching[0]!.active) return { problem: 'One active connected payment configuration inheriting the Payments parent is required' }
  return { configuration: matching[0]! }
}

/**
 * Whether a business takes payment online now, and if not, why, for whoever
 * asks: checkout refuses with the reason, the footer shows no methods.
 */
async function checkoutReadiness(db: DbClient, env: CloudflareEnv, organizationId: string, seller?: Awaited<ReturnType<typeof readCheckoutSeller>>) {
  const setup = await readStripeCheckoutSetup(db, organizationId, env, seller)
  const handoff = { code: 'financial_action_required', dashboard_url: `/dashboard/${encodeURIComponent(setup.slug)}/payments`, missing: setup.missing }
  if (setup.missing.length) {
    return { ready: false as const, statusCode: setup.missing.includes('payments.configuration') ? 503 : setup.missing.includes('payments.entitlement') ? 403 : 409, statusMessage: 'Complete the business’s Payments setup before accepting online payments', handoff }
  }
  // Payments fees are billed only in the platform's mode, on the business's
  // subscription; a demo's test-mode payments carry none.
  if (env.STRIPE_SECRET_KEY && setup.connected?.fee_mode === 'separate' && setup.livemode === platformLivemode(env)) {
    const { subscription, stripeCustomerId } = setup
    if (subscription?.stripeCustomerId && subscription.stripeCustomerId !== stripeCustomerId) throw new Error('Subscription customer does not match its organization')
    const meters = planMeters(setup.plan)
    if (!subscription?.stripeSubscriptionId || !meters.includes('captured_volume') || !meters.includes('stripe_cost')) {
      return { ready: false as const, statusCode: 409, statusMessage: 'Your plan subscription does not bill Payments fees yet.', handoff: { ...handoff, missing: [...handoff.missing, 'payments.billing'] } }
    }
    if (setup.connected.fee_terms_version) {
      const billingStripe = createStripeClient(env.STRIPE_SECRET_KEY)
      const contract = await billingStripe.subscriptions.retrieve(subscription.stripeSubscriptionId, { expand: ['items.data.price.product'] })
      if (contract.customer !== stripeCustomerId || contract.livemode !== setup.livemode || !['active', 'trialing'].includes(contract.status)) {
        throw new Error('Stripe subscription does not match the business payment contract')
      }
      paymentUsagePricing(contract)
    }
  }
  const { connected, livemode } = setup
  const keys = livemode === null ? null : paymentsStripeKeys(env, livemode)
  if (!connected?.stripe_account_id || !keys) throw new Error('Ready checkout is missing its Stripe account or payment method configuration')
  return { ready: true as const, stripe: createStripeClient(keys.secretKey, 'payments', env.DB), connected: { ...connected, stripe_account_id: connected.stripe_account_id }, parent: connected.fee_mode === 'standard' ? undefined : keys.methodConfiguration, handoff }
}

/** Stripe Tax rejects sellers outside its business locations. For supported sellers, only an active registration enables it. */
export async function stripeTaxActive(stripe: Stripe, connected: { country: string | null; stripe_account_id: string }): Promise<boolean> {
  if (!connected.country || !STRIPE_TAX_BUSINESS_COUNTRIES.has(connected.country)) return false
  const stripeAccount = connected.stripe_account_id
  const [settings, registrations] = await Promise.all([
    stripe.tax.settings.retrieve({}, { stripeAccount }),
    stripe.tax.registrations.list({ status: 'active', limit: 1 }, { stripeAccount }),
  ])
  return settings.status === 'active' && registrations.data.length > 0
}

/** The configured native Stripe account and methods must accept a paid booking before it is offered. */
export async function requireStripeCheckoutAcceptance(db: DbClient, env: CloudflareEnv, organizationId: string, seller?: Awaited<ReturnType<typeof readCheckoutSeller>>, buyer?: ConnectedBuyer | string | null) {
  const readiness = await checkoutReadiness(db, env, organizationId, seller)
  if (!readiness.ready) throw new HTTPError({ statusCode: readiness.statusCode, statusMessage: readiness.statusMessage, data: readiness.handoff })
  const { stripe, connected, handoff } = readiness
  const stripeAccount = connected.stripe_account_id
  const [methods, tax, customer] = await Promise.allSettled([
    connectedMethodConfiguration(stripe, stripeAccount, readiness.parent),
    stripeTaxActive(stripe, connected),
    buyer ? connectedBuyerCustomer(db, stripe, buyer, stripeAccount, connected.livemode) : null,
  ])
  // A seller with an inactive payment configuration needs the setup action even if Stripe Tax also fails.
  if (methods.status === 'rejected') throw methods.reason
  if ('problem' in methods.value) throw new HTTPError({ statusCode: 409, statusMessage: methods.value.problem, data: handoff })
  if (tax.status === 'rejected') throw tax.reason
  if (customer.status === 'rejected') throw customer.reason
  return { connected, stripe, methodConfigurationId: methods.value.configuration.id, automaticTax: tax.value, surchargeBasisPoints: validatedSurchargeBasisPoints(connected.surcharge_basis_points), customer: customer.value }
}

export async function refreshStripeConnectedAccount(
  db: DbClient,
  stripe: Stripe,
  connected: StripeConnectedAccount,
  stripeContext?: Stripe.V2.Core.EventNotification['context'],
): Promise<StripeConnectedAccount> {
  if (!connected.stripe_account_id) throw new Error('Stripe Connect account has not been created')
  const account = await stripe.v2.core.accounts.retrieve(connected.stripe_account_id, {
    include: STRIPE_CONNECT_ACCOUNT_INCLUDE,
  }, stripeContext === undefined ? {} : { stripeContext })
  return await projectStripeConnectedAccount(db, accountProjection(connected, account))
}

/** A business's Stripe account under one fee method. Stripe fixes who collects fees when the account is configured. */
export function connectedAccountParams(input: { organizationId: string; organizationName: string; contactEmail: string; country: string | null; feeMode: PaymentsFeeMode }): Stripe.V2.Core.AccountCreateParams {
  const contract = CONNECT_ACCOUNT_CONTRACT[input.feeMode]
  return {
    contact_email: input.contactEmail,
    display_name: input.organizationName,
    dashboard: contract.dashboard,
    // Stripe requires the country for a merchant account and says so when it is missing or unsupported.
    ...(input.country ? { identity: { country: input.country } } : {}),
    configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
    defaults: {
      responsibilities: { fees_collector: contract.feesCollector, losses_collector: 'stripe' },
    },
    metadata: { [CONNECT_ORGANIZATION_KEY]: input.organizationId },
    include: STRIPE_CONNECT_ACCOUNT_INCLUDE,
  }
}

export async function ensureStripeConnectedAccount(
  db: DbClient,
  stripe: Stripe,
  input: {
    organizationId: string
    organizationName: string
    contactEmail: string
    livemode: boolean
    country: string | null
    feeMode?: PaymentsFeeMode
    acceptedBy?: string
  },
): Promise<StripeConnectedAccount> {
  if (input.country !== null && !STRIPE_CONNECT_ONBOARDING_COUNTRIES.includes(input.country)) {
    throw new HTTPError({ statusCode: 422, statusMessage: 'Online payment setup is not available in this business country.', data: { code: 'STRIPE_COUNTRY_UNSUPPORTED', field: 'country' } })
  }
  const reservation = await reserveStripeConnectedAccount(db, input)
  if (reservation.stripe_account_id) return await refreshStripeConnectedAccount(db, stripe, reservation)

  const country = reservation.country ?? input.country
  let account: Stripe.V2.Core.Account
  try {
    account = await stripe.v2.core.accounts.create(connectedAccountParams({ ...input, country, feeMode: reservation.fee_mode }), { idempotencyKey: `krabiclaw-connect-account:${reservation.fee_mode === 'separate' ? 'express-managed-risk' : 'standard'}:${input.organizationId}` })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Stripe account creation failed'
    await markStripeConnectedAccountCreationFailed(db, reservation.id, message)
    throw error
  }
  const connected = await recordStripeConnectedAccountId(db, reservation, account.id)
  return await projectStripeConnectedAccount(db, accountProjection(connected, account))
}

/** Separate fee billing's two usage prices on the business's one subscription, checked before its account takes payments. */
export async function enrollSeparateBilling(db: DbClient, env: CloudflareEnv, account: Pick<StripeConnectedAccount, 'organization_id' | 'livemode' | 'fee_terms_version'>): Promise<void> {
  if (!env.STRIPE_SECRET_KEY || account.livemode !== platformLivemode(env)) return
  const seller = await readCheckoutSeller(db, account.organization_id)
  const id = seller?.subscription?.stripeSubscriptionId
  if (!id || !getPlanEntitlements(seller.plan).payments) return
  const billingStripe = createStripeClient(env.STRIPE_SECRET_KEY)
  const subscription = await billingStripe.subscriptions.retrieve(id, { expand: ['items.data.price.product'] })
  if (subscription.customer !== seller.stripeCustomerId || subscription.livemode !== account.livemode || !['active', 'trialing'].includes(subscription.status)) {
    throw new Error('Stripe subscription does not match the business payment contract')
  }
  paymentUsagePricing(account.fee_terms_version ? await attachPaymentMeterPrices(billingStripe, env, subscription) : subscription)
}

export type ServicedStripeAccount = Pick<StripeConnectedAccountRow, 'fee_mode' | 'fee_terms_version' | 'livemode'> & { stripe_account_id: string; retained_at: string | null }

/** The Stripe accounts a business has payments on: the one taking new payments, then those kept for what they already took, latest first. `organization` is its ID, or SQL naming it for a caller's batch. */
export function servicedStripeAccountsQuery(organization: string | { sql: string }): BatchQuery {
  const [org, params] = typeof organization === 'string' ? ['?', [organization, organization]] : [organization.sql, []]
  return { query: `SELECT stripe_account_id, fee_mode, fee_terms_version, livemode, NULL AS retained_at FROM stripe_connected_accounts
      WHERE organization_id = ${org} AND stripe_account_id IS NOT NULL
    UNION ALL SELECT stripe_account_id, fee_mode, fee_terms_version, livemode, retained_at FROM payment_servicing_tenants WHERE organization_id = ${org}
    ORDER BY retained_at DESC NULLS FIRST`, params }
}

/** One of those accounts, with the agreement its payments are taken under. */
export async function servicedStripeAccount(db: DbClient, organizationId: string, stripeAccountId: string) {
  const accounts = servicedStripeAccountsQuery(organizationId)
  const row = await queryFirst<ServicedStripeAccount>(db, `SELECT * FROM (${accounts.query}) WHERE stripe_account_id = ?`, [...accounts.params!, stripeAccountId])
  if (!row) throw new HTTPError({ statusCode: 404, message: 'That payments account was not found for this business.', data: { code: 'CONNECT_ACCOUNT_NOT_FOUND', field: 'stripe_account_id' } })
  return row
}

/** An object Stripe holds on one of those accounts, with the client and account that found it. Its ID does not say which, so each is asked in turn; null when none has it. */
export async function findOnStripeAccounts<T>(env: CloudflareEnv, accounts: ServicedStripeAccount[], read: (stripe: Stripe, options: { stripeAccount: string }) => Promise<T>) {
  for (const account of accounts) {
    const stripe = paymentsStripe(env, Boolean(account.livemode)), options = { stripeAccount: account.stripe_account_id }
    const found = await read(stripe, options).catch((error: unknown) => {
      if (error instanceof stripe.errors.StripeInvalidRequestError && error.code === 'resource_missing') return null
      throw error
    })
    if (found) return { found, stripe, options }
  }
  return null
}

/**
 * Stripe-hosted onboarding for the organization's connected account: the
 * account is created on first use, and the link returns to `urls`. Stripe's own
 * refusal is what the owner sees.
 */
export async function startStripeConnectOnboarding(
  db: DbClient,
  env: CloudflareEnv,
  input: { organization: { id: string; name: string; subdomain?: string | null }; contactEmail: string; country: string | null; feeMode?: PaymentsFeeMode; acceptedBy?: string; urls: { returnUrl: string; refreshUrl: string } },
): Promise<{ account: StripeConnectedAccount; url: string }> {
  const livemode = organizationPaymentsLivemode(env, input.organization)
  const stripe = paymentsStripe(env, livemode)
  try {
    const account = await ensureStripeConnectedAccount(db, stripe, {
      organizationId: input.organization.id,
      organizationName: input.organization.name,
      contactEmail: input.contactEmail,
      livemode,
      country: input.country,
      feeMode: input.feeMode,
      acceptedBy: input.acceptedBy,
    })
    if (!account.stripe_account_id) throw new Error('Stripe connected account ID is missing after creation')
    if (account.fee_mode === 'separate') await enrollSeparateBilling(db, env, account)
    const url = await createStripeConnectOnboardingLink(stripe, { stripeAccountId: account.stripe_account_id, ...input.urls })
    return { account, url }
  } catch (error) {
    if (error instanceof HTTPError) throw error
    if (error instanceof stripe.errors.StripeError) throw new HTTPError({ statusCode: 502, statusMessage: 'We couldn’t open Stripe setup. Try again.', data: { code: 'STRIPE_ONBOARDING_FAILED' }, cause: error })
    throw error
  }
}

export async function createStripeConnectOnboardingLink(
  stripe: Stripe,
  input: { stripeAccountId: string; returnUrl: string; refreshUrl: string },
): Promise<string> {
  const link = await stripe.v2.core.accountLinks.create({
    account: input.stripeAccountId,
    use_case: {
      type: 'account_onboarding',
      account_onboarding: {
        collection_options: { fields: 'eventually_due', future_requirements: 'include' },
        return_url: input.returnUrl,
        refresh_url: input.refreshUrl,
      },
    },
  } as Stripe.V2.Core.AccountLinkCreateParams)
  // The pinned preview removes the stable SDK's configurations input; the
  // account's enabled configuration determines the hosted collection flow.
  const parsed = new URL(link.url)
  if (parsed.protocol !== 'https:' || !['https://connect.stripe.com', 'https://accounts.stripe.com'].includes(parsed.origin)) {
    throw new Error('Stripe returned an untrusted onboarding URL')
  }
  return parsed.toString()
}

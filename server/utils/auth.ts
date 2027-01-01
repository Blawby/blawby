import type { ChannexEnv } from '~/server/integrations/channex/client'
import { ACCOUNT_PHONE_OTP_LENGTH } from '~/shared/account-screen'
import { platformText } from '~/shared/platform-locales'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Account, BetterAuthPlugin } from 'better-auth'
// The adapter owns the database, so Better Auth's Kysely connection and migrations stay out of the Worker.
import { betterAuth } from 'better-auth/minimal'
import { APIError, createAuthMiddleware, getOAuthState, isAPIError } from 'better-auth/api'
import { drizzle } from 'drizzle-orm/d1'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { generateRandomString } from 'better-auth/crypto'
import { DISCORD_BOT_PERMISSIONS } from '~/server/utils/discord-bot'
import { loginMethodForPath } from '~/shared/auth/login-method'
import { admin, anonymous, bearer, emailOTP, genericOAuth, getOrgAdapter, hasPermission, jwt, lastLoginMethod, oneTimeToken, organization, phoneNumber, type UserWithAnonymous } from 'better-auth/plugins'
import { teamNotificationRecipient } from '~/server/utils/team-notification-link'
import { invitationSender, pendingInvitationRecipient } from '~/server/utils/invitation-recipient'
import { stripe as betterAuthStripe, type Subscription } from '@better-auth/stripe'
import { oauthProvider } from '@better-auth/oauth-provider'
import { cimd } from '@better-auth/cimd'
import { expo } from '@better-auth/expo'
import { fetchCimdMetadataResource } from '~/server/utils/cimd-metadata-fetch'
import type { GenericEndpointContext } from '@better-auth/core'
import { defineRequestState, getCurrentAuthEndpointContext, hasRequestState, queueAfterTransactionHook } from '@better-auth/core/context'
import { setCookieCache } from 'better-auth/cookies'
import { HTTPError, type H3Event } from 'nitro';
import { MAX_D1_BATCH_STATEMENTS, createDb, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import * as schema from '~/server/db/schema'
import { publicResourceCacheInvalidationQuery, purgePublicResourceCacheNow } from '~/server/utils/public-resource-cache'
import { parsePhoneOrThrow } from '~/utils/phone'
import { isCurrencyCode } from '~/shared/currencies'
import { formatTimestamp, isValidTimezone } from '~/utils/timezone'
import { getPlatformOrganization } from '~/server/utils/platform-organization'
import { validatePassword } from '~/utils/password-validation'
import { applicationLocale } from '~/server/utils/localization'
import { organizationEventQuery } from '~/server/utils/organization-events'
import { assertStaffRoles, staffAccessWritesEnabled, validateInvitationGrants } from '~/server/domain/listing-access'
import { organizationAccessControl, organizationRoleDefinitions, organizationRoles } from '~/utils/organization-access'
import { platformAdminAccessControl, platformAdminRoles } from '~/server/utils/platform-admin-access'
import { createStripePlanLoader } from '~/server/utils/better-auth-stripe'
import { createStripeClient } from '~/server/utils/stripe-client'
import { isTracingTranscript, recordRequestExternalCall, timeTranscriptPhase, unwrapInstrumentedD1 } from '~/server/utils/request-metrics'
import { timingSafeEqualText } from '~/server/utils/dev-route-auth'
import { PRODUCT_NEWS_ELIGIBILITY_FIELDS } from '~/server/domain/product-news-contacts'
import { APPLE_AUTHORIZATION_CODE_HEADER, APPLE_CLIENT_SECRET_MAX_LIFETIME_SECONDS, appleClientSecret, appleDeletionClientSecret, exchangeAppleAuthorizationCode, revokeAppleGrant } from '~/server/utils/apple-revocation'
import { isNewSalePlan, normalizeBillingPlanId } from '~/shared/billing-model'
import { integrationsThroughAccount } from '~/server/utils/organization-integrations'
import { publishAccessInvalidation } from '~/server/cloudflare/guest-inbox-events'
import { bookingHandoversSql, bookingPersonCanTakeSql, canHandOverBookingsSql, departedResponsibilityQueries, handedBookings, offeringHandoversSql, offeringPersonEligibleSql, publishBookingHandovers, reconcileResponsibilities } from '~/server/utils/member-access'
import { MEMBER_NAME_SQL } from '~/shared/member-scheduling'
import { changedTaskIds, publishChangedJobs, publishEvent } from '~/server/events'
import { isRecord } from '~/server/utils/type-guards'

// Modules only some paths use, loaded by the path that needs one.
const loadTenantDeletion = () => import('~/server/utils/tenant-deletion')
const loadZarazAnalytics = () => import('~/server/utils/zaraz-analytics')
const loadConversations = () => import('~/server/domain/conversations')
const loadMemberScheduling = () => import('~/server/domain/member-scheduling')
const loadAvailability = () => import('~/server/utils/availability')
const loadConversationParticipants = () => import('~/server/domain/conversation-participants')
const loadNotifications = () => import('~/server/utils/notifications')
const loadGuestAccounts = () => import('~/server/utils/guest-accounts')
const loadProductNewsContacts = () => import('~/server/domain/product-news-contacts')
const loadBillingCustomer = () => import('~/server/utils/billing-customer')
const loadOrganizationConversions = () => import('~/server/utils/organization-conversions')
const loadAuthEmail = () => import('~/server/utils/auth-email')
const loadStripeGa4 = () => import('~/server/utils/stripe-ga4')
const loadStripeMeterUsage = () => import('~/server/utils/stripe-meter-usage')
const loadBilling = () => import('~/server/utils/billing')
const loadBillingPlanEnd = () => import('~/server/utils/billing-plan-end')
const loadPaymentCosts = () => import('~/server/domain/payments/costs')
const loadPaymentNotifications = () => import('~/server/domain/payments/notifications')
const loadWhatsapp = () => import('~/server/utils/whatsapp')

type IntegrationCallbackContext = GenericEndpointContext['context'] & { integrationAccountId?: string }

/** The account Better Auth just linked, carried only in this callback's hook context. */
async function integrationAccountLinked(account: { id: string; userId: string }, ctx: GenericEndpointContext | null) {
  if (ctx?.path !== '/callback/:id') return
  const state = await getOAuthState()
  if (state?.link?.userId !== account.userId) return
  const context = ctx.context as IntegrationCallbackContext
  context.integrationAccountId = account.id
}

export const OAUTH_SIGNING_POLICY = {
  algorithm: 'RS256',
  resourceSeedMode: 'merge',
} as const

export function oauthSigningConfig(authBaseUrl: string) {
  return {
    resourceSeedMode: OAUTH_SIGNING_POLICY.resourceSeedMode,
    resources: [
      {
        identifier: `${authBaseUrl}/api/mcp`,
        name: 'Blawby',
        allowedScopes: ['openid', 'email', 'offline_access', 'tenant'],
        signingAlgorithm: OAUTH_SIGNING_POLICY.algorithm,
      },
    ],
  }
}

export const organizationOptions = {
  creatorRole: 'owner',
  requireEmailVerificationOnInvitation: true,
  ac: organizationAccessControl,
  roles: organizationRoles,
  // A business cannot exist without the currency it sells in and the clock it
  // reports in, so Better Auth requires both when the organization is created.
  schema: {
    invitation: { additionalFields: { listing_access: { type: 'string', required: false, input: true } } },
    organization: {
      additionalFields: {
        default_currency: { type: 'string', required: true, input: true },
        timezone: { type: 'string', required: true, input: true },
        // Onboarding provisioning sets the vertical; Better Auth only returns it.
        vertical: { type: 'string', required: true, input: false },
      },
    },
  },
} as const

function assertOrganizationFacts(data: { default_currency?: unknown; timezone?: unknown }) {
  if (data.default_currency !== undefined && !isCurrencyCode(data.default_currency)) throw new APIError('BAD_REQUEST', { message: 'default_currency must be a supported ISO 4217 currency' })
  if (data.timezone !== undefined && !isValidTimezone(typeof data.timezone === 'string' ? data.timezone : null)) throw new APIError('BAD_REQUEST', { message: 'timezone must be an IANA time zone' })
}


/**
 * Every amount a business holds is in its one currency, so the currency is
 * fixed once a payment, a recorded payment or a priced booking exists, or a
 * channel is connected (it delivers reservations in the currency it was
 * connected in). Each write of `default_currency` asks this before it changes it.
 */
export const BUSINESS_CURRENCY_FIXED = 'The business currency cannot change once money has been recorded or a channel is connected'
export async function businessCurrencyFixed(db: DbClient, organizationId: string, currency: string): Promise<boolean> {
  const row = await queryFirst<{ fixed: number }>(db, `SELECT default_currency <> ? AND (
      EXISTS (SELECT 1 FROM payments WHERE organization_id = organization.id)
      OR EXISTS (SELECT 1 FROM offline_payments WHERE organization_id = organization.id)
      OR EXISTS (SELECT 1 FROM bookings WHERE organization_id = organization.id AND total_minor IS NOT NULL)
      OR EXISTS (SELECT 1 FROM channex_connections WHERE organization_id = organization.id AND channel_id IS NOT NULL)) AS fixed
    FROM organization WHERE id = ?`, [currency, organizationId])
  if (!row) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
  return row.fixed === 1
}

/**
 * Better Auth Stripe wraps the organization plugin's delete hook with its own
 * subscription guard. This plugin is deliberately registered after Stripe so
 * that provider-owned billing checks run first; only then do we release the
 * Blawby resources Better Auth cannot know about. Once the organization is
 * gone, Zaraz is reconciled so its measurement id stops being served.
 */
function organizationDeletionCleanupPlugin(env: CloudflareEnv): BetterAuthPlugin {
  return {
    id: 'organization-deletion-cleanup',
    init(ctx) {
      const orgPlugin = ctx.getPlugin('organization')
      if (!orgPlugin) throw new Error('Organization plugin is required')
      const existingHooks = orgPlugin.options.organizationHooks ?? {}
      const beforeDeleteOrganization = existingHooks.beforeDeleteOrganization
      const afterDeleteOrganization = existingHooks.afterDeleteOrganization
      orgPlugin.options.organizationHooks = {
        ...existingHooks,
        beforeDeleteOrganization: async (data, hookCtx) => {
          await beforeDeleteOrganization?.(data, hookCtx)
          await (await loadTenantDeletion()).cleanupOrganizationBeforeDelete(env, data.organization.id, data.user.id)
        },
        afterDeleteOrganization: async (data, hookCtx) => {
          await afterDeleteOrganization?.(data, hookCtx)
          await publishEvent(env, { type: 'calendar.cleanup', organization_id: data.organization.id })
          await publishAccessInvalidation(env, { organizationId: data.organization.id })
          await (await loadZarazAnalytics()).reconcileZarazAnalytics(env, env.DB)
        },
      }
    },
  }
}

// The generic @better-auth/core AuthContext type doesn't line up with this
// app's concrete plugin/options shape (each plugin narrows it further), so
// derive the type actually produced by this file's own createAuth() instead.

export interface CloudflareEnv extends ChannexEnv {
  /** The request's waitUntil: events a request publishes are sent after its response (server/events.ts). */
  waitUntil?: (_promise: Promise<unknown>) => void
  /** The events the request announced (server/cloudflare/guest-inbox-events.ts). */
  announced?: string[]
  IOS_MINIMUM_VERSION?: string
  ANDROID_APP_LINKS_CERT_SHA256?: string
  STAFF_ACCESS_WRITES?: string
  DB: D1Database
  IMAGES: ImagesBinding
  BETTER_AUTH_SECRET: string
  BETTER_AUTH_URL?: string
  GOOGLE_CLIENT_ID: string
  GOOGLE_CLIENT_SECRET: string
  GOOGLE_IOS_CLIENT_ID: string
  APPLE_APP_BUNDLE_ID: string
  APPLE_SERVICES_ID: string
  STRIPE_SECRET_KEY?: string
  STRIPE_BILLING_METER_MIGRATION?: string
  STRIPE_WEBHOOK_SECRET?: string
  STRIPE_CONNECT_WEBHOOK_SECRET?: string
  STRIPE_PAYMENTS_WEBHOOK_SECRET?: string
  STRIPE_PAYMENTS_METHOD_CONFIGURATION?: string
  NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?: string
  STRIPE_TEST_SECRET_KEY?: string
  STRIPE_TEST_PUBLISHABLE_KEY?: string
  STRIPE_TEST_PAYMENTS_METHOD_CONFIGURATION?: string
  STRIPE_TEST_CONNECT_WEBHOOK_SECRET?: string
  STRIPE_TEST_PAYMENTS_WEBHOOK_SECRET?: string
  GA4_API_SECRET?: string
  GOOGLE_ADS_DEVELOPER_TOKEN?: string
  APPLE_TEAM_ID?: string
  APPLE_KEY_ID?: string
  APPLE_PRIVATE_KEY?: string
  CHANNEX_RECONCILE_ORGANIZATION_ID?: string
  CHANNEX_VRBO_ENABLED?: string
  CHANNEX_WEBHOOK_SECRET?: string
  CF_ACCOUNT_ID?: string
  CLOUDFLARE_API_TOKEN?: string
  CLOUDFLARE_IMAGES_API_TOKEN?: string
  CF_ZONE_ID?: string
  CF_CUSTOM_HOSTNAMES_ZONE_ID?: string
  CF_CUSTOM_HOSTNAMES_TEST_SUFFIX?: string
  CF_PLATFORM_ZONE_ID?: string
  OPENAI_APPS_CHALLENGE_BLAWBY_B64?: string
  CF_CUSTOM_HOSTNAMES_API_TOKEN?: string
  CF_CUSTOM_HOSTNAMES_WEBHOOK_SECRET?: string
  CF_SAAS_CNAME_TARGET?: string
  NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN?: string
  NUXT_PUBLIC_PLATFORM_DOMAIN?: string
  NUXT_PUBLIC_HELP_URL?: string
  WHATSAPP_ACCESS_TOKEN?: string
  WHATSAPP_PHONE_NUMBER_ID?: string
  WHATSAPP_VERIFY_TOKEN?: string
  E2E_ALLOW_DEV_ROUTES?: string
  E2E_DEV_ROUTE_SECRET?: string
  FACEBOOK_APP_ID?: string
  FACEBOOK_APP_SECRET?: string
  FACEBOOK_CONFIG_ID?: string
  INSTAGRAM_APP_ID?: string
  INSTAGRAM_APP_SECRET?: string
  DISCORD_CLIENT_ID?: string
  DISCORD_CLIENT_SECRET?: string
  DISCORD_BOT_TOKEN?: string
  RESEND_API_KEY?: string
  RESEND_WEBHOOK_SECRET?: string
  RESEND_PRODUCT_NEWS_SEGMENT_ID?: string
  RESEND_PRODUCT_NEWS_TOPIC_ID?: string
  EMAIL_FROM?: string
  EMAIL_DELIVERY_MODE?: string
  /** The organization ID and user ID joined by a colon. */
  EMAIL_REPLY_DOMAIN?: string
  EMAIL_REPLY_SECRET?: string
  MEDIA_BUCKET?: R2Bucket
  /** Files in private slots: no public domain, read only through the signed media route. */
  PRIVATE_MEDIA_BUCKET?: R2Bucket
  ORGANIZATION_CACHE?: KVNamespace
  ASSETS?: Fetcher
  GUEST_INBOX_HUBS?: DurableObjectNamespace
  /** Cloudflare's queue of what writes announce (server/events.ts). */
  EVENTS?: import('~/server/events').EventsEnv['EVENTS']
  /** Reservation events waiting to be sent to a workspace's own endpoints (server/domain/reservation-webhooks.ts). */
  RESERVATION_WEBHOOKS?: Pick<Queue<import('~/server/domain/reservation-webhooks').ReservationWebhookDelivery>, 'sendBatch'>
  /** The serial queue that runs Airbnb sync and disconnect steps (server/integrations/channex/airbnb-sync.ts). */
  AIRBNB_SYNC?: import('~/server/events').AirbnbSyncEnv['AIRBNB_SYNC']
  db?: ReturnType<typeof createDb>
  [key: string]: ApiValue
}

export function shouldBypassE2eAuthRateLimit(
  env: Pick<CloudflareEnv, 'E2E_ALLOW_DEV_ROUTES' | 'E2E_DEV_ROUTE_SECRET'>,
  request: Request,
): boolean {
  if (env.E2E_ALLOW_DEV_ROUTES !== 'true') return false
  const expectedSecret = env.E2E_DEV_ROUTE_SECRET?.trim() ?? ''
  const providedSecret = request.headers.get('x-dev-route-secret') ?? ''
  return !!expectedSecret
    && !!providedSecret
    && timingSafeEqualText(providedSecret, expectedSecret)
}

// WeakMap keyed on the D1 binding instance — safe for the Worker lifecycle
const authCache = new WeakMap<D1Database, unknown>()

// The same normalization every trusted-origin comparison in this file relies on.
export function normalizeOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim().replace(/\/$/, '')
  if (!trimmed) return null
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  try {
    return new URL(withProtocol).origin
  } catch {
    return null
  }
}

function wildcardOrigin(origin: string | null): string | null {
  if (!origin) return null
  const url = new URL(origin)
  return `${url.protocol}//*.${url.host}`
}

export function localDevelopmentOrigin(value: string | undefined): string | null {
  const origin = normalizeOrigin(value)
  if (!origin) return null
  const url = new URL(origin)
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null
  return origin
}

/** The iPhone app, current builds included, takes connection returns on its krabiclaw:// scheme. */
export const NATIVE_CONNECTION_RETURN_ORIGIN = 'krabiclaw://connections'
export const NATIVE_TOKEN_PURPOSE_HEADER = 'x-blawby-token-purpose'
export const NATIVE_TOKEN_PREFIX = { dashboard: 'dashboard.', connection: 'connection.' } as const
const NATIVE_RETURN_SCHEMES = ['blawby:', 'krabiclaw:']
/** Where the app's sign-in and connections authorize: the endpoints of the Better Auth providers it uses (Meta Ads signs in through Facebook). */
const EXPO_AUTHORIZATION_ENDPOINTS = new Set(['https://accounts.google.com/o/oauth2/v2/auth', 'https://appleid.apple.com/auth/authorize',
  'https://www.facebook.com/v24.0/dialog/oauth', 'https://discord.com/api/oauth2/authorize', 'https://www.instagram.com/oauth/authorize'])

function trustedOriginsForAuth(env: CloudflareEnv): string[] | ((_request?: Request) => string[]) {
  const origins = new Set<string>()
  const authOrigin = normalizeOrigin(env.BETTER_AUTH_URL)
  const platformOrigin = normalizeOrigin(env.NUXT_PUBLIC_PLATFORM_DOMAIN)
  const freeOrganizationOrigin = normalizeOrigin(env.NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN)
  for (const origin of [authOrigin, platformOrigin, freeOrganizationOrigin, wildcardOrigin(freeOrganizationOrigin)]) {
    if (origin) origins.add(origin)
  }
  // The Expo app signs in from its own scheme (expo-origin) and receives
  // every return there. The Swift app keeps its billing and integration returns.
  origins.add('blawby://')
  origins.add('krabiclaw://billing')
  origins.add('krabiclaw://connections')
  // Sign in with Apple returns to the website by posting a form from Apple.
  origins.add('https://appleid.apple.com')
  if (import.meta.dev || env.E2E_ALLOW_DEV_ROUTES === 'true') {
    const port = env.PORT || '3000'
    if (import.meta.dev) {
      origins.add(`http://localhost:${port}`)
      origins.add(`http://127.0.0.1:${port}`)
      origins.add(`http://*.localhost:${port}`)
    }

    return (request?: Request) => {
      const requestOrigin = request && (import.meta.dev || shouldBypassE2eAuthRateLimit(env, request))
        ? localDevelopmentOrigin(request.headers.get('origin') ?? undefined)
        : null
      return requestOrigin ? [...origins, requestOrigin] : [...origins]
    }
  }
  return [...origins]
}

async function requireDisconnectedGoogleAds(db: ReturnType<typeof createDb>, account: { id: string; providerId: string }) {
  if (account.providerId === 'google' && (await integrationsThroughAccount(db, 'google_ads', account.id)).length) {
    throw new APIError('CONFLICT', { message: 'Disconnect Google Ads in each business through Menu → Integrations → Google Ads before removing this Google account.' })
  }
}

// Six responsibility statements, participant cleanup, cache invalidation and audit per workspace, plus the account delete.
const MAX_ACCOUNT_DEPARTURE_MEMBERSHIPS = Math.floor((MAX_D1_BATCH_STATEMENTS - 1) / 9)
const accountHandoversSql = () => bookingHandoversSql('b.assigned_member_id IN (SELECT id FROM member WHERE userId = ?)', 'NULL', '?')
const accountOfferingsSql = () => offeringHandoversSql('c.assigned_member_id IN (SELECT id FROM member WHERE userId = ?)', 'NULL')
const recipientNameSql = (recipient: string) => `(SELECT ${MEMBER_NAME_SQL} FROM member m JOIN user u ON u.id = m.userId
  LEFT JOIN member_scheduling ms ON ms.member_id = m.id AND ms.organization_id = m.organizationId WHERE m.id = ${recipient})`

/**
 * Check where departing members' upcoming bookings and offerings go, as a new booking for each taker would be checked: each taker can hold
 * them and, for every booking, is free of time off, Google Calendar busy times and their other bookings, and within their working hours
 * where they schedule the offering themselves. Refused naming every booking and offering that cannot move. Returns the departing members'
 * names and the statement that checks the takers are still free inside the departure's own batch.
 */
async function checkDepartureHandovers(db: DbClient, memberIds: string[], chosen: string | undefined, at: string, leaving: boolean) {
  const departing = JSON.stringify(memberIds)
  const handovers = { query: `WITH handovers AS MATERIALIZED (${bookingHandoversSql('b.assigned_member_id IN (SELECT value FROM json_each(?))', '?', '?')})`, params: [chosen ?? null, departing, at] }
  const [spans, names, recipient] = await executeBatch(db, [
    { query: `${handovers.query} SELECT organization_id, recipient, MIN(starts_at) AS starts_at, MAX(ends_at) AS ends_at FROM handovers WHERE recipient IS NOT NULL GROUP BY 1, 2`, params: handovers.params },
    { query: `SELECT m.id, ${MEMBER_NAME_SQL} AS name FROM member m JOIN user u ON u.id = m.userId
      LEFT JOIN member_scheduling ms ON ms.member_id = m.id AND ms.organization_id = m.organizationId WHERE m.id IN (SELECT value FROM json_each(?))`, params: [departing] },
    { query: `SELECT 1 FROM member r WHERE r.id = ? AND r.id NOT IN (SELECT value FROM json_each(?))
      AND r.organizationId IN (SELECT organizationId FROM member WHERE id IN (SELECT value FROM json_each(?)))`, params: [chosen ?? null, departing, departing] },
  ], { operation: 'Read departure handovers' })
  if (chosen !== undefined && !recipient!.results.length) throw new APIError('BAD_REQUEST', { code: 'INVALID_RESPONSIBILITY', message: 'Choose a current member of this workspace to take their bookings and offerings.' })
  const takers = new Map<string, { from: string; until: string; members: string[] }>()
  for (const row of spans!.results as Array<{ organization_id: string; recipient: string; starts_at: string; ends_at: string }>) {
    const span = takers.get(row.organization_id) ?? { from: row.starts_at, until: row.ends_at, members: [] }
    takers.set(row.organization_id, { from: row.starts_at < span.from ? row.starts_at : span.from, until: row.ends_at > span.until ? row.ends_at : span.until, members: [...span.members, row.recipient] })
  }
  const { memberAvailabilityJson } = await loadMemberScheduling()
  const hours = await Promise.all([...takers].map(async ([organizationId, span]) => JSON.parse(await memberAvailabilityJson(db, organizationId, span, span.members)) as Record<string, unknown>))
  const availability = JSON.stringify(Object.assign({}, ...hours))
  const [bookings, offerings] = await executeBatch(db, [
    { query: `${handovers.query} SELECT p.name AS offering, p.kind, h.starts_at, h.timezone, ${recipientNameSql('h.recipient')} AS recipient_name
      FROM handovers h JOIN products p ON p.id = h.product_id AND p.organization_id = h.organization_id
      WHERE NOT ${bookingPersonCanTakeSql('h', 'handovers', '?')} ORDER BY h.starts_at`, params: [...handovers.params, availability] },
    { query: `SELECT p.name AS offering, p.kind, ${recipientNameSql('o.recipient')} AS recipient_name
      FROM (${offeringHandoversSql('c.assigned_member_id IN (SELECT value FROM json_each(?))', '?')}) o JOIN products p ON p.id = o.product_id AND p.organization_id = o.organization_id
      WHERE o.on_sale AND NOT ${offeringPersonEligibleSql('o', 'o.recipient')} ORDER BY p.name`, params: [chosen ?? null, departing] },
  ], { operation: 'Check departure handovers' })
  const refusedBookings = bookings!.results as Array<{ offering: string; kind: string; starts_at: string; timezone: string; recipient_name: string | null }>
  const refusedOfferings = offerings!.results as Array<{ offering: string; kind: string; recipient_name: string | null }>
  const refused = [
    ...refusedBookings.map(row => `${row.offering} on ${formatTimestamp(row.starts_at, 'en-US', row.timezone)} (to ${row.recipient_name ?? 'no one'})`),
    ...refusedOfferings.map(row => `${row.offering} (to ${row.recipient_name ?? 'no one'})`),
  ]
  if (refused.length) {
    const consultations = [...refusedBookings, ...refusedOfferings].some(row => row.kind === 'service')
    throw new APIError('BAD_REQUEST', { code: 'INVALID_RESPONSIBILITY', message: `${leaving ? 'Reassign these before you leave' : 'These can’t move to the person taking them'}, who is away, busy or can’t hold them: ${refused.join('; ')}. ${leaving ? 'Ask the owner to reassign them.' : 'Choose someone else, or move them first.'}${consultations ? ' An attorney needs a verified account, an approved public profile and, for consultations booked in their hours, working hours.' : ''}` })
  }
  const named = new Map((names!.results as Array<{ id: string; name: string }>).map(row => [row.id, row.name]))
  const { assertBookingBatchWrite } = await loadAvailability()
  return { free: assertBookingBatchWrite({ query: `NOT EXISTS (${handovers.query} SELECT 1 FROM handovers h WHERE NOT ${bookingPersonCanTakeSql('h', 'handovers', '?')})`,
    params: [...handovers.params, availability] }), name: (memberId: string) => {
    const name = named.get(memberId)
    if (name === undefined) throw new Error(`Departing member ${memberId} was not read before their handovers`)
    return name
  } }
}

/**
 * What has to hold, and what has to be undone elsewhere, before an account is
 * deleted. Each step fails the deletion: the
 * account stays until all of them succeed.
 */
async function prepareAccountDeletion(env: CloudflareEnv, db: ReturnType<typeof createDb>, userId: string, request: Request | undefined) {
  const [memberships, ownership] = await executeBatch(db, [
    { query: 'SELECT id FROM member WHERE userId = ?', params: [userId] },
    { query: `SELECT o.name FROM member m JOIN organization o ON o.id = m."organizationId"
      WHERE m."userId" = ? AND (',' || m.role || ',') LIKE '%,owner,%'
        AND NOT EXISTS (SELECT 1 FROM member other
          WHERE other."organizationId" = m."organizationId" AND other."userId" <> m."userId"
            AND (',' || other.role || ',') LIKE '%,owner,%')
      ORDER BY o.name`, params: [userId] },
  ], { operation: 'Check account deletion' })
  const memberIds = (memberships!.results as Array<{ id: string }>).map(row => row.id)
  if (memberIds.length > MAX_ACCOUNT_DEPARTURE_MEMBERSHIPS) {
    throw new APIError('BAD_REQUEST', { code: 'ACCOUNT_WORKSPACE_LIMIT',
      message: `Leave enough workspaces to have at most ${MAX_ACCOUNT_DEPARTURE_MEMBERSHIPS} memberships before deleting your account.` })
  }
  const soleOwned = ownership!.results as Array<{ name: string }>
  if (soleOwned.length) {
    throw new APIError('BAD_REQUEST', {
      code: 'SOLE_ORGANIZATION_OWNER',
      message: `Transfer ownership of, or delete, ${soleOwned.map(organization => organization.name).join(', ')} before deleting your account.`,
    })
  }

  await checkDepartureHandovers(db, memberIds, undefined, new Date().toISOString(), true)

  // Better Auth deletes sessions before its account deleteMany hooks. Preflight
  // the same condition before any part of a full user deletion can begin.
  const accounts = await (await createAuth(env).$context).internalAdapter.findAccounts(userId)
  for (const account of accounts) await requireDisconnectedGoogleAds(db, account)

  const appleAccount = accounts.find(account => account.providerId === 'apple')
  const appleCode = request?.headers.get(APPLE_AUTHORIZATION_CODE_HEADER)?.trim()
  if (!appleAccount && appleCode) {
    throw new APIError('BAD_REQUEST', { code: 'APPLE_ACCOUNT_MISMATCH', message: 'This account has no Apple ID linked.' })
  }
  // The code is single use, so the grant it yields is revoked at once: a later
  // failure then leaves no unrevoked grant behind, and the retry brings a new
  // code.
  if (appleAccount && appleCode) {
    await revokeAppleGrant(await exchangeAppleAuthorizationCode(env, appleCode, appleAccount.accountId))
  } else if (appleAccount && (appleAccount.accessToken != null || appleAccount.refreshToken != null)) {
    // Web authorization codes were already consumed by Better Auth's callback.
    // Ask the SDK for this linked account's token, including any required refresh.
    const { accessToken } = await createAuth(env).api.getAccessToken({ body: { accountId: appleAccount.id, userId } })
    if (!accessToken) throw new APIError('BAD_REQUEST', { code: 'APPLE_GRANT_INVALID', message: 'Apple did not provide a usable grant. Sign in with Apple again and retry.' })
    await revokeAppleGrant({
      clientId: env.APPLE_SERVICES_ID,
      clientSecret: await appleDeletionClientSecret(env, env.APPLE_SERVICES_ID),
      token: accessToken,
      tokenType: 'access_token',
    })
  }
  // With no stored grant or supplied code, TN3194 still requires deletion.
  // The deletion UI directs the user to remove any remaining Apple access.
}

/** Where a password is chosen, and the body field that carries it. */
const NEW_PASSWORD_FIELD: Record<string, 'password' | 'newPassword'> = {
  '/sign-up/email': 'password',
  '/admin/create-user': 'password',
  '/change-password': 'newPassword',
  '/reset-password': 'newPassword',
  '/set-password': 'newPassword',
  '/admin/set-user-password': 'newPassword',
}

export interface DashboardAuthRead {
  queries(sessionToken: string): BatchQuery[]
  results?: D1Result[]
}

/** Membership statements can join the same live session before Better Auth decodes it. */
export function dashboardSessionUserQuery(token: string): BatchQuery {
  return { query: '(SELECT "userId" FROM session WHERE token = ? AND "expiresAt" >= unixepoch())', params: [token] }
}

const dashboardAuthRead = new AsyncLocalStorage<{ document: DashboardAuthRead; db: D1Database }>()
/** What the session lookup joins. */
const SESSION_SCHEMA = { session: schema.session, user: schema.user, sessionRelations: schema.sessionRelations }

/** Drizzle's session/user join normally executes through raw(). Include it in the
 * document's D1 batch and let the Better Auth adapter decode the same result. */
function dashboardSessionDatabase(db: D1Database, read: DashboardAuthRead, token: string) {
  return new Proxy(db, {
    get(target, property) {
      if (property === 'prepare') return (query: string) => ({
        bind: (...params: unknown[]) => ({
          async raw() {
            if (read.results) throw new Error('Expected one Better Auth session lookup')
            const queries = read.queries(token)
            if (queries.length + 1 > MAX_D1_BATCH_STATEMENTS) throw new RangeError('Dashboard document exceeds the D1 batch size')
            const [session, ...results] = await target.batch([
              target.prepare(query).bind(...params),
              ...queries.map(({ query, params = [] }) => target.prepare(query).bind(...params)),
            ])
            if (!session) throw new Error('Better Auth session lookup returned no result')
            read.results = results
            // Drizzle's D1 batch also restores positional rows from named columns.
            return session.results.map(row => Object.values(row as Record<string, unknown>))
          },
        }),
      })
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

export function createAuth(env: CloudflareEnv) {
  if (!env?.DB) throw new HTTPError({ statusCode: 503, statusMessage: 'Database unavailable' })
  const d1 = unwrapInstrumentedD1(env.DB)
  const cached = authCache.get(d1)
  if (cached) return cached as ReturnType<typeof buildAuth>
  return buildAuth(env)
}

function buildAuth(env: CloudflareEnv) {
  const d1 = unwrapInstrumentedD1(env.DB)
  const db = createDb(d1)
  const recordMemberChange = async (organizationId: string, audit: BatchQuery[] = []) => {
    await reconcileResponsibilities(env, db, { organizationId })
    await executeBatch(db, [publicResourceCacheInvalidationQuery(organizationId, 'member-change'), ...audit])
    await publishEvent(env, { type: 'calendar.changed', organization_id: organizationId, booking_id: null })
    await publishAccessInvalidation(env, { organizationId })
  }
  // The provider's endpoint schema strips additional fields. Capture the picker choice before parsing.
  type DepartureMember = { id: string; organizationId: string; userId: string }
  const removalHandover = defineRequestState<{ to?: string; member?: DepartureMember }>(() => ({}))
  type AccountDeparture = DepartureMember & { kind: 'member' | 'calendar' }
  const accountDeparture = defineRequestState<{ userId: string; records: AccountDeparture[] } | null>(() => null)
  const baseAdapter = drizzleAdapter(drizzle(d1, { schema }), { provider: 'sqlite', schema })
  const database: typeof baseAdapter = (options) => {
    const adapter = baseAdapter(options)
    const applicationAdapter: typeof adapter = { ...adapter, transaction: callback => adapter.transaction(() => callback(applicationAdapter)), findOne(input) {
      const read = dashboardAuthRead.getStore()
      const credential = input.where[0]
      if (!read || input.model !== 'session' || input.where.length !== 1 || credential?.field !== 'token'
        || typeof credential.value !== 'string' || input.join?.user !== true) return adapter.findOne(input)
      const sessionDb = drizzle(dashboardSessionDatabase(read.db, read.document, credential.value), { schema: SESSION_SCHEMA })
      return drizzleAdapter(sessionDb, { provider: 'sqlite', schema })(options).findOne(input)
    }, delete: async (input) => {
      const { model, where } = input
      if (model !== 'member' && model !== 'user') return adapter.delete(input)
      const context = getCurrentAuthEndpointContext()
      const leaving = context.path === '/organization/leave'
      const removing = context.path === '/organization/remove-member'
      if (model === 'member' && !leaving && !removing) return adapter.delete(input)
      const key = where[0]
      if (where.length !== 1 || key?.field !== 'id' || (key.operator && key.operator !== 'eq') || typeof key.value !== 'string') {
        throw new Error(`Unexpected Better Auth ${model} delete predicate`)
      }
      const id = key.value
      const snapshot = model === 'user' ? await accountDeparture.get() : null
      const account = snapshot?.userId === id ? snapshot.records : null
      const handover = removing ? await removalHandover.get() : undefined
      const membership = model !== 'member' ? undefined : removing ? handover?.member : await queryFirst<DepartureMember>(db,
        'SELECT id, organizationId, userId FROM member WHERE id = ?', [id])
      if (model === 'member' && membership?.id !== id) throw new APIError('CONFLICT', { message: 'This member has already left the workspace.' })
      if (model === 'user' && !account) throw new Error('The account’s memberships were not read before deletion')
      const actorId = removing ? context.context.session?.user.id : leaving ? membership?.userId : null
      if (removing && !actorId) throw new Error('Member removal has no authenticated actor')

      const now = new Date().toISOString()
      const chosen = handover?.to
      const memberships = membership ? [membership] : account!.filter(row => row.kind === 'member')
      const { free, name } = await checkDepartureHandovers(db, memberships.map(member => member.id), chosen, now, leaving || Boolean(account))
      // Better Auth authorizes the operation and owns the membership and account lifecycle. Its
      // delete statement and the application writes share one D1 transaction at the adapter boundary.
      const removal: BatchQuery = model === 'member'
        ? { query: `WITH choice(recipient, at) AS (VALUES (?, ?))
            DELETE FROM member WHERE id = ? AND ${canHandOverBookingsSql('member', '(SELECT recipient FROM choice)', '(SELECT at FROM choice)')}`,
          params: [chosen ?? null, now, id] }
        : memberships.length ? { query: 'DELETE FROM user WHERE id = ? AND changes() = 1', params: [id] }
          : { query: 'DELETE FROM user WHERE id = ? AND NOT EXISTS (SELECT 1 FROM member WHERE userId = ?)', params: [id, id] }
      const { departedParticipantsQuery } = await loadConversations()
      const auditIds = memberships.map(() => crypto.randomUUID())
      const audits = memberships.map((member, index) => organizationEventQuery({
        id: auditIds[index], organizationId: member.organizationId,
        actorId,
        eventType: 'member.removed', entityType: 'member', entityId: member.id,
        // The first account audit checks every membership before the audit chain can run.
        ...account && index === 0 ? { guard: {
          query: `EXISTS (SELECT 1 FROM user u WHERE u.id = ?
            AND (SELECT COUNT(*) FROM member m WHERE m.userId = u.id) = ?
            AND NOT EXISTS (SELECT 1 FROM member m WHERE m.userId = u.id
              AND m.id NOT IN (SELECT value FROM json_each(?))))
            AND NOT EXISTS (SELECT 1 FROM account_handovers h WHERE NOT ${bookingPersonCanTakeSql('h', 'account_handovers')})
            AND NOT EXISTS (SELECT 1 FROM (${accountOfferingsSql()}) o WHERE o.on_sale AND NOT ${offeringPersonEligibleSql('o', 'o.recipient')})`,
          params: [id, memberships.length, JSON.stringify(memberships.map(member => member.id)), id],
        } } : { onlyIfPreviousChangedOneRow: true },
        metadata: { userId: member.userId, operation: account ? 'account_deleted' : leaving ? 'left' : 'removed' },
      }))
      if (account && audits[0]) {
        // Materialize recipients so D1 does not inline eligibility and successor subqueries under the account guard.
        audits[0].query = `WITH account_handovers AS MATERIALIZED (${accountHandoversSql()}) ${audits[0].query}`
        audits[0].params = [id, now, ...(audits[0].params ?? [])]
      }
      const writes = memberships.map((member, index) => {
        const guard = { query: 'EXISTS (SELECT 1 FROM activity_entries WHERE id = ?)', params: [auditIds[index]] }
        return [
          ...departedResponsibilityQueries(member.organizationId, now, { from: member.id, to: chosen, guard }),
          departedParticipantsQuery(member.organizationId, guard),
          publicResourceCacheInvalidationQuery(member.organizationId, 'member-change', guard),
        ]
      })
      // The handovers were checked above; a booking or offering that changed since is refused by the same checks in the write.
      const changed = () => new APIError('CONFLICT', { code: 'INVALID_RESPONSIBILITY', message: 'Their bookings or offerings changed while this was being saved. Try again.' })
      const { bookingBatchWriteRefused } = await loadAvailability()
      const batch = await executeBatch(db, [free, ...account ? [...audits, removal] : [removal, ...audits], ...writes.flat()], { operation: 'Remove member and transfer upcoming bookings' })
        .catch((error: unknown) => { throw bookingBatchWriteRefused(error) ? changed() : error })
      if (!batch[1 + (account ? audits.length : 0)]?.meta.changes) throw changed()
      const results = batch.slice(2 + audits.length)
      await queueAfterTransactionHook(async () => {
        const queue = { EVENTS: env.EVENTS }
        let at = 0
        for (const [index, member] of memberships.entries()) {
          const next = at + writes[index]!.length
          await publishEvent(queue, { type: 'calendar.changed', organization_id: member.organizationId, booking_id: null })
          await publishChangedJobs(queue, member.organizationId, changedTaskIds(results.slice(at, next)))
          const handed = handedBookings(results.slice(at, next))
          at = next
          // Open apps are told access changed before anyone is told of a booking; an unavailable hub is reported after those are sent.
          let unavailable: APIError | undefined
          try {
            await publishAccessInvalidation({ GUEST_INBOX_HUBS: env.GUEST_INBOX_HUBS }, { organizationId: member.organizationId })
          } catch (cause) {
            if (!(cause instanceof HTTPError) || cause.statusCode !== 503 || !isRecord(cause.data)) throw cause
            unavailable = new APIError('SERVICE_UNAVAILABLE', { ...cause.data, message: cause.message })
          }
          await publishBookingHandovers(queue, member.organizationId, handed, { id: member.id, name: name(member.id) })
          if (unavailable) throw unavailable
        }
      })
    } }
    return applicationAdapter
  }
  // Better Auth hands update.before the patch and update.after the row, with
  // the same endpoint context object; a context is marked when its patch
  // changed what Product News eligibility reads.
  const productNewsEligibilityChanged = new WeakSet<object>()
  const verifyNewStaffAccess = (roles: (keyof typeof organizationRoles)[], grants?: unknown) => {
    if (!staffAccessWritesEnabled(env) && (roles.some(role => organizationRoleDefinitions()[role].vertical) || grants != null)) {
      throw new APIError('SERVICE_UNAVAILABLE', { code: 'STAFF_ACCESS_ROLLOUT', message: 'New staff access is not available yet.' })
    }
  }
  const configuredOrganizationOptions = {
    ...organizationOptions,
    organizationHooks: {
      beforeCreateInvitation: async ({ invitation, organization }: { invitation: { role: string; listing_access?: unknown }; organization: { id: string; vertical?: string } }) => {
        const roles = assertStaffRoles(organization.vertical ?? null, invitation.role)
        verifyNewStaffAccess(roles, invitation.listing_access)
        await validateInvitationGrants(db, { id: organization.id, vertical: organization.vertical ?? null }, roles, invitation.listing_access)
      },
      beforeAcceptInvitation: async ({ invitation, organization }: { invitation: { role: string; listing_access?: unknown }; organization: { id: string; vertical?: string } }) => {
        const grants = invitation.listing_access
        const roles = assertStaffRoles(organization.vertical ?? null, invitation.role)
        if (grants == null) return
        await validateInvitationGrants(db, { id: organization.id, vertical: organization.vertical ?? null }, roles, grants)
      },
      beforeUpdateMemberRole: async ({ newRole, organization }: { newRole: string; organization: { id: string; vertical?: string } }) => {
        verifyNewStaffAccess(assertStaffRoles(organization.vertical ?? null, newRole))
      },
      beforeCreateOrganization: async ({ organization, user }: { organization: Record<string, unknown>; user: { email: string } }) => {
        assertOrganizationFacts(organization)
        const adapter = getOrgAdapter(getCurrentAuthEndpointContext().context, organizationOptions)
        const hasPendingInvitation = (await adapter.listUserInvitations(user.email))
          .some(invitation => invitation.status === 'pending' && invitation.expiresAt.getTime() > Date.now())
        if (hasPendingInvitation) {
          throw new APIError('FORBIDDEN', {
            code: 'PENDING_INVITATION',
            message: 'Accept or decline your pending invitation before creating a business.',
          })
        }
      },
      beforeUpdateOrganization: async ({ organization, member }: { organization: Record<string, unknown>; member: { organizationId: string } }) => {
        assertOrganizationFacts(organization)
        if (typeof organization.default_currency === 'string' && await businessCurrencyFixed(db, member.organizationId, organization.default_currency)) {
          throw new APIError('CONFLICT', { code: 'CURRENCY_FIXED', message: BUSINESS_CURRENCY_FIXED })
        }
      },
      // The name, logo and address are on every page of the business's site.
      afterUpdateOrganization: async ({ member }: { member: { organizationId: string } }) => purgePublicResourceCacheNow(env, member.organizationId),
      afterAddMember: async ({ member }: { member: { organizationId: string } }) => recordMemberChange(member.organizationId),
      afterAcceptInvitation: async ({ invitation, member, user, organization }: { invitation: { id: string; inviterId?: string | null; email: string; listing_access?: string | null }; member: { organizationId: string }; user?: { email?: string | null } | null; organization?: { id: string; name: string; slug: string } | null }) => {
        await recordMemberChange(member.organizationId, invitation.listing_access ? (await loadConversationParticipants()).reconcileGuestListingParticipants(member.organizationId, {
          query: `${(await loadConversations()).conversationProductSql('c')} IN (SELECT json_extract(value, '$.listing_id') FROM json_each(?))`,
          params: [invitation.listing_access],
        }) : [])
        const org = organization ?? await queryFirst<{ id: string; name: string; slug: string }>(db, 'SELECT id, name, slug FROM organization WHERE id = ?', [member.organizationId])
        if (org && invitation.inviterId) {
          await (await loadNotifications()).notifyOrganizationInvitationAccepted(env, db, {
            organizationId: org.id,
            organizationName: org.name,
            organizationSlug: org.slug,
            inviterUserId: invitation.inviterId,
            invitationId: invitation.id,
            inviteeEmail: user?.email || invitation.email,
          })
        }
      },
      beforeRemoveMember: async ({ member }: { member: DepartureMember }) => {
        await removalHandover.set({ ...await removalHandover.get(), member })
      },
      afterUpdateMemberRole: async ({ member, previousRole }: { member: { id: string; organizationId: string; userId: string; role: string }; previousRole: string }) => {
        if (previousRole === member.role) return
        const { session } = getCurrentAuthEndpointContext().context
        if (!session) throw new Error('Member role change has no authenticated actor')
        await recordMemberChange(member.organizationId, [organizationEventQuery({
          organizationId: member.organizationId,
          actorId: session.user.id,
          eventType: 'member.role_changed',
          entityType: 'member',
          entityId: member.id,
          beforeState: { role: previousRole },
          afterState: { role: member.role },
          metadata: { userId: member.userId, previousRole, role: member.role },
        })])
      },
    },
    sendInvitationEmail: async (data: {
      id: string
      role: string
      email: string
      organization: { id: string; name: string }
      inviter: { user: { name: string; email: string } }
      invitation: { expiresAt: Date; inviterId: string }
    }) => {
      await (await loadNotifications()).notifyOrganizationInvited(env, db, {
        organizationId: data.organization.id,
        invitationId: data.id,
        expiresAt: data.invitation.expiresAt.toISOString(),
        inviterUserId: data.invitation.inviterId,
        email: data.email,
        role: data.role,
        organizationName: data.organization.name,
        inviterName: invitationSender(data.inviter.user, true),
      })
    },
  } as const
  const authBaseUrl = env.BETTER_AUTH_URL?.replace(/\/$/, '')
  if (!authBaseUrl) throw new Error('BETTER_AUTH_URL is required')
  if (!env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is required')
  const stripeClient = createStripeClient(env.STRIPE_SECRET_KEY)
  const loadStripePlans = createStripePlanLoader(stripeClient, env)
  const signInCode = defineRequestState(() => ({ recovery: false, deliveryFailed: false }))
  const upgradeBilling = defineRequestState<{ items?: ReadonlySet<string>; separate: boolean } | undefined>(() => undefined)

  const applicationHooks = {
    id: 'blawby',
    hooks: {
      before: [{
        matcher: ({ path }) => typeof path === 'string' && (
          path === '/organization/remove-member' || path === '/email-otp/send-verification-otp' || path === '/sign-in/email-otp'
          || path === '/expo-authorization-proxy' || path === '/phone-number/verify' || path === '/subscription/upgrade'
          || path === '/admin/stop-impersonating' || Object.hasOwn(NEW_PASSWORD_FIELD, path)
        ),
        handler: createAuthMiddleware(async (ctx) => {
          if (ctx.path === '/organization/remove-member') {
            const chosen = (ctx.body as Record<string, unknown> | undefined)?.assigned_member_id
            if (chosen !== undefined && (typeof chosen !== 'string' || !chosen.trim())) throw new APIError('BAD_REQUEST', { code: 'INVALID_RESPONSIBILITY', message: 'Choose a current member to take these bookings' })
            await removalHandover.set({ to: typeof chosen === 'string' ? chosen : undefined })
          }
          if (ctx.path === '/email-otp/send-verification-otp' || ctx.path === '/sign-in/email-otp') {
            ctx.setHeader('cache-control', 'no-store')
            const sending = ctx.path === '/email-otp/send-verification-otp'
            const recovery = Object.hasOwn(ctx.body ?? {}, 'delivery_ref')
            const reference = recovery ? 'delivery_ref' : 'invitation_id'
            const fields = sending ? [reference] : [reference, 'otp']
            if (Object.keys(ctx.body ?? {}).some(field => !fields.includes(field))) {
              throw new APIError('BAD_REQUEST', { code: 'INVALID_LINK_VERIFICATION', message: 'Open the link from your email to request a code.' })
            }
            const recipient = recovery ? await teamNotificationRecipient(db, ctx.body?.delivery_ref, env.BETTER_AUTH_SECRET)
              : await pendingInvitationRecipient(getOrgAdapter(ctx.context, configuredOrganizationOptions), ctx.body?.invitation_id)
            const email = recipient?.email
            if (!email) {
              if (!recovery) throw new APIError('NOT_FOUND', { code: 'INVITATION_UNAVAILABLE', message: 'Invitation unavailable' })
              if (sending) return ctx.json({ success: true })
              throw new APIError('BAD_REQUEST', { code: 'INVALID_OTP', message: 'Invalid OTP' })
            }
            if (sending) {
              await signInCode.set({ recovery, deliveryFailed: false })
              return { context: { body: { email, type: 'sign-in' } } }
            }
            // The address comes from the invitation or delivery. Better Auth signs in
            // that mailbox owner and replaces the current session cookie on success.
            return { context: { body: { email } } }
          }
          // The Expo plugin's proxy sets the OAuth state cookie and redirects to any HTTPS address.
          // The app opens only its own providers' authorization endpoints.
          if (ctx.path === '/expo-authorization-proxy') {
            const target = URL.parse(String(ctx.query?.authorizationURL ?? ''))
            if (!target || !EXPO_AUTHORIZATION_ENDPOINTS.has(target.origin + target.pathname)) {
              throw new APIError('BAD_REQUEST', { message: 'Sign in or connect through Google, Apple, Facebook, Discord or Instagram.' })
            }
          }
          if (ctx.path === '/phone-number/verify' && ctx.body?.updatePhoneNumber !== true) {
            throw new APIError('BAD_REQUEST', { message: 'A phone number is verified from your account profile, not used to sign in.' })
          }
          // A plan is one flat price at quantity 1, and only the current offers
          // are sold; retired plans stay configured so Better Auth keeps
          // processing the contracts already on them.
          if (ctx.path === '/subscription/upgrade') {
            if (!isNewSalePlan(normalizeBillingPlanId(ctx.body?.plan))) {
              throw new APIError('BAD_REQUEST', { message: 'This plan is no longer available. Choose Growth or Business.' })
            }
            if (ctx.body?.seats !== undefined && ctx.body.seats !== 1) {
              throw new APIError('BAD_REQUEST', { message: 'A plan is billed once; homes are billed by what you use.' })
            }
          }
          // Better Auth restores the administrator from the signed admin_session
          // cookie impersonate-user set, and answers a bare 500 without it. A
          // bearer client that did not send the cookie back is told so.
          if (ctx.path === '/admin/stop-impersonating' && !await ctx.getSignedCookie(ctx.context.createAuthCookie('admin_session').name, ctx.context.secret)) {
            throw APIError.from('UNAUTHORIZED', { code: 'ADMIN_SESSION_REQUIRED', message: 'Send back the admin_session cookie impersonate-user returned, with an Origin header.' })
          }
          // The policy applies where a password is chosen. It is not part of
          // password.hash: Better Auth also hashes on sign-in for an email with
          // no password, and a policy error there tells the caller so.
          const field = NEW_PASSWORD_FIELD[ctx.path]
          const chosen = field ? ctx.body?.[field] : undefined
          if (typeof chosen === 'string') {
            const locale = applicationLocale({ req: new Request('https://blawby.com', { headers: ctx.headers }) })
            const passwordError = validatePassword(chosen, (key, values) => platformText(locale, key, values), locale)
            if (passwordError) throw APIError.from('BAD_REQUEST', { code: 'INVALID_PASSWORD', message: passwordError })
          }
        }),
      }],
      after: [{
        matcher: ({ path }) => path === '/email-otp/send-verification-otp' || path === '/callback/:id'
          || path === '/get-session' && dashboardAuthRead.getStore()?.document.results !== undefined,
        handler: createAuthMiddleware(async (ctx) => {
          if (ctx.path === '/email-otp/send-verification-otp' && (await signInCode.get()).deliveryFailed) {
            return Response.json({ code: 'CODE_DELIVERY_FAILED', message: 'The code could not be sent. Try again.' }, { status: 502 })
          }
          if (ctx.path === '/get-session' && ctx.context.session
            && ctx.context.returned && !(ctx.context.returned instanceof Error)
            && await ctx.getSignedCookie(ctx.context.authCookies.dontRememberToken.name, ctx.context.secret)) {
            // Keep the provider's session-only cookie after an authoritative read.
            // This does not renew the session or make the login persistent.
            await setCookieCache(ctx, ctx.context.session, true)
            return
          }
          if (ctx.path !== '/callback/:id') return
          const state = await getOAuthState()
          const location = ctx.context.responseHeaders?.get('location')
          if (!state?.link || !location) return
          const callback = new URL(state.callbackURL, authBaseUrl)
          // Only a successful integration link continues to resource selection.
          if (new URL(location, authBaseUrl).href !== callback.href) return
          const nativeIntegration = NATIVE_RETURN_SCHEMES.includes(callback.protocol) && callback.host === 'connections'
            ? callback.pathname.match(/^\/(facebook|instagram|discord|google-analytics|google-search-console|google-calendar|google-ads|meta-ads|youtube|personal-calendar)$/)?.[1]
            : undefined
          const integration = nativeIntegration ?? callback.pathname.match(/^\/dashboard\/[^/]+\/integrations\/(facebook|instagram|discord|google-analytics|google-search-console|google-calendar|google-ads|meta-ads|youtube)$/)?.[1]
            ?? (/^\/dashboard\/[^/]+\/calendar\/settings\/availability\/google-calendar$/.test(callback.pathname) || /^\/dashboard\/account\/profile\/calendar\/[^/]+\/google-calendar$/.test(callback.pathname) ? 'google-calendar' : undefined)
          if (!integration) return
          const provider = (integration.startsWith('google-') || integration === 'personal-calendar' || integration === 'youtube') ? 'google' : integration === 'meta-ads' ? 'facebook' : integration
          if (ctx.params?.id !== provider) return
          const accountId = (ctx.context as IntegrationCallbackContext).integrationAccountId
          if (accountId) callback.searchParams.set('account_id', accountId)
          else callback.searchParams.set('error', 'unable_to_link_account')
          // No account list, timestamp guess, credential copy or custom OAuth state.
          throw ctx.redirect(callback.href)
        }),
      }],
    },
  } satisfies BetterAuthPlugin

  const instance = betterAuth({
    baseURL: authBaseUrl,
    onAPIError: { errorURL: `${authBaseUrl}/oauth/error` },
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: trustedOriginsForAuth(env),
    advanced: { database: { joins: true } },
    // A phone number is a notification channel a signed-in person verifies, never
    // a way to sign in. The phone plugin's password sign-in and reset are off, and
    // its verify is accepted only as an update of the caller's own number: without
    // updatePhoneNumber it signs in whoever holds that number.
    //
    // An administrator does not delete accounts: /admin/remove-user would skip
    // the ownership guard and Apple revocation that /delete-user runs in
    // deleteUser.beforeDelete.
    disabledPaths: [
      '/sign-in/phone-number', '/phone-number/request-password-reset', '/phone-number/reset-password', '/admin/remove-user',
      '/one-time-token/generate', '/one-time-token/verify',
      '/email-otp/check-verification-otp', '/email-otp/verify-email', '/email-otp/request-password-reset',
      '/forget-password/email-otp', '/email-otp/reset-password', '/email-otp/request-email-change', '/email-otp/change-email',
    ],
    // Better Auth's signed cookie is valid for five minutes. Authoritative reads
    // bypass it where the caller needs the current session row.
    session: {
      cookieCache: {
        enabled: true,
        maxAge: 5 * 60, // Cache duration in seconds
        // Better Auth refreshes the v16 boolean contract from the same session.
        version: 'v16',
      },
    },
    user: {
      // POST /delete-user is the one way an account is deleted
      // (/admin/remove-user is disabled), so everything that must hold or be
      // undone before the account goes runs here, before Better Auth deletes
      // its sessions, accounts and user row.
      deleteUser: {
        enabled: true,
        beforeDelete: async (user, request) => prepareAccountDeletion(env, db, user.id, request),
      },
    },
    rateLimit: {
      customRules: {
        '/sign-in/*': (request, currentRule) => shouldBypassE2eAuthRateLimit(env, request)
          ? false
          : currentRule,
      },
    },
    database,
    databaseHooks: {
      session: {
        create: {
          // A new sign-in starts in the business the person was last in: the active organization of their most recently
          // used session that is still a member's (Better Auth's own record). With none, post-login offers the chooser.
          before: async (session, context) => {
            if (context?.path === '/sign-in/email-otp' && context.body?.delivery_ref !== undefined) {
              const recipient = await teamNotificationRecipient(db, context.body.delivery_ref, env.BETTER_AUTH_SECRET)
              if (recipient?.user_id !== session.userId) throw new APIError('BAD_REQUEST', { code: 'INVALID_OTP', message: 'Invalid OTP' })
              return { data: { ...session, activeOrganizationId: recipient.organization_id } }
            }
            if (session.activeOrganizationId || session.impersonatedBy) return
            const last = await queryFirst<{ organization_id: string }>(db, `SELECT s.activeOrganizationId AS organization_id FROM session s
              JOIN member m ON m.organizationId = s.activeOrganizationId AND m.userId = s.userId
              WHERE s.userId = ? AND s.activeOrganizationId IS NOT NULL AND s.impersonatedBy IS NULL ORDER BY s.updatedAt DESC LIMIT 1`, [session.userId])
            if (last) return { data: { ...session, activeOrganizationId: last.organization_id } }
          },
          after: async (session, context) => {
            // The anonymous endpoint creates an unverified identity, so there is no verified email to link.
            if (context?.path === '/sign-in/anonymous') return
            const user = await (await createAuth(env).$context).adapter.findOne<Pick<UserWithAnonymous, 'id' | 'email' | 'emailVerified' | 'isAnonymous'>>({
              model: 'user', where: [{ field: 'id', value: session.userId }], select: ['id', 'email', 'emailVerified', 'isAnonymous'],
            })
            if (!user) throw new Error('A session was created for a user that does not exist')
            await (await loadGuestAccounts()).linkGuestIdentitiesByVerifiedEmail(db, user)
          },
        },
      },
      account: {
        create: { after: integrationAccountLinked },
        update: { after: integrationAccountLinked },
        delete: { before: async (account) => requireDisconnectedGoogleAds(db, account) },
      },
      user: {
        delete: {
          before: async (user) => {
            await (await loadProductNewsContacts()).removeProductNewsContact(env, user.email)
            // A deleted account's Customer at every business it paid goes with it, and the cards saved there.
            await (await loadBillingCustomer()).deleteBuyerCustomers(db, env, user.id)
            const records = await queryAll<AccountDeparture>(db, `
              SELECT 'member' AS kind, id, "organizationId", "userId" FROM member WHERE "userId"=?
              UNION ALL
              SELECT 'calendar', b.id, b.organization_id, b.user_id FROM bookings b
              WHERE b.user_id=? AND b.status IN ('pending', 'confirmed') AND EXISTS (
                SELECT 1 FROM google_calendar_event_links l WHERE l.organization_id=b.organization_id AND l.booking_id=b.id AND l.state<>'deleted'
              )`, [user.id, user.id])
            await accountDeparture.set({ userId: user.id, records })
          },
          after: async (user) => {
            const snapshot = await accountDeparture.get()
            if (snapshot?.userId !== user.id) throw new Error('The deleted account\'s references were not read before deletion')
            for (const departure of snapshot.records) {
              if (departure.kind === 'calendar') await publishEvent({ EVENTS: env.EVENTS }, {
                type: 'calendar.changed', organization_id: departure.organizationId, booking_id: departure.id,
              })
            }
          },
        },
        update: {
          before: async (data, context) => {
            if (context && PRODUCT_NEWS_ELIGIBILITY_FIELDS.some(field => field in data)) productNewsEligibilityChanged.add(context)
          },
          after: async (user, context) => {
            // Verification, ban, unban and an email change, whichever route made them.
            if (context && productNewsEligibilityChanged.has(context) && !(user as { isAnonymous?: boolean }).isAnonymous) {
              await (await loadProductNewsContacts()).syncProductNewsContact(db, env, user.id, 'reconcile')
            }
            // A renamed member reads under the new name wherever they are a member.
            const memberships = await queryAll<{ organizationId: string }>(db, 'SELECT "organizationId" FROM member WHERE "userId" = ?', [user.id])
            for (const membership of memberships ?? []) await recordMemberChange(membership.organizationId)
          }
        },
        create: {
          before: async (_user, context) => {
            if (context?.path === '/sign-in/email-otp' && context.body?.delivery_ref !== undefined) {
              throw new APIError('BAD_REQUEST', { code: 'INVALID_OTP', message: 'Invalid OTP' })
            }
          },
          after: async (user, context) => {
            if ((user as { isAnonymous?: boolean }).isAnonymous) return
            // A social sign-up arrives already verified, so it joins Product News
            // here; a password sign-up joins when update.after sees it verified.
            if (user.emailVerified) await (await loadProductNewsContacts()).syncProductNewsContact(db, env, user.id, 'reconcile')
            // Organizations are created on demand — either by organization-provisioning.ts
            // (first site) or by an admin/invitation flow the user is joining.
            // Signup itself must not assume why the user is here: they may be
            // accepting an invitation into an existing org, in which case a
            // personal org here would just be an orphaned, siteless duplicate.
            // One registered account, once per user, through every way an
            // account is created (password, social, phone, an anonymous guest
            // becoming a user). Login, provider linking and invitation
            // acceptance by an existing user never reach this hook. A user an
            // admin created did not register. Only a request that already
            // carries the visitor's analytics cookies gives the event a
            // browser session.
            if (context?.path === '/admin/create-user') return
            const [result] = await Promise.allSettled([(async () => {
              await (await loadOrganizationConversions()).recordAndDeliverConversion(env, db, context?.request ?? null, {
                organizationId: (await getPlatformOrganization(db)).id,
                eventName: 'sign_up', stage: 'completed', surface: 'auth',
                entityType: 'user', entityId: user.id,
                originEventId: (await loadOrganizationConversions()).readPageEventId(context?.request?.headers.get('x-analytics-page-event')),
              })
            })()])
            const measurement = (await loadOrganizationConversions()).measurementOutcome(result!)
            // The user already exists. Report measurement separately from the auth result,
            // including for internal creations that have no HTTP response context.
            context?.setHeader('x-signup-measurement', encodeURIComponent(JSON.stringify(measurement)))
            if (measurement.status === 'failed') console.error('signup_measurement_failed', { userId: user.id, reason: measurement.reason })
          }
        }
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await (await loadAuthEmail()).sendPasswordResetEmail(env, {
          email: user.email,
          resetUrl: url,
        })
      },
      onPasswordReset: async ({ user }) => {
        console.info('auth_password_reset_complete', { userId: user.id })
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      sendVerificationEmail: async ({ user, url }) => {
        await (await loadAuthEmail()).sendVerificationEmail(env, {
          email: user.email,
          verificationUrl: url,
        })
      },
    },
    plugins: [
      applicationHooks,
      expo(),
      bearer(),
      emailOTP({
        storeOTP: 'hashed',
        async sendVerificationOTP({ email, otp }, ctx) {
          const locale = applicationLocale({ req: new Request(authBaseUrl, { headers: ctx?.headers }) })
          const code = await signInCode.get()
          try {
            await (await loadAuthEmail()).sendSignInCode(env, { email, otp, locale, recovery: code.recovery })
          } catch (error) {
            // Better Auth reports its callback error and still answers success. The after hook surfaces the failed send.
            await signInCode.set({ ...code, deliveryFailed: true })
            throw error
          }
        },
      }),
      oneTimeToken({
        disableClientRequest: true, disableSetSessionCookie: false, storeToken: 'hashed', expiresIn: 1,
        generateToken: async (_session, context) => {
          const purpose = context.headers?.get(NATIVE_TOKEN_PURPOSE_HEADER)
          if (purpose !== 'dashboard' && purpose !== 'connection') throw new APIError('BAD_REQUEST', { message: 'A native authorization purpose is required.' })
          return `${NATIVE_TOKEN_PREFIX[purpose]}${generateRandomString(32)}`
        },
      }),
      lastLoginMethod({ customResolveMethod: ctx => loginMethodForPath(ctx.path, ctx.body) }),
      jwt({
        // The plugin's default after-hook mints a fresh JWT on every
        // /get-session — reading the jwks row, decrypting the private key and
        // signing — purely to return a `set-auth-jwt` response header. Nothing
        // in this codebase reads that header; MCP and the OAuth provider get
        // their tokens from /api/auth/token and the oauthProvider plugin, which
        // are unaffected. Measured on a tenant-page editor render: 9 jwks reads
        // and 9 signatures for a header no caller consumes.
        disableSettingJwtHeader: true,
        jwks: {
          keyPairConfig: { alg: OAUTH_SIGNING_POLICY.algorithm },
        },
        jwt: {
          // Explicit issuer so oauthProvider's getOAuthServerConfig advertises the
          // same value as authorization_servers in /.well-known/oauth-protected-resource.
          // Without this, oauth-provider falls back to ctx.context.baseURL
          // (https://blawby.com/api/auth) but jwt() signs with options.baseURL
          // (https://blawby.com) — the mismatch causes ChatGPT to reject the connector.
          issuer: authBaseUrl,
        },
      }),
      anonymous({
        generateRandomEmail: () => `anon-${crypto.randomUUID()}@customers.blawby.local`,
        // The anonymous user is deleted by the plugin right after this returns,
        // and every domain FK to it is ON DELETE SET NULL. Everything that
        // identifies the person moves to the real user first, in one batch.
        onLinkAccount: async ({ anonymousUser, newUser }) => {
          const from = anonymousUser.user.id
          const to = newUser.user.id
          if (from === to) return
          await executeBatch(db, (await loadGuestAccounts()).anonymousLinkQueries(from, to, new Date().toISOString()), { operation: 'anonymous-account-link' })
        },
      }),
      oauthProvider({
        loginPage: '/oauth/login',
        consentPage: '/oauth/consent',
        codeExpiresIn: 60 * 60,
        allowPublicClientPrelogin: true,
        // Account selection is driven entirely by an explicit prompt=select_account
        // from the client (handled upstream in the provider before this hook runs).
        // shouldRedirect must stay false here — returning true unconditionally
        // re-forces select_account on every authorize call, including the one
        // fired by "Continue as X" on /oauth/login itself, producing an infinite
        // login <-> authorize redirect loop.
        selectAccount: {
          page: '/oauth/login',
          shouldRedirect: async () => false,
        },
        allowDynamicClientRegistration: false,
        allowUnauthenticatedClientRegistration: false,
        enforcePerClientResources: false,
        scopes: ['openid', 'email', 'offline_access', 'tenant'],
        ...oauthSigningConfig(authBaseUrl),
        // Well-known metadata is served at /api/auth/.well-known/* by the plugin's
        // onRequest hook. Root-level /.well-known/* are covered by Nitro routes.
        silenceWarnings: {
          oauthAuthServerConfig: true,
          openidConfig: true,
        },
      }),
      cimd({
        // Required: @better-auth/cimd hands the network boundary to the
        // application. See server/utils/cimd-metadata-fetch.ts.
        fetchClientMetadataResource: fetchCimdMetadataResource,
      }),
      organization(configuredOrganizationOptions),
      betterAuthStripe({
        stripeClient,
        stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '',
        organization: { enabled: true },
        subscription: {
          enabled: true,
          plans: async () => {
            const billing = await hasRequestState() ? await upgradeBilling.get() : undefined
            return loadStripePlans(billing?.items, billing?.separate)
          },
          requireEmailVerification: true,
          authorizeReference: async ({ user, referenceId, action }, ctx) => {
            const member = await getOrgAdapter(ctx.context, configuredOrganizationOptions).findMemberByOrgId({
              userId: user.id,
              organizationId: referenceId,
            })
            if (!member) return false
            const allowed = await hasPermission({
              organizationId: referenceId,
              role: member.role,
              options: configuredOrganizationOptions,
              permissions: { billing: ['update'] },
            }, ctx)
            if (allowed && action === 'upgrade-subscription') {
              // The plugin computes plan changes from price IDs. Use the
              // same generation as the existing contract throughout upgrade.
              const subscriptions = await ctx.context.adapter.findMany<Subscription>({
                model: 'subscription',
                where: [
                  { field: 'referenceId', value: referenceId },
                  { field: 'status', operator: 'in', value: ['active', 'trialing'] },
                  ...(typeof ctx.body?.subscriptionId === 'string'
                    ? [{ field: 'stripeSubscriptionId', value: ctx.body.subscriptionId }]
                    : []),
                ],
                limit: 2,
              })
              if (subscriptions.length > 1) throw new Error(`Organization ${referenceId} has more than one billed subscription`)
              const stripeSubscriptionId = subscriptions[0]?.stripeSubscriptionId
              const [contract, account] = await Promise.all([
                stripeSubscriptionId ? stripeClient.subscriptions.retrieve(stripeSubscriptionId) : null,
                queryFirst<{ fee_mode: string }>(db, 'SELECT fee_mode FROM stripe_connected_accounts WHERE organization_id=?', [referenceId]),
              ])
              if (contract?.items.has_more) throw new Error('Stripe subscription items are incomplete')
              await upgradeBilling.set({ separate: account?.fee_mode === 'separate', items: contract ? new Set(contract.items.data.map(item => item.price.id)) : undefined })
            }
            return allowed
          },
        },
        // The plugin's own /api/auth/stripe/webhook handlers own the
        // `subscription` table, and Stripe's delivery retries are the retry
        // mechanism. A throw in this signed event hook reaches Stripe.
        onEvent: async (event) => {
          await (await loadStripeGa4()).handleStripeGa4Event(env, db, stripeClient, event)
          if (env.STRIPE_BILLING_METER_MIGRATION === 'true') {
            const { replaceRenewedStripeMeters } = await loadStripeMeterUsage()
            await replaceRenewedStripeMeters(stripeClient, event)
          }
          if (!event.account && event.type === 'invoice.finalized') {
            const { publishFinalizedVolumeRefunds } = await import('~/server/domain/payments/refund-fees')
            await publishFinalizedVolumeRefunds(env, stripeClient, event.data.object)
          }
          if (!event.account && event.type === 'application_fee.refunded') {
            const { recordApplicationFeeReturns } = await import('~/server/domain/payments/refund-fees')
            await recordApplicationFeeReturns(db, stripeClient, event.data.object)
          }
          const { reportBillingUsageForSubscriptionEvent } = await loadBilling()
          const organizationId = await reportBillingUsageForSubscriptionEvent(env, db, event)
          if (organizationId) {
            await publishEvent(env, { type: 'calendar.changed', organization_id: organizationId, booking_id: null })
          }
          const { returnExtrasToDraftsForPlanEnd } = await loadBillingPlanEnd()
          const ended = await returnExtrasToDraftsForPlanEnd(env, d1, event)
          // The plan screens an owner came back to from Stripe read the subscription again, and what its end returned to drafts.
          const changed = organizationId ?? ended
          // The plan also decides what the site's pages offer.
          if (changed) await purgePublicResourceCacheNow(env, changed)
          await (await loadPaymentCosts()).ingestStripeFeeReportEvent(db, stripeClient, env, event)
          const { notifySubscriptionPlanForEvent } = await loadPaymentNotifications()
          await notifySubscriptionPlanForEvent(env, db, event, loadStripePlans)
          if (!event.account && event.type === 'checkout.session.completed') {
            const checkout = event.data.object
            const referenceId = checkout.client_reference_id ?? checkout.metadata?.referenceId
            if (checkout.mode === 'subscription' && checkout.metadata?.subscriptionId && referenceId) {
              await publishEvent(env, { type: 'calendar.changed', organization_id: referenceId, booking_id: null })
              await purgePublicResourceCacheNow(env, referenceId)
            }
          }
        },
      }),
      organizationDeletionCleanupPlugin(env),
      admin({
        ac: platformAdminAccessControl,
        adminRoles: ['admin'],
        defaultRole: 'user',
        roles: platformAdminRoles,
        impersonationSessionDuration: 15 * 60,
      }),
      phoneNumber({
        sendOTP: async ({ phoneNumber: phone, code }) => {
          try {
            await (await loadWhatsapp()).sendWhatsAppOtp(env, phone, code)
          } catch (error) {
            console.error('auth_whatsapp_otp_failed', {
              error: error instanceof Error ? error.message : String(error),
            })
            throw error
          }
        },
        otpLength: ACCOUNT_PHONE_OTP_LENGTH,
        expiresIn: 300,
        phoneNumberValidator: async (phone) => {
          try {
            parsePhoneOrThrow(phone)
            return true
          } catch {
            return false
          }
        },
      }),
      // Instagram Login for professional accounts has no built-in Better Auth
      // provider, so it is a Generic OAuth provider on the same linkSocial path
      // as Google and Facebook. Its code exchange is not the standard one — the
      // grant answers a one-hour token that must be traded for the sixty-day
      // one — so getToken performs both and Better Auth stores the result.
      // Renewing that token is the one step Better Auth cannot perform (see
      // instagramAccessToken in server/utils/instagram.ts).
      genericOAuth({
        config: [{
          providerId: 'instagram',
          clientId: env.INSTAGRAM_APP_ID ?? '',
          clientSecret: env.INSTAGRAM_APP_SECRET,
          authorizationUrl: 'https://www.instagram.com/oauth/authorize',
          scopes: [
            'instagram_business_basic',
            'instagram_business_content_publish',
            'instagram_business_manage_insights',
            'instagram_business_manage_comments',
            'instagram_business_manage_messages',
          ],
          pkce: false,
          disableSignUp: true,
          getToken: async ({ code, redirectURI }) => {
            if (!env.INSTAGRAM_APP_ID || !env.INSTAGRAM_APP_SECRET) throw new Error('Missing Instagram OAuth configuration')
            const grant = await fetch('https://api.instagram.com/oauth/access_token', {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({
                client_id: env.INSTAGRAM_APP_ID,
                client_secret: env.INSTAGRAM_APP_SECRET,
                grant_type: 'authorization_code',
                redirect_uri: redirectURI,
                code,
              }),
            })
            if (!grant.ok) throw new Error(`Instagram token exchange failed: ${(await grant.text()).slice(0, 300)}`)
            // Documented as `{ data: [{ access_token, user_id, permissions }] }`
            // (developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login).
            type Grant = { access_token?: string; permissions?: string | string[] }
            const body = await grant.json() as Grant & { data?: Grant[] }
            const shortLived = body.data?.[0] ?? body
            if (!shortLived.access_token) throw new Error('Instagram did not return an access token')

            const exchange = await fetch(`https://graph.instagram.com/access_token?${new URLSearchParams({
              grant_type: 'ig_exchange_token',
              client_secret: env.INSTAGRAM_APP_SECRET,
              access_token: shortLived.access_token,
            })}`)
            if (!exchange.ok) throw new Error(`Instagram long-lived token exchange failed: ${(await exchange.text()).slice(0, 300)}`)
            const longLived = await exchange.json() as { access_token?: string; expires_in?: number }
            if (!longLived.access_token || typeof longLived.expires_in !== 'number') {
              throw new Error('Instagram did not return a long-lived access token and its lifetime')
            }
            const permissions = shortLived.permissions ?? []
            return {
              tokenType: 'bearer',
              accessToken: longLived.access_token,
              accessTokenExpiresAt: new Date(Date.now() + longLived.expires_in * 1000),
              scopes: Array.isArray(permissions) ? permissions : permissions.split(',').filter(Boolean),
            }
          },
          // `id` is the app-scoped id Meta's deauthorize and data-deletion
          // callbacks name, so it is the Better Auth account id; `user_id` is
          // the professional account publishing addresses, which the
          // organization stores with its selection.
          getUserInfo: async (tokens) => {
            const response = await fetch(`https://graph.instagram.com/v23.0/me?${new URLSearchParams({
              fields: 'id,user_id,username',
              access_token: tokens.accessToken ?? '',
            })}`)
            if (!response.ok) throw new Error(`Instagram account lookup failed: ${(await response.text()).slice(0, 300)}`)
            const account = await response.json() as { id?: string; username?: string }
            if (!account.id || !account.username) throw new Error('Instagram did not return the connected account')
            return { id: account.id, name: account.username, email: null, emailVerified: false }
          },
        }],
      }),
    ],
    socialProviders: {
      // The website signs in through Apple's redirect flow as the Services ID,
      // authenticating with a client secret signed by the Sign in with Apple
      // key; Better Auth resolves this config once per instance, well inside
      // the secret's lifetime. Without the key the redirect flow refuses with
      // Better Auth's CLIENT_ID_AND_SECRET_REQUIRED. The native app signs in
      // with the identity token Sign in with Apple hands it, verified against
      // Apple's keys with either id as audience. Apple is not a trusted
      // linking provider: an existing account links it explicitly, and only
      // with a verified email claim.
      apple: async () => ({
        clientId: env.APPLE_SERVICES_ID,
        clientSecret: await appleClientSecret(env, env.APPLE_SERVICES_ID, APPLE_CLIENT_SECRET_MAX_LIFETIME_SECONDS) ?? undefined,
        audience: [env.APPLE_APP_BUNDLE_ID, env.APPLE_SERVICES_ID],
      }),
      // The website signs in through Google's redirect flow as the web client.
      // The iPhone app signs in and links with the ID token Google Sign-In
      // hands it, issued to the iOS client; Better Auth accepts either
      // client as the token's audience and uses the first for redirects.
      google: {
        clientId: [env.GOOGLE_CLIENT_ID, env.GOOGLE_IOS_CLIENT_ID],
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        prompt: 'select_account',
      },
      // Facebook Login for Business: a configuration id carries the Page
      // permissions and yields a system-user token that does not expire, so
      // there is nothing to refresh. It is linked to a Blawby user for Page
      // access, never used to create one.
      facebook: {
        clientId: env.FACEBOOK_APP_ID ?? '',
        clientSecret: env.FACEBOOK_APP_SECRET ?? '',
        configId: env.FACEBOOK_CONFIG_ID,
        // The configuration carries every permission. Meta refuses a scope
        // list beside config_id ("Invalid Scopes"), including Better Auth's
        // default email and public_profile, so none is sent.
        disableDefaultScope: true,
        disableSignUp: true,
      },
      // Linked to a Blawby user to choose where posts go, never used to
      // create one. The `bot` scope adds the Blawby bot, with these
      // permissions, to the server the owner picks on Discord's consent screen.
      discord: {
        clientId: env.DISCORD_CLIENT_ID ?? '',
        clientSecret: env.DISCORD_CLIENT_SECRET ?? '',
        permissions: DISCORD_BOT_PERMISSIONS,
        disableSignUp: true,
      },
    },
    account: {
      // Integration tokens live on these rows; Better Auth encrypts them with
      // BETTER_AUTH_SECRET and reads rows written before this was set as-is.
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        // Facebook, Instagram and Discord are linked only from an authenticated
        // session, for Page and publishing access. Instagram returns no email
        // at all and a business's Facebook or Google account is rarely the
        // address its owner signs in with, so linking may not require one.
        trustedProviders: ['google', 'facebook', 'instagram', 'discord'],
        allowDifferentEmails: true,
      }
    }
  })

  authCache.set(d1, instance)
  return instance
}

/** A link that opens one dashboard page signed in as this request's user, for the browser sheet an app shows it in. */
export async function dashboardAuthorizationUrl(env: CloudflareEnv, requestHeaders: Headers, path: string): Promise<string> {
  const headers = new Headers(requestHeaders)
  headers.set(NATIVE_TOKEN_PURPOSE_HEADER, 'dashboard')
  const { token } = await createAuth(env).api.generateOneTimeToken({ headers })
  const url = new URL('/api/dashboard/web-authorization', env.BETTER_AUTH_URL)
  url.search = new URLSearchParams({ path, token }).toString()
  return url.href
}

export async function findVerifiedAuthUserByPhone(
  env: CloudflareEnv,
  phoneNumber: string,
): Promise<{ id: string; phoneNumber: string; phoneNumberVerified: boolean } | null> {
  const context = await createAuth(env).$context
  return await context.adapter.findOne({
    model: 'user',
    where: [
      { field: 'phoneNumber', value: phoneNumber },
      { field: 'phoneNumberVerified', value: true },
    ],
  })
}

export type AuthUserIdentity = Pick<ReturnType<typeof createAuth>['$Infer']['Session']['user'], 'id' | 'name' | 'image'>

// content_documents stores author_id as a plain
// reference — that's fine, it's just a foreign-looking string, not a query.
// The name/image shown next to an author is Better Auth's data, so it must be
// read through Better Auth's own adapter (findMany, batched by id) rather than
// a raw SQL join against the user table.
export async function findAuthUsersByIds(env: CloudflareEnv, userIds: Array<string | null | undefined>): Promise<Map<string, AuthUserIdentity>> {
  const uniqueIds = Array.from(new Set(userIds.filter((id): id is string => Boolean(id))))
  if (uniqueIds.length === 0) return new Map()

  const context = await createAuth(env).$context
  const rows = await context.adapter.findMany<AuthUserIdentity>({
    model: 'user',
    where: [{ field: 'id', operator: 'in', value: uniqueIds }],
    select: ['id', 'name', 'image'],
    limit: uniqueIds.length,
  })
  return new Map(rows.map(row => [row.id, row]))
}

/**
 * A Better Auth linked account, as an integration refers to it: the row an
 * organization names by `account_id`, the user it belongs to, and the scopes
 * Better Auth recorded across every link of it.
 */
type LinkedAccount = Pick<Account, 'id' | 'userId' | 'providerId' | 'accountId' | 'scope' | 'accessTokenExpiresAt'>

/** Reads a linked account through Better Auth's adapter. Null when it has been unlinked. */
export async function readLinkedAccount(env: CloudflareEnv, accountId: string): Promise<LinkedAccount | null> {
  const context = await createAuth(env).$context
  return context.adapter.findOne<LinkedAccount>({
    model: 'account',
    where: [{ field: 'id', value: accountId }],
    select: ['id', 'userId', 'providerId', 'accountId', 'scope', 'accessTokenExpiresAt'],
  })
}

/**
 * A usable access token for a linked account, refreshed by Better Auth when
 * it has expired.
 *
 * Called without request headers and with the account's own user: an
 * organization acts through the account it selected, which may have been
 * linked by another of its administrators, and Better Auth resolves a
 * session's user ahead of the one named here.
 */
export async function linkedAccountAccessToken(
  env: CloudflareEnv,
  accountId: string,
): Promise<{ accessToken: string; accessTokenExpiresAt: Date | undefined }> {
  const account = await readLinkedAccount(env, accountId)
  if (!account) throw new Error('The account this integration was connected through is no longer linked. Connect it again.')
  let token
  try {
    token = await createAuth(env).api.getAccessToken({ body: { accountId, userId: account.userId } })
  } catch (error) {
    if (!isAPIError(error)) throw error
    // Better Auth's status is a name (BAD_REQUEST); Nitro needs its numeric statusCode.
    throw new HTTPError({
      statusCode: error.statusCode,
      message: error.body?.code ? `${error.body.code}: ${error.message}` : error.message,
      data: error.body,
      cause: error,
    })
  }
  if (!token.accessToken) throw new Error(`Better Auth returned no access token for the linked ${account.providerId} account.`)
  if (account.providerId === 'google' && account.accessTokenExpiresAt && token.accessTokenExpiresAt
    && new Date(token.accessTokenExpiresAt).getTime() > new Date(account.accessTokenExpiresAt).getTime()) {
    recordRequestExternalCall(env.DB, 'better_auth_google_refresh')
  }
  return { accessToken: token.accessToken, accessTokenExpiresAt: token.accessTokenExpiresAt }
}

/**
 * The linked account an organization may be connected through: one the
 * caller linked themselves, or the one the organization already uses. Another
 * member's account is never selectable by naming its id, and an account that
 * was not granted what the integration needs is refused rather than failing
 * later at the provider.
 */
export async function requireIntegrationAccount(
  env: CloudflareEnv,
  accountId: string,
  expected: { userId: string; currentAccountId: string | null | undefined; providerId: string; scopes: readonly string[]; locale?: string },
): Promise<LinkedAccount> {
  const account = await readLinkedAccount(env, accountId)
  if (!account || account.providerId !== expected.providerId
    || (account.userId !== expected.userId && account.id !== expected.currentAccountId)) {
    throw new HTTPError({ statusCode: 404, message: platformText(expected.locale ?? 'en', 'cms.insights_account_not_linked') })
  }
  const missing = expected.scopes.filter(scope => !account.scope?.split(',').some(granted => granted.trim() === scope))
  if (missing.length) {
    throw new HTTPError({ statusCode: 403, message: platformText(expected.locale ?? 'en', 'cms.insights_account_scopes_missing', { scopes: missing.join(', ') }) })
  }
  return account
}

export async function getAuthSession(
  event: H3Event,
  env: CloudflareEnv,
  options: { document?: DashboardAuthRead; authoritative?: boolean } = {},
): Promise<Awaited<ReturnType<ReturnType<typeof createAuth>['api']['getSession']>>> {
  const headers = event.req.headers
  const query = options.authoritative ? { disableCookieCache: true } : undefined
  const read = async (auth: ReturnType<typeof createAuth>) => {
    // Better Auth refreshes the session cookie cache past its maxAge; its Set-Cookie rides on every response that read the session.
    const getSession = () => auth.api.getSession({ headers, query, returnHeaders: true })
    const document = options.document
    const result = await (document ? dashboardAuthRead.run({ document, db: env.DB }, getSession) : getSession())
    for (const cookie of result.headers.getSetCookie()) event.res.headers.append('set-cookie', cookie)
    return result.response
  }
  if (!isTracingTranscript(event)) return read(createAuth(env))

  const auth = await timeTranscriptPhase(event, 'auth_init', async () => {
    const instance = createAuth(env)
    await instance.$context
    return instance
  })
  return timeTranscriptPhase(event, 'auth_session', () => read(auth))
}

/**
 * The Better Auth user a public durable interaction belongs to.
 *
 * A request with a session keeps that user, anonymous or not. A request with
 * none gets a new anonymous Better Auth user, and the session cookie Better Auth
 * issues for it is forwarded on this response so the next interaction from the
 * same browser reuses it. Call it only once the write is about to happen: a page
 * view or a rejected submission must not mint an identity.
 */
export async function ensureInteractionUser(event: H3Event, env: CloudflareEnv): Promise<{ id: string; email: string; name: string; isAnonymous?: boolean | null }> {
  const session = await getAuthSession(event, env)
  if (session?.user) return session.user
  const auth = createAuth(env)
  const { headers, response } = await auth.api.signInAnonymous({
    headers: event.req.headers,
    returnHeaders: true,
  })
  if (!response?.user?.id) throw new Error('Better Auth did not return an anonymous user')
  for (const cookie of headers.getSetCookie()) {
    event.res.headers.append('set-cookie', cookie)
  }
  return { ...response.user, isAnonymous: true }
}

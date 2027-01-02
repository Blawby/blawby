import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { type TestContext } from 'node:test'
import { hashPassword } from 'better-auth/crypto'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { createTenantPage } from '../../server/utils/content/pages.ts'
import { createStay, recordStayPayment, setStayNights, updateStay } from '../../server/domain/stays.ts'
import { readGuestMessageBooking, renderGuestMessage } from '../../server/domain/guest-message-variables.ts'
import { readWorkspaceInbox } from '../../server/domain/guest-threads/repository.ts'
import { inboxFilterKind } from '../../server/utils/dashboard-guest-threads.ts'
import { PLATFORM_LOCALES } from '../../shared/platform-locales.ts'
import { addLocalDays } from '../../shared/calendar-date.ts'
import { formatCalendarDate, formatCalendarRange, localDateAt } from '../../utils/timezone.ts'
import { checkoutPaid } from '../../shared/stripe-ga4.ts'
import { resolveDashboardRoute } from '../../shared/dashboard-route.ts'
import { todayScreenResponseSchema } from '../../shared/today-screen.ts'
import accountScreenRoute from '../../server/api/account/screen.get.ts'
import calendarRoute from '../../server/api/dashboard/bookings/calendar.get.ts'
import bookingSearchRoute from '../../server/api/dashboard/bookings/search.get.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import connectRoute from '../../server/api/dashboard/connect/index.get.ts'
import connectRefreshRoute from '../../server/api/dashboard/connect/refresh.get.ts'
import connectStartRoute from '../../server/api/dashboard/connect/index.post.ts'
import insightsRoute from '../../server/api/dashboard/insights/[section]/[page].get.ts'
import membersRoute from '../../server/api/dashboard/members.get.ts'
import membershipRoute from '../../server/api/dashboard/memberships/[subscription_id]/index.get.ts'
import templateRoute from '../../server/api/dashboard/message-templates/[template_id].get.ts'
import templateSaveRoute from '../../server/api/dashboard/message-templates/[template_id].put.ts'
import templatesRoute from '../../server/api/dashboard/message-templates/index.get.ts'
import templateCreateRoute from '../../server/api/dashboard/message-templates/index.post.ts'
import templateOfferingsRoute from '../../server/api/dashboard/message-templates/offerings.get.ts'
import messagesRoute from '../../server/api/messages/index.get.ts'
import conversationRoute from '../../server/api/messages/[conversation_id].get.ts'
import archiveRoute from '../../server/api/messages/[conversation_id]/archive.post.ts'
import conversationScreenRoute from '../../server/api/messages/[conversation_id]/screen.get.ts'
import helpContactRoute from '../../server/api/public/help/contact.post.ts'
import activeDraftRoute from '../../server/api/dashboard/onboarding/drafts/active.get.ts'
import saveDraftRoute from '../../server/api/dashboard/onboarding/drafts/active.post.ts'
import onboardingAddressRoute from '../../server/api/dashboard/onboarding/address.get.ts'
import onboardingFlowRoute from '../../server/api/dashboard/onboarding/flow.post.ts'
import onboardingStepRoute from '../../server/api/dashboard/onboarding/step.post.ts'
import paymentsRoute from '../../server/api/dashboard/payments/index.get.ts'
import menuRoute from '../../server/api/dashboard/menu.get.ts'
import dashboardSearchRoute from '../../server/api/dashboard/search.get.ts'
import settingsRoute from '../../server/api/dashboard/settings.get.ts'
import homePatchRoute from '../../server/api/dashboard/stay-homes/[product_id].patch.ts'
import homesRoute from '../../server/api/dashboard/stay-homes/index.get.ts'
import migrationRoute from '../../server/api/dashboard/stays/migration/index.get.ts'
import migrationImportRoute from '../../server/api/dashboard/stays/migration/import.post.ts'
import migrationPreviewRoute from '../../server/api/dashboard/stays/migration/preview.post.ts'
import migrationVerifyRoute from '../../server/api/dashboard/stays/migration/verify.post.ts'
import todayRoute from '../../server/api/dashboard/today.get.ts'
import webAuthorizationRoute from '../../server/api/dashboard/web-authorization.ts'
import postLoginRoute from '../../server/api/post-login.get.ts'
import productRoute from '../../server/api/editor/organizations/[organization_id]/products/[product_id].get.ts'
import productSaveRoute from '../../server/api/editor/organizations/[organization_id]/products/[product_id].patch.ts'
import discordRoute from '../../server/api/organizations/[organization_id]/integrations/discord/channels.get.ts'
import facebookRoute from '../../server/api/organizations/[organization_id]/integrations/facebook/pages.get.ts'
import googleAdsSelectRoute from '../../server/api/organizations/[organization_id]/integrations/google-ads/select.post.ts'
import googleAdsRoute from '../../server/api/organizations/[organization_id]/integrations/google-ads/accounts.get.ts'
import metaAdsRoute from '../../server/api/organizations/[organization_id]/integrations/meta-ads/accounts.get.ts'
import analyticsRoute from '../../server/api/organizations/[organization_id]/integrations/google-analytics/properties.get.ts'
import sitesRoute from '../../server/api/organizations/[organization_id]/integrations/google-search-console/sites.get.ts'
import youtubeRoute from '../../server/api/organizations/[organization_id]/integrations/youtube/channels.get.ts'
import taskRoute from '../../server/api/organizations/[organization_id]/tasks/[task_id]/index.get.ts'
import taskFormRoute from '../../server/api/organizations/[organization_id]/tasks/form.get.ts'
import taskCreateRoute from '../../server/api/organizations/[organization_id]/tasks/index.post.ts'
import appVersion from '../../server/middleware/00.app-version.ts'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import { bindDatabaseEvents } from '../../server/db/index.ts'
import { createProduct, updateProduct } from '../../server/utils/product-management.ts'
import { INTEGRATION_SCOPES } from '../../shared/organization-settings.ts'
import { captureEvents } from './support/events.ts'
import { loadOrganizationSocialCardRefresh } from '../../server/utils/social-card.ts'
import { applySchema } from './support/schema.ts'

/**
 * What the released iPhone app (contract/1.9.6-74) asks for, answered with the fields its Swift models require. Providers are replaced at their
 * HTTP boundary.
 */
const ORG = 'inn'
const OWNER = 'released-owner'
const PASSWORD = 'released-apps-proof-password'
const NOW = '2026-11-05T12:00:00.000Z'
const json = (value: unknown, status = 200) => Response.json(value, { status })

const providers: Record<string, unknown> = {
  'analyticsadmin.googleapis.com/v1beta/accountSummaries': { accountSummaries: [{ account: 'accounts/1', displayName: 'Inn', propertySummaries: [{ property: 'properties/77', displayName: 'Inn website' }] }] },
  'www.googleapis.com/webmasters/v3/sites': { siteEntry: [{ siteUrl: 'sc-domain:other.example', permissionLevel: 'siteOwner' }] },
  'youtube.googleapis.com/youtube/v3/channels': { items: [{ id: 'UC1', snippet: { title: 'Inn channel', customUrl: '@inn', thumbnails: { default: { url: 'https://yt.example/inn.jpg' } } } }] },
  'googleads.googleapis.com/v25/customers:listAccessibleCustomers': { resourceNames: ['customers/1234567890'] },
  'googleads.googleapis.com/v25/customers/1234567890/googleAds:search': { results: [{ customer: { id: '1234567890', descriptiveName: 'Inn ads', currencyCode: 'USD', timeZone: 'America/Denver', manager: false } }] },
  'graph.facebook.com/v25.0/debug_token': { data: { is_valid: true, scopes: ['ads_read'], granular_scopes: [{ scope: 'ads_read', target_ids: ['55'] }] } },
  'graph.facebook.com/v25.0/': { act_55: { id: 'act_55', account_id: '55', name: 'Inn social ads', currency: 'USD', timezone_name: 'America/Denver', account_status: 1 } },
  'graph.facebook.com/v25.0/me/assigned_pages': { data: [{ id: 'page-1', name: 'Inn page', access_token: 'page-token', picture: { data: { url: 'https://fb.example/inn.jpg' } } }] },
  'places.googleapis.com/v1/places/corner-cafe': { id: 'corner-cafe', displayName: { text: 'The Corner Café' }, internationalPhoneNumber: '+1 303-555-0142', websiteUri: 'https://corner.example/', rating: 4.6, userRatingCount: 31, timeZone: { id: 'America/Denver' } },
  'discord.com/api/v10/users/@me/guilds': [{ id: '900', name: 'Inn server', icon: null, owner: true }],
  'discord.com/api/v10/guilds/900/channels': [{ id: '901', guild_id: '900', name: 'news', type: 0 }],
  'api.stripe.com/v1/subscriptions/sub_member': { id: 'sub_member', object: 'subscription', status: 'active', cancel_at_period_end: false, cancel_at: null, start_date: 1_793_000_000, ended_at: null, metadata: { blawby_guest_name: 'Sam Guest', blawby_guest_email: 'sam@proof.example' },
    items: { data: [{ current_period_end: 1_795_600_000, price: { currency: 'usd', unit_amount: 4_000, recurring: { interval: 'month', interval_count: 1 } } }] } },
}

async function boot(t: TestContext) {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'released-apps-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'released-apps-proof', exportName: 'Hub' } },
  } }] })
  t.after(() => runtime.dispose())
  const db = await runtime.getD1Database('DB')
  const queue = captureEvents()
  const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: queue.binding, BETTER_AUTH_SECRET: 'released-apps-proof-secret-long-enough', BETTER_AUTH_URL: 'https://proof.example',
    STRIPE_SECRET_KEY: 'sk_test_released_apps', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', NUXT_PUBLIC_FREE_ORGANIZATION_DOMAIN: 'proof.example', NUXT_PUBLIC_HELP_URL: 'https://proof.example/help',
    PREVIEW_SECRET: 'released-apps-preview-secret', DISCORD_BOT_TOKEN: 'discord-proof-bot', GOOGLE_PLACES_API_KEY: 'places-proof-key', FACEBOOK_APP_ID: 'facebook-proof-app', FACEBOOK_APP_SECRET: 'facebook-proof-secret', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'released-apps-proof-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', ZARAZ_ANALYTICS: 'absent' } as CloudflareEnv
  await applySchema(db)
  const run = (sql: string, ...params: unknown[]) => db.prepare(sql).bind(...params).run()
  await run("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Owner', 'owner@proof.example', 1, 0, 0)", OWNER)
  await run("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('owner-account', ?, 'credential', ?, ?, 0, 0)", OWNER, OWNER, await hashPassword(PASSWORD))
  const scopes = [INTEGRATION_SCOPES['google-analytics'], INTEGRATION_SCOPES['google-search-console'], INTEGRATION_SCOPES.youtube, INTEGRATION_SCOPES['google-ads']].flat()
  await run("INSERT INTO account (id, accountId, providerId, userId, accessToken, accessTokenExpiresAt, scope, createdAt, updatedAt) VALUES ('google-account', 'google-subject', 'google', ?, 'google-token', ?, ?, 0, 0)",
    OWNER, Math.floor(Date.now() / 1000) + 3600, scopes.join(','))
  for (const [provider, scope] of [['facebook', ''], ['discord', 'guilds']]) await run("INSERT INTO account (id, accountId, providerId, userId, accessToken, accessTokenExpiresAt, scope, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)",
    `${provider}-account`, `${provider}-subject`, provider, OWNER, `${provider}-token`, Math.floor(Date.now() / 1000) + 3600, scope)
  await run(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
    VALUES (?, 'Inn', ?, ?, '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', ?, 'America/Denver')`, ORG, ORG, ORG, NOW)
  await run("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('inn-en', ?, 'en', 1, 'published')", ORG)
  await run("INSERT INTO organization_domains (id, organization_id, domain, type, role, status) VALUES ('inn-domain', ?, 'inn.example', 'custom', 'canonical', 'active')", ORG)
  await run("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-owner', ?, ?, 'owner', 0)", ORG, OWNER)
  await run("INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at) VALUES ('cabin', ?, 'cabin', 'Cabin', 'active', 'America/Denver', ?, ?)", ORG, NOW, NOW)
  const signed = await createAuth(env).api.signInEmail({ body: { email: 'owner@proof.example', password: PASSWORD }, asResponse: true })
  assert.equal(signed.status, 200)
  const token = signed.headers.get('set-auth-token')
  const browserCookie = signed.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const original = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const key = url.host + url.pathname
    if (key in providers) return json(providers[key])
    if (/googleapis\.com$|stripe\.com$|facebook\.com$|discord\.com$|resend\.com$/.test(url.host)) throw new Error(`Unexpected provider request ${url.href}`)
    return original(input, init)
  })
  const app = new H3()
  app.use(appVersion)
  app.get('/api/post-login', postLoginRoute)
  app.get('/api/account/screen', accountScreenRoute)
  app.get('/api/dashboard/bookings/calendar', calendarRoute)
  app.get('/api/dashboard/bookings/search', bookingSearchRoute)
  app.get('/api/dashboard/catalog', catalogRoute)
  app.get('/api/dashboard/connect', connectRoute)
  app.post('/api/dashboard/connect', connectStartRoute)
  app.get('/api/dashboard/connect/refresh', connectRefreshRoute)
  app.get('/api/dashboard/insights/:section/:page', insightsRoute)
  app.get('/api/dashboard/members', membersRoute)
  app.get('/api/dashboard/memberships/:subscription_id', membershipRoute)
  app.get('/api/dashboard/menu', menuRoute)
  app.get('/api/dashboard/search', dashboardSearchRoute)
  app.get('/api/dashboard/message-templates', templatesRoute)
  app.post('/api/dashboard/message-templates', templateCreateRoute)
  app.get('/api/dashboard/message-templates/offerings', templateOfferingsRoute)
  app.get('/api/dashboard/message-templates/:template_id', templateRoute)
  app.put('/api/dashboard/message-templates/:template_id', templateSaveRoute)
  app.get('/api/dashboard/onboarding/drafts/active', activeDraftRoute)
  app.post('/api/dashboard/onboarding/drafts/active', saveDraftRoute)
  app.post('/api/dashboard/onboarding/flow', onboardingFlowRoute)
  app.post('/api/dashboard/onboarding/step', onboardingStepRoute)
  app.get('/api/dashboard/onboarding/address', onboardingAddressRoute)
  app.get('/api/dashboard/payments', paymentsRoute)
  app.get('/api/dashboard/settings', settingsRoute)
  app.get('/api/dashboard/stay-homes', homesRoute)
  app.patch('/api/dashboard/stay-homes/:product_id', homePatchRoute)
  app.get('/api/dashboard/stays/migration', migrationRoute)
  app.post('/api/dashboard/stays/migration/preview', migrationPreviewRoute)
  app.post('/api/dashboard/stays/migration/import', migrationImportRoute)
  app.post('/api/dashboard/stays/migration/verify', migrationVerifyRoute)
  app.get('/api/dashboard/today', todayRoute)
  app.get('/api/dashboard/web-authorization', webAuthorizationRoute)
  app.get('/api/editor/organizations/:organization_id/products/:product_id', productRoute)
  app.patch('/api/editor/organizations/:organization_id/products/:product_id', productSaveRoute)
  app.get('/api/messages', messagesRoute)
  app.get('/api/messages/:conversation_id', conversationRoute)
  app.get('/api/messages/:conversation_id/screen', conversationScreenRoute)
  app.post('/api/messages/:conversation_id/archive', archiveRoute)
  app.post('/api/public/help/contact', helpContactRoute)
  app.get('/api/organizations/:organization_id/integrations/discord/channels', discordRoute)
  app.get('/api/organizations/:organization_id/integrations/facebook/pages', facebookRoute)
  app.get('/api/organizations/:organization_id/integrations/google-ads/accounts', googleAdsRoute)
  app.post('/api/organizations/:organization_id/integrations/google-ads/select', googleAdsSelectRoute)
  app.get('/api/organizations/:organization_id/integrations/meta-ads/accounts', metaAdsRoute)
  app.get('/api/organizations/:organization_id/integrations/google-analytics/properties', analyticsRoute)
  app.get('/api/organizations/:organization_id/integrations/google-search-console/sites', sitesRoute)
  app.get('/api/organizations/:organization_id/integrations/youtube/channels', youtubeRoute)
  app.get('/api/organizations/:organization_id/tasks/form', taskFormRoute)
  app.post('/api/organizations/:organization_id/tasks', taskCreateRoute)
  app.get('/api/organizations/:organization_id/tasks/:task_id', taskRoute)
  const send = async (method: string, path: string, headers: Record<string, string>, body?: unknown) => await app.request(Object.assign(new Request(new URL(path, 'https://proof.example'), { method, headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { runtime: { name: 'cloudflare', cloudflare: { env } }, waitUntil: () => {} }))
  /** A request as the released app sends it, a bearer token and its version, which names no platform; the dashboard names no version. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each response is asserted field by field
  const call = async (method: string, path: string, body?: unknown, status = 200, from: 'app' | 'dashboard' = 'app', language = 'en'): Promise<any> => {
    const response = await send(method, path, { authorization: `Bearer ${token}`, 'accept-language': language, ...(from === 'app' ? { 'x-blawby-app-version': '1.9.6 (74)' } : {}) }, body)
    assert.equal(response.status, status, `${method} ${path}: ${await response.clone().text()}`)
    return await response.json()
  }
  const home = (name: string) => createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: { kind: 'stay', name, variants: [{ name, prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
    stay: { location_id: 'cabin', check_in_time: '16:00', check_out_time: '11:00', max_guests: 4, min_nights: 2, assigned_member_id: 'm-owner' } } })
  return { db, env, queue, run, call, send, home, browserCookie }
}

test('Swift ChoicesRead: a linked Google account’s properties, sites and channels', { timeout: 120_000 }, async (t) => {
  const { call } = await boot(t)
  const integrations = `/api/organizations/${ORG}/integrations`
  const none = await call('GET', `${integrations}/google-analytics/properties`)
  assert.deepEqual(none, { success: true, account_id: null, revision: null, properties: [], error: null })
  const analytics = await call('GET', `${integrations}/google-analytics/properties?account_id=google-account`)
  assert.deepEqual(analytics.properties, [{ account_name: 'Inn', property_id: '77', property_name: 'Inn website' }])
  assert.equal(analytics.account_id, 'google-account')
  const sites = await call('GET', `${integrations}/google-search-console/sites?account_id=google-account`)
  assert.equal(sites.site_url, 'https://inn.example/')
  assert.deepEqual(sites.properties, [{ site_url: 'sc-domain:other.example', permission_level: 'siteOwner' }])
  const youtube = await call('GET', `${integrations}/youtube/channels?account_id=google-account`)
  assert.deepEqual(youtube.choices, [{ id: 'UC1', name: 'Inn channel', handle: '@inn', image: 'https://yt.example/inn.jpg' }])
  const ads = await call('GET', `${integrations}/google-ads/accounts?account_id=google-account`)
  assert.partialDeepStrictEqual(ads.accounts, [{ customerId: '1234567890', formatted_customer_id: '123-456-7890', descriptiveName: 'Inn ads', is_manager: false }])
  const social = await call('GET', `${integrations}/meta-ads/accounts?account_id=facebook-account`)
  assert.partialDeepStrictEqual(social.accounts, [{ id: 'act_55', account_id: '55', name: 'Inn social ads', currency: 'USD' }])
  const pages = await call('GET', `${integrations}/facebook/pages?account_id=facebook-account`)
  assert.deepEqual(pages.choices, [{ id: 'page-1', name: 'Inn page', image: 'https://fb.example/inn.jpg' }])
  assert.doesNotMatch(JSON.stringify(pages), /page-token/)
  const discord = await call('GET', `${integrations}/discord/channels?account_id=discord-account`)
  assert.deepEqual(discord.choices, [{ id: '901', name: 'news', server: 'Inn server', image: null }])
})

test('Kotlin PurchasedMembership: one member’s terms, state and recorded payments', { timeout: 120_000 }, async (t) => {
  const { call, run } = await boot(t)
  await run(`INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, currency, amount, captured_amount, price_snapshot_json, created_at, updated_at)
    VALUES ('member-payment', ?, 'acct_inn', 0, 'membership', 'sub_member', 'USD', 4000, 4000, ?, ?, ?)`, ORG,
    JSON.stringify({ title: 'Swim club', quantity: 1, price: { currency: 'USD', unit_amount: 4_000 }, membership: { member_name: 'Sam Guest', period_start: NOW, period_end: '2026-12-05T12:00:00.000Z' } }), NOW, NOW)
  const { membership } = await call('GET', `/api/dashboard/memberships/sub_member?org=${ORG}`)
  assert.partialDeepStrictEqual(membership, { id: 'sub_member', organization_id: ORG, title: 'Swim club', state: 'active', currency: 'USD', ended_at: null, payments: [{ id: 'member-payment', amount: 4_000, created_at: NOW }] })
  assert.ok(membership.terms && membership.current_period_end)
  await call('GET', `/api/dashboard/memberships/sub_other?org=${ORG}`, undefined, 404)
})

test('Swift WebsiteOnboardingPlan: website setup’s first screen and its next questions', { timeout: 120_000 }, async (t) => {
  const { call, db, env, run, queue } = await boot(t)
  const check = (flow: { steps: Array<Record<string, unknown>>; [key: string]: unknown }) => {
    for (const step of flow.steps) for (const key of ['id', 'title', 'fields', 'nextLabel', 'canAdvance']) assert.ok(step[key] !== undefined, `steps.${String(step.id)}.${key}`)
    for (const key of ['resumeStep', 'canSave', 'canFinish', 'exitLabel', 'backLabel']) assert.ok(flow[key] !== undefined, key)
    for (const key of ['businessTypes', 'languages', 'countries', 'currencies', 'timezones']) assert.ok((flow[key] as unknown[]).length, key)
    assert.deepEqual(Object.keys(flow.businessLookup as object).sort(), ['importLabel', 'manualLabel', 'searchPlaceholder'])
    assert.deepEqual(Object.keys(flow.neutralWebsiteExample as object).sort(), ['image', 'name'])
  }
  const first = await call('GET', '/api/dashboard/onboarding/drafts/active?view=screen')
  assert.equal(first.draft, null)
  assert.equal(first.resume_action, null)
  assert.equal(first.flow.resumeStep, 'type')
  check(first.flow)
  const answers = { vertical: 'restaurant', source: 'manual', placeId: null, name: 'Corner cafe', savedSubdomain: null, sourceLocale: null, country: '', streetAddress: '', addressLine2: '', city: '', region: '', postalCode: '', timezone: '', timezoneStepVisited: false, currency: null, confirmationMode: null }
  const next = await call('POST', '/api/dashboard/onboarding/flow', answers)
  check(next)
  assert.equal(next.steps.find((step: { id: string }) => step.id === 'business').canAdvance, true)
  assert.deepEqual(next.steps.find((step: { id: string }) => step.id === 'business').fields.map((field: { key: string }) => field.key), ['name'])
  // A released app never asks for an address: a name another website has, or one with no Latin letters, still moves on and saves the next free one.
  for (const [name, address] of [['Inn', 'inn-2'], ['ร้านมุม', 'website'], ['Account', 'account-2'], ['Billing', 'billing-2']]) {
    const flow = await call('POST', '/api/dashboard/onboarding/flow', { ...answers, name })
    const business = flow.steps.find((step: { id: string }) => step.id === 'business')
    assert.equal(business.canAdvance, true)
    assert.deepEqual(business.fields.map((field: { key: string }) => field.key), ['name'])
    assert.equal(flow.subdomain_validation, 'available')
    assert.deepEqual(await call('GET', `/api/dashboard/onboarding/address?${new URLSearchParams({ name: name! })}`, undefined, 200, 'dashboard'), { address: `${address}.proof.example` })
  }
  // An address the owner typed is still refused when another website has it.
  const typed = await call('POST', '/api/dashboard/onboarding/flow', { ...answers, subdomain: 'inn' })
  assert.equal(typed.subdomain_validation, 'taken')
  assert.equal(typed.subdomainError, 'That website address is taken. Choose another.')
  assert.equal(typed.steps.find((step: { id: string }) => step.id === 'business').canAdvance, false)
  // A business chosen in the web's address search brings its phone and website from Google Maps under the name the owner typed; a plain address chosen after it leaves none of them.
  const leave = async (place_id: string) => {
    const saved = (await call('GET', '/api/dashboard/onboarding/drafts/active')).draft
    await call('POST', '/api/dashboard/onboarding/step', { step: 'location', action: 'exit', ...(saved ? { draft_id: saved.draft_id, revision: saved.updated_at } : {}),
      answers: { vertical: 'restaurant', name: 'Corner cafe', place_id, country: 'US', street_address: '1 Main St', address_line_2: '', city: 'Denver', region: 'CO', postal_code: '80202', timezone: 'America/Denver', source_locale: '', currency: '', confirmation_mode: '' } }, 200, 'dashboard')
    return (await call('GET', '/api/dashboard/onboarding/drafts/active')).draft
  }
  assert.partialDeepStrictEqual(await leave('corner-cafe'), { name: 'Corner cafe', source_type: 'google_places', google_place_id: 'corner-cafe', details: { phone: '+13035550142', website_url: 'https://corner.example/', street_address: '1 Main St' } })
  assert.partialDeepStrictEqual(await leave(''), { name: 'Corner cafe', source_type: 'manual', google_place_id: null, details: { phone: null, website_url: null, street_address: '1 Main St' } })
  // An address an app changes without naming a neighbourhood leaves the old one behind.
  const neighbourhood = async (details: Record<string, string>) => {
    const saved = (await call('GET', '/api/dashboard/onboarding/drafts/active')).draft
    await call('POST', '/api/dashboard/onboarding/drafts/active', { draft_id: saved.draft_id, updated_at: saved.updated_at, partial: true, paused_step: 'location', details })
    return (await call('GET', '/api/dashboard/onboarding/drafts/active')).draft.details.sublocality
  }
  assert.equal(await neighbourhood({ sublocality: 'Ao Nang' }), 'Ao Nang')
  assert.equal(await neighbourhood({ city: 'Denver' }), 'Ao Nang')
  assert.equal(await neighbourhood({ city: 'Boulder' }), null)
  // Another owner takes the address between the draft's save and the website's creation, and the welcome email and conversion have no Blawby organization to go through: the business is created once, on the next free address, and what follows it is the queue's to deliver again.
  await run(`CREATE TRIGGER claimed AFTER UPDATE OF subdomain_candidate ON onboarding_drafts WHEN new.subdomain_candidate = 'corner-cafe' AND NOT EXISTS (SELECT 1 FROM organization WHERE slug = 'corner-cafe')
    BEGIN INSERT INTO organization (id, name, slug, default_currency, timezone) VALUES ('claimant', 'Corner cafe', 'corner-cafe', 'USD', 'UTC'); END`)
  const saved = (await call('GET', '/api/dashboard/onboarding/drafts/active')).draft
  const finish = () => call('POST', '/api/dashboard/onboarding/step', { step: 'currency', draft_id: saved.draft_id, revision: saved.updated_at,
    answers: { vertical: 'restaurant', name: 'Corner cafe', place_id: '', country: 'US', street_address: '1 Main St', address_line_2: '', city: 'Denver', region: 'CO', postal_code: '80202', timezone: 'America/Denver', source_locale: 'en', currency: 'USD', confirmation_mode: '' } }, 200, 'dashboard')
  const finished = await finish()
  assert.match(finished.to, /^\/dashboard\/corner-cafe-2\//)
  const created = await db.prepare("SELECT id, slug, subdomain, onboarding_status FROM organization WHERE name = 'Corner cafe' AND id <> 'claimant'").all()
  assert.deepEqual(created.results, [{ id: finished.organization_id, slug: 'corner-cafe-2', subdomain: 'corner-cafe-2', onboarding_status: 'active' }])
  await assert.rejects(queue.runNext(env, 'business.created'), /No active organization runs the platform site/)
  assert.partialDeepStrictEqual(await loadOrganizationSocialCardRefresh(db, finished.organization_id), { status: 'pending' })
  // The website has a picture to draw, and nothing here can store a card: the delivery is over, and the refresh stays failed, which keeps the owner's retry.
  await run("INSERT INTO media_assets (id, organization_id, kind, provider, source, public_url) VALUES ('share', ?, 'image', 'cloudflare_images', 'uploaded', 'https://media.proof.example/share.png')", finished.organization_id)
  await run("INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id) VALUES ('share', ?1, 'organization', ?1, 'social_share', 'share')", finished.organization_id)
  await queue.drain(env, 'site.cache_changed')
  const refresh = await loadOrganizationSocialCardRefresh(db, finished.organization_id)
  assert.equal(refresh?.status, 'failed')
  assert.match(refresh.error!, /^business_location\/.+: image storage is unavailable$/)
  // Its answer never arrived: Finish again, or the setup page reopened, opens the same business.
  assert.deepEqual(await finish(), finished)
  const screen = (draft: string) => call('GET', `/api/account/screen?${new URLSearchParams({ path: '/dashboard/account/onboarding', draft })}`, undefined, 200, 'dashboard')
  assert.equal((await screen(saved.draft_id)).redirect_to, '/dashboard/corner-cafe-2')
  assert.equal((await db.prepare("SELECT COUNT(*) AS businesses FROM organization WHERE name = 'Corner cafe' AND id <> 'claimant'").first('businesses')), 1)
  // A setup nobody has saved yet is addressed by the draft its first save makes.
  const address = new URL((await screen('new')).redirect_to, 'https://proof.example').searchParams.get('draft')!
  assert.equal((await screen(address)).commit.base.draft_id, address)
  const answered = { vertical: 'agency', name: '', place_id: '', country: '', street_address: '', address_line_2: '', city: '', region: '', postal_code: '', timezone: '', source_locale: '', currency: '', confirmation_mode: '' }
  for (let count = 0; count < 2; count++) await call('POST', '/api/dashboard/onboarding/step', { step: 'type', action: 'exit', draft_id: address, answers: answered }, 200, 'dashboard')
  assert.equal((await call('GET', '/api/dashboard/onboarding/drafts/active')).draft.draft_id, address)
})

test('a supplied website address is refused when taken, and one made from the name takes the next free one', { timeout: 120_000 }, async (t) => {
  const { call, db } = await boot(t)
  const path = '/api/dashboard/onboarding/drafts/active'
  const answers = { name: 'Inn', vertical: 'restaurant', details: { source_locale: 'en', currency: 'USD', timezone: 'America/Denver', country: 'US' } }
  const businesses = () => db.prepare("SELECT subdomain FROM organization WHERE id <> ? ORDER BY subdomain").bind(ORG).all()
  // `inn` is what the name makes too: it was supplied, so it is not renumbered.
  assert.equal((await call('POST', path, { ...answers, subdomain: 'inn' }, 409)).data.code, 'SUBDOMAIN_TAKEN')
  assert.deepEqual((await businesses()).results, [])
  const { draft } = await call('GET', path)
  assert.equal(draft.subdomain_candidate, 'inn')
  const saved = await call('POST', path, { ...answers, draft_id: draft.draft_id, updated_at: draft.updated_at, subdomain: '' })
  assert.equal(saved.subdomain_candidate, 'inn-2')
  assert.deepEqual((await businesses()).results, [{ subdomain: 'inn-2' }])
  // The unfinished website holds `inn-2` for this draft, so the name still offers it.
  assert.deepEqual(await call('GET', '/api/dashboard/onboarding/address?name=Inn', undefined, 200, 'dashboard'), { address: 'inn-2.proof.example' })
})

test('Swift HostawayMigrationContext, Preview, Receipt and Verification: a reviewed export moves once', { timeout: 120_000 }, async (t) => {
  const { call, home, db } = await boot(t)
  const cabin = await home('Garden studio')
  const path = '/api/dashboard/stays/migration'
  const context = await call('GET', `${path}?org=${ORG}`)
  assert.deepEqual(context, { homes: [{ product_id: cabin.id, name: 'Garden studio', currency: 'USD', timezone: 'America/Denver', channel_connected: false }], recent_import: null })
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
  const csv = ['Id,Listing,Guest,Arrival,Departure,Adults,Total,Currency,Status,Channel,Payment Status', `1,101,Dylan,${day(30)},${day(33)},2,450.00,USD,new,direct,Unpaid`, `2,101,Morgan,${day(40)},${day(42)},1,300.00,USD,cancelled,direct,Unpaid`].join('\n')
  const discovery = { csv, columns: {}, date_format: null, decimal_format: null, homes: {}, overrides: {}, blocks: [], blocks_reviewed: [] }
  const found = await call('POST', `${path}/preview?org=${ORG}`, discovery)
  assert.equal(found.can_import, false)
  assert.equal(found.headers.length, 11)
  assert.equal(found.suggested_columns.payment_status, 'Payment Status')
  const input = { ...discovery, columns: { source_id: 'Id', source_listing: 'Listing', guest_name: 'Guest', check_in_date: 'Arrival', check_out_date: 'Departure', adults: 'Adults', total: 'Total', currency: 'Currency', status: 'Status', channel: 'Channel', payment_status: 'Payment Status' },
    date_format: 'iso', decimal_format: 'dot', homes: { 101: cabin.id }, blocks_reviewed: [cabin.id] }
  const preview = await call('POST', `${path}/preview?org=${ORG}`, input)
  assert.deepEqual(preview.issues, [])
  assert.deepEqual(preview.counts, { ready: 1, existing: 0, skipped: 1, needs_attention: 0 })
  assert.equal(preview.can_import, true)
  assert.deepEqual(preview.rows[0].stay, { source_id: '1', source_listing: '101', product_id: cabin.id, guest_name: 'Dylan', guest_email: null, guest_phone: null, check_in_date: day(30), check_out_date: day(33),
    adults: 2, children: 0, infants: 0, total_minor: 45_000, currency: 'USD', channel: 'direct', channel_booking_id: null, payment_status: 'unpaid', payment: null, notes: null })
  assert.deepEqual(Object.keys(preview.rows[1]).sort(), ['existing_booking_id', 'imported_source', 'issues', 'product_id', 'raw', 'row_number', 'skip_reason', 'source', 'source_id', 'source_listing', 'state', 'stay'])
  const receipt = await call('POST', `${path}/import?org=${ORG}`, { ...input, fingerprint: preview.fingerprint })
  assert.partialDeepStrictEqual(receipt, { fingerprint: preview.fingerprint, imported: 1, existing: 0, skipped: 1, failed: 0, remaining: 0, has_more: false, blocks: [] })
  const stored = await db.prepare('SELECT id, total_minor FROM bookings WHERE organization_id = ?').bind(ORG).all<{ id: string; total_minor: number }>()
  assert.equal(stored.results.length, 1)
  assert.equal(stored.results[0]!.total_minor, 45_000)
  assert.equal(receipt.outcomes[0].booking_id, stored.results[0]!.id)
  const verified = await call('POST', `${path}/verify?org=${ORG}`, { ...input, fingerprint: preview.fingerprint, product_ids: [cabin.id] })
  assert.deepEqual([verified.product_ids, verified.all_product_ids, verified.scope_complete], [[cabin.id], [cabin.id], true])
  assert.deepEqual(Object.keys(verified.homes[0]).sort(), ['checked_dates', 'detail', 'mismatches', 'name', 'product_id', 'state', 'unverified_dates'])
  assert.equal((await call('GET', `${path}?org=${ORG}`)).recent_import.receipt.imported, 1)
})

test('Swift HostawayMigrationPreview: every row the import would refuse is named first, and one move counts once', { timeout: 120_000 }, async (t) => {
  const { call, home, db } = await boot(t)
  const [cabin, loft] = [await home('Garden studio'), await home('Loft')]
  const path = '/api/dashboard/stays/migration'
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(new Date())
  const day = (offset: number) => addLocalDays(today, offset)
  const headers = ['Id', 'Listing', 'Guest', 'Arrival', 'Departure', 'Adults', 'Total', 'Currency', 'Status', 'Channel', 'Payment Status', 'Paid', 'Paid on', 'Method', 'Phone']
  const csv = [headers.join(','),
    `site,101,Dylan,${day(3)},${day(5)},2,450.00,USD,new,Website,Paid,450.00,${day(-1)},cash,`,
    `leaving,101,Morgan,${day(-2)},${today},1,300.00,USD,new,direct,Unpaid,,,,`,
    `phone,101,Robin,${day(7)},${day(9)},1,300.00,USD,new,direct,Unpaid,,,,081 234 5678`,
    ...Array.from({ length: 8 }, (_, index) => `later-${index},101,Sam,${day(20 + index * 3)},${day(22 + index * 3)},1,300.00,USD,new,direct,Unpaid,,,,`),
    `owner,202,,${day(3)},${day(6)},1,0,USD,ownerstay,direct,Unpaid,,,,`].join('\n')
  const input = { csv, columns: { source_id: 'Id', source_listing: 'Listing', guest_name: 'Guest', check_in_date: 'Arrival', check_out_date: 'Departure', adults: 'Adults', total: 'Total', currency: 'Currency', status: 'Status', channel: 'Channel', payment_status: 'Payment Status', paid_amount: 'Paid', paid_on: 'Paid on', payment_method: 'Method', guest_phone: 'Phone' },
    date_format: 'iso', decimal_format: 'dot', homes: { 101: cabin.id }, overrides: {}, blocks: [{ product_id: loft.id, from: day(10), to: day(10), note: 'Painting' }], blocks_reviewed: [cabin.id, loft.id] }
  const refused = await call('POST', `${path}/preview?org=${ORG}`, input)
  assert.equal(refused.can_import, false)
  assert.equal(refused.issues.length, 1)
  assert.deepEqual(refused.source_listings, ['101', '202'])
  assert.deepEqual(refused.rows.filter((row: { state: string }) => row.state === 'needs_attention').map((row: { source_id: string; issues: string[] }) => [row.source_id, row.issues.length]), [['phone', 1], ['owner', 1]])
  assert.deepEqual(refused.rows[0].stay.payment, { amount_minor: 45_000, paid_on: day(-1), method: 'cash' })
  assert.equal(refused.rows[1].state, 'ready')

  const answered = { ...input, homes: { 101: cabin.id, 202: loft.id }, overrides: { phone: { guest_phone: '+66 81 234 5678' } }, blocks: [{ product_id: loft.id, from: day(-4), to: day(2), note: 'Painting' }] }
  const preview = await call('POST', `${path}/preview?org=${ORG}`, answered)
  assert.deepEqual([preview.issues, preview.can_import, preview.source_listings], [[], true, ['101', '202']])
  let receipt = await call('POST', `${path}/import?org=${ORG}`, { ...answered, fingerprint: preview.fingerprint })
  const counted = [receipt.imported]
  assert.equal(receipt.has_more, true)
  while (receipt.has_more) counted.push((receipt = await call('POST', `${path}/import?org=${ORG}`, { ...answered, fingerprint: preview.fingerprint })).imported)
  assert.equal(counted.reduce((sum, count) => sum + count, 0), 11)
  const { recent_import } = await call('GET', `${path}?org=${ORG}`)
  assert.deepEqual([recent_import.receipt.imported, recent_import.receipt.existing], [11, 0])
  assert.equal(receipt.blocks[0].note, 'Painting')
  const paid = await db.prepare("SELECT amount_minor FROM offline_payments WHERE organization_id = ?").bind(ORG).all<{ amount_minor: number }>()
  assert.deepEqual(paid.results, [{ amount_minor: 45_000 }])
  const closed = await db.prepare('SELECT date FROM product_nights WHERE product_id = ? AND closed = 1 ORDER BY date').bind(loft.id).all<{ date: string }>()
  assert.deepEqual(closed.results.map(row => row.date), [today, day(1), day(3), day(4), day(5)])
})

test('Swift HostawayMigrationState.importRecords: every request of a passed preview advances, and what a save would refuse is named before it', { timeout: 120_000 }, async (t) => {
  const { call, home, db, env, run } = await boot(t)
  const [cabin, loft] = [await home('Garden studio'), await home('Loft')]
  const path = `/api/dashboard/stays/migration`
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(new Date())
  const day = (offset: number) => addLocalDays(today, offset)
  const columns = { source_id: 'Id', source_listing: 'Listing', guest_name: 'Guest', check_in_date: 'Arrival', check_out_date: 'Departure', adults: 'Adults', total: 'Total', currency: 'Currency', status: 'Status', channel: 'Channel', payment_status: 'Payment Status', channel_booking_id: 'Code' }
  const file = (...rows: string[]) => ({ csv: ['Id,Listing,Guest,Arrival,Departure,Adults,Total,Currency,Status,Channel,Payment Status,Code', ...rows].join('\n'), columns, date_format: 'iso', decimal_format: 'dot',
    homes: { 101: cabin.id, 202: loft.id }, overrides: {}, blocks: [], blocks_reviewed: [cabin.id, loft.id] })
  const review = (input: object) => call('POST', `${path}/preview?org=${ORG}`, input)
  // The app's own loop: a request that leaves work must have committed something and left less than the one before.
  const move = async (input: object) => {
    const { can_import, fingerprint } = await review(input)
    assert.equal(can_import, true)
    let remaining = Infinity, requests = 0
    for (;;) {
      const result = await call('POST', `${path}/import?org=${ORG}`, { ...input, fingerprint })
      requests++
      if (!result.has_more) return requests
      assert.ok(result.outcomes.some((outcome: { committed: boolean }) => outcome.committed) || result.blocks.some((block: { state: string; committed: boolean }) => block.state === 'saved' && block.committed))
      assert.ok(result.remaining < remaining)
      remaining = result.remaining
    }
  }
  // A home with no price, and nights the host already blocked, take an imported stay.
  await run('DELETE FROM prices WHERE product_variant_id IN (SELECT id FROM product_variants WHERE product_id = ?)', cabin.id)
  await setStayNights(db, env, { organizationId: ORG, actorId: OWNER, manage: true }, { product_id: cabin.id, from: day(1), to: day(2), closed: true })
  const first = file(`leaving,101,Morgan,${day(-5)},${today},1,300.00,USD,new,direct,Unpaid,`, `blocked,101,Dylan,${day(1)},${day(2)},1,300.00,USD,new,direct,Unpaid,`,
    ...Array.from({ length: 9 }, (_, index) => `owner-${index},202,,${day(10 + index * 3)},${day(11 + index * 3)},1,0,USD,ownerstay,direct,Unpaid,`))
  assert.equal(await move(first), 2)
  const counts = async () => { const { receipt } = (await call('GET', `${path}?org=${ORG}`)).recent_import; return [receipt.imported, receipt.existing] }
  assert.deepEqual(await counts(), [2, 0])

  const refused = await review(file(`slept,101,Robin,${day(-3)},${day(1)},1,300.00,USD,new,direct,Unpaid,`,
    `code-a,202,Sam,${day(60)},${day(62)},1,300.00,USD,new,airbnbOfficial,Unpaid,HMSAME`, `code-b,202,Sam,${day(70)},${day(72)},1,300.00,USD,new,airbnbOfficial,Unpaid,HMSAME`))
  assert.equal(refused.can_import, false)
  assert.deepEqual(refused.rows.map((row: { source_id: string; issues: string[] }) => [row.source_id, row.issues[0]]), [['slept', 'Another stay already holds some of these nights in Blawby'],
    ['code-a', 'Another reservation has the same confirmation code'], ['code-b', 'Another reservation has the same confirmation code']])

  // The same file, read again once its stays have ended.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 4 * 86_400_000 })
  await move(first)
  assert.deepEqual(await counts(), [2, 0])
})

test('Swift AutomaticMessageOptions and MessageTemplate: the offerings a message applies to, and a schedule the editor can read back', { timeout: 120_000 }, async (t) => {
  const { call, home, db } = await boot(t)
  const cabin = await home('Garden studio')
  const options = await call('GET', `/api/dashboard/message-templates/offerings?org=${ORG}`)
  assert.partialDeepStrictEqual(options.offerings, [{ id: cabin.id, name: 'Garden studio' }])
  assert.deepEqual(options.triggers.map((trigger: { id: string }) => trigger.id), ['booking_received', 'check_in', 'check_out'])
  for (const list of [options.offset_days, options.offset_hours]) assert.ok(list.every((offset: { value: number; label: string }) => Number.isInteger(offset.value) && offset.label))
  assert.equal(options.can_manage, true)
  assert.ok(options.scope_label && Number.isInteger(options.max_offerings))
  const created = await call('POST', `/api/dashboard/message-templates?org=${ORG}`, { title: 'Welcome', body: 'Hello', schedule: { trigger: 'booking_received', delay_minutes: 5, product_ids: [cabin.id] } }, 201)
  // The dashboard set a delay the app cannot show; a save from the app keeps it.
  await db.prepare("UPDATE message_templates SET schedule_json = json_set(schedule_json, '$.delay_minutes', 1) WHERE id = ?").bind(created.template.id).run()
  const read = await call('GET', `/api/dashboard/message-templates/${created.template.id}?org=${ORG}`)
  assert.equal(read.template.schedule.delay_minutes, 1)
  const saved = await call('PUT', `/api/dashboard/message-templates/${created.template.id}?org=${ORG}`, { title: 'Welcome', body: 'Hello again', version: read.template.version, schedule: { trigger: 'booking_received', delay_minutes: 5, product_ids: [cabin.id] } })
  assert.deepEqual([saved.template.body, saved.template.schedule.delay_minutes], ['Hello again', 1])
  const list = await call('GET', `/api/dashboard/message-templates?org=${ORG}&limit=100&offset=0`)
  assert.equal(list.can_manage, true)
  assert.deepEqual(Object.keys(list.pagination).sort(), ['has_more', 'limit', 'next_offset', 'offset'])
  assert.ok(list.templates[0].schedule_label)
  // The dashboard's own editor shows every schedule, so what it sends is what is saved.
  const template = `/api/dashboard/message-templates/${created.template.id}?org=${ORG}`
  const stored = async (from: 'app' | 'dashboard') => (await call('GET', `/api/dashboard/message-templates?org=${ORG}&limit=100&offset=0`, undefined, 200, from)).templates[0]
  const write = async (schedule: Record<string, unknown>, from: 'app' | 'dashboard') => call('PUT', template, { title: 'Welcome', body: 'Hello again', version: (await stored(from)).version, schedule: { product_ids: [cabin.id], ...schedule } }, 200, from)
  await write({ trigger: 'booking_received', delay_minutes: 0 }, 'dashboard')
  assert.equal((await stored('dashboard')).schedule.delay_minutes, 0)
  const week = { trigger: 'check_in', offset_days: -7, channels: ['direct'], send_if_booked_late: true }
  await write(week, 'dashboard')
  assert.deepEqual((await stored('dashboard')).schedule, { ...week, product_ids: [cabin.id] })
  await write({ trigger: 'check_in', offset_hours: -24 }, 'dashboard')
  assert.equal((await stored('dashboard')).schedule.offset_hours, -24)
  // A week before arrival is a choice in the app's own list, and its save leaves the channels and late bookings as they were.
  await write(week, 'dashboard')
  const shown = (await stored('app')).schedule.offset_hours
  assert.equal(options.offset_hours.length, 145)
  const named = (await call('GET', `/api/dashboard/message-templates/offerings?org=${ORG}`)).offset_hours
  assert.equal(named.length, 146)
  assert.deepEqual(named[0], { value: shown, label: options.offset_days.find((offset: { value: number }) => offset.value === -7).label })
  await write({ trigger: 'check_in', offset_hours: shown }, 'app')
  assert.deepEqual((await stored('dashboard')).schedule, { ...week, product_ids: [cabin.id] })
})

test('Swift TodayDocument, HomeCalendarRules and OfferingEditorResponse: homes to book, a weekend price and rows the app can open', { timeout: 120_000 }, async (t) => {
  const { call, home, db, env } = await boot(t)
  const setup = await call('GET', `/api/dashboard/stay-homes?org=${ORG}`)
  assert.deepEqual(setup.homes, [])
  assert.deepEqual([Object.keys(setup.first_home_setup).sort(), Object.keys(setup.first_home_setup.manual).sort(), Object.keys(setup.first_home_setup.airbnb).sort()],
    [['airbnb', 'manual', 'title'], ['detail', 'label', 'to'], ['can_connect', 'detail', 'label', 'to']])
  const cabin = await home('Garden studio')
  const today = await call('GET', `/api/dashboard/today?org=${ORG}&range=today&document=true`)
  const actions = JSON.stringify(today.screen).match(/"native":"create_stay"/g)
  assert.ok(actions?.length)
  const find = (node: unknown): { context: { homes: Array<{ product_id: string; timezone: string; airbnb_listings: unknown[] }> } } | null => {
    if (!node || typeof node !== 'object') return null
    if ((node as { native?: string }).native === 'create_stay') return node as ReturnType<typeof find>
    for (const value of Object.values(node)) { const found = find(value); if (found) return found }
    return null
  }
  assert.deepEqual(find(today.screen)!.context.homes.map(value => [value.product_id, value.timezone]), [[cabin.id, 'America/Denver']])
  // 0.01% of this base is more than the amount's last digits: the save answers with what was entered, not the percent's rounding.
  const saved = await call('PATCH', `/api/dashboard/stay-homes/${cabin.id}?org=${ORG}`, { base_price_minor: 15_000, calendar_rules: { weekend_price_minor: 19_950 } })
  assert.equal(saved.home.calendar_rules.weekend_price_minor, 19_950)
  const tour = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: { kind: 'experience', name: 'Bay tour', variants: [{ name: 'Standard', prices: [{ unit_amount: 5_000, currency: 'USD', type: 'one_time' }] }] } })
  const product = await call('GET', `/api/editor/organizations/${ORG}/products/${tour.id}?editor=1`)
  // The screens the app has for an offering's rows.
  const destinations = ['name', 'description', 'order-url', 'price', 'kind', 'attribute', 'publication', 'locations', 'booking', 'assignment', 'photo', 'collections', 'agreement', 'page', 'create-page', 'members', 'options', 'shipping']
  assert.ok(product.offering.rows.length)
  assert.deepEqual(product.offering.rows.filter((row: { to?: string; native?: string }) => row.to && !destinations.includes(row.native!)), [])
  const grid = await call('GET', `/api/dashboard/bookings/calendar?org=${ORG}&view=all_homes&from=2026-12-01&to=2026-12-31`)
  assert.ok(JSON.stringify(grid).includes(cabin.id))
  // The same requests from the dashboard keep every row and the dashboard's own addresses.
  const board = await call('GET', `/api/editor/organizations/${ORG}/products/${tour.id}?editor=1`, undefined, 200, 'dashboard')
  const kept = (rows: Array<{ id: string }>) => rows.map(row => row.id)
  assert.deepEqual(kept(board.offering.rows).filter(id => !kept(product.offering.rows).includes(id)), ['team'])
  // A save answers with the editor its app reads.
  const editor = `/api/editor/organizations/${ORG}/products/${tour.id}?editor=1`
  const renamed = await call('PATCH', editor, { name: 'Bay cruise', updated_at: product.product.updated_at })
  assert.deepEqual(kept(renamed.offering.rows), kept(product.offering.rows))
  assert.equal((await call('GET', editor)).product.name, 'Bay cruise')
  assert.deepEqual(kept((await call('PATCH', editor, { name: 'Bay tour', updated_at: renamed.product.updated_at }, 200, 'dashboard')).offering.rows), kept(board.offering.rows))
  await createStay(db, env, { organizationId: ORG, actorId: OWNER, manage: true }, { product_id: cabin.id, idempotency_key: 'found', guest_name: 'Dylan', check_in_date: addLocalDays(NOW.slice(0, 10), 400), check_out_date: addLocalDays(NOW.slice(0, 10), 402), adults: 1, total_minor: 30_000 })
  // The morning a stay checks out belongs to it, and the next day does not.
  const leaving = async (days: number) => (await call('GET', `/api/dashboard/bookings/calendar?org=${ORG}&view=homes_page&unit=nights&from=${addLocalDays(NOW.slice(0, 10), days)}&to=${addLocalDays(NOW.slice(0, 10), days + 1)}`, undefined, 200, 'dashboard'))
    .bookings.map((stay: { guest_name: string }) => stay.guest_name)
  assert.deepEqual([await leaving(402), await leaving(403)], [['Dylan'], []])
  const opens = async (from: 'app' | 'dashboard') => {
    const found = (await call('GET', `/api/dashboard/bookings/search?org=${ORG}&q=Dylan`, undefined, 200, from)).bookings[0]
    const all = await call('GET', `/api/dashboard/bookings/calendar?org=${ORG}&view=all_homes&unit=nights&from=2026-12-01&to=2026-12-31`, undefined, 200, from)
    const scope = await call('GET', `/api/dashboard/bookings/calendar?org=${ORG}&view=scope`, undefined, 200, from)
    return { search: new URL(found.to, 'https://proof.example').pathname.replace(found.booking_id, 'id'), home: new URL(all.homes[0].to, 'https://proof.example').pathname,
      nights: new URL(all.homes[0].night_editor.to, 'https://proof.example').pathname, add: scope.all_homes.add_stay_to, endpoint: scope.all_homes.booking_search.endpoint }
  }
  const endpoint = `/api/dashboard/bookings/search?org=${ORG}`
  assert.deepEqual(await opens('app'), { search: `/dashboard/${ORG}/bookings/id`, home: `/dashboard/${ORG}/calendar`, nights: `/dashboard/${ORG}/calendar`, add: `/dashboard/${ORG}/bookings/stay/new`, endpoint })
  // The Android app opens All Homes at one location, and reads its later dates only at the address the scope gives for that location.
  const located = (await call('GET', `/api/dashboard/bookings/calendar?org=${ORG}&view=scope&location_id=cabin&from=2026-12-01`))
  assert.equal(new URL(located.all_homes.viewport.endpoint, 'https://proof.example').searchParams.get('location_id'), 'cabin')
  assert.deepEqual(located.all_homes_window.homes.map((row: { home: { product_id: string } }) => row.home.product_id), [cabin.id])
  await call('GET', `/api/dashboard/bookings/calendar?org=${ORG}&view=scope&location_id=elsewhere`, undefined, 404)
  assert.deepEqual(await opens('dashboard'), { search: `/dashboard/${ORG}/calendar/reservation/id`, home: `/dashboard/${ORG}/calendar/settings/stay`, nights: `/dashboard/${ORG}/calendar/nights`, add: `/dashboard/${ORG}/calendar/stays/new`, endpoint })
})

test('Swift Payouts: an owner whose plan has no payments upgrades on the way, and Stripe hands them back to the app', { timeout: 120_000 }, async (t) => {
  const { call, send, run, db, env } = await boot(t)
  await run("INSERT INTO organization (id, name, slug, theme_id, status, onboarding_status, vertical, default_currency, timezone) VALUES ('platform', 'Blawby', 'platform', 'blawby-theme-v1', 'active', 'active', 'agency', 'USD', 'UTC')")
  await run("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('platform-en', 'platform', 'en', 1, 'published')")
  await createTenantPage(db, { organizationId: 'platform', userId: null, env, data: { path: '/policies/terms', title: 'Terms of Service', page_type: 'legal', locale: 'en',
    blocks: [{ type: 'markdown', data: { markdown: readFileSync(new URL('../../docs/operations/2729/payment-terms.md', import.meta.url), 'utf8'), editor_mode: 'source' } }] } })
  const requests: string[] = []
  const links: Array<{ use_case: { account_onboarding: { return_url: string; refresh_url: string } } }> = []
  const account = { id: 'acct_app', object: 'v2.core.account', livemode: false, dashboard: 'full', identity: { country: 'CA' }, requirements: { entries: [] },
    defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' } }, configuration: { merchant: { capabilities: { card_payments: { status: 'pending', status_details: [] } } } } }
  const booted = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.host !== 'api.stripe.com') return booted(input, init)
    requests.push(url.pathname)
    if ((input instanceof Request ? input.method : init?.method) === 'GET') return json(account)
    const sent = JSON.parse(String(input instanceof Request ? await input.text() : init?.body))
    if (url.pathname === '/v2/core/accounts') {
      assert.equal(sent.identity.country, 'CA')
      return json(account)
    }
    assert.equal(url.pathname, '/v2/core/account_links')
    links.push(sent)
    return json({ object: 'v2.core.account_link', account: 'acct_app', url: 'https://connect.stripe.com/d/setup/e/acct_app/abc', expires_at: '2026-12-31T00:00:00.000Z', use_case: {} })
  })
  const begun = await call('POST', `/api/dashboard/connect?org=${ORG}`, { country: 'CA', return_to: 'app' })
  // The app's browser sheet has no session: the link signs it in to the payout page.
  const opened = await send('GET', begun.onboarding_url, {})
  assert.equal(opened.status, 303)
  const cookie = opened.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  interface Screen { redirect_to?: string; pinned_action?: { to?: string; action?: { return_to: string } }; fields: Array<{ key: string; value: string }>; commit?: { path: string; base: Record<string, unknown> } }
  const screen = async (path: string) => {
    const read = await send('GET', resolveDashboardRoute(path)!.documentPath!, { cookie })
    assert.equal(read.status, 200, await read.clone().text())
    return await read.json() as Screen
  }
  // Each step is the one the screen before it names, to the checkout and back.
  const setup = await screen(opened.headers.get('location')!)
  assert.equal(setup.commit, undefined)
  const introduction = await screen(setup.pinned_action!.to!)
  const upgrade = await screen(introduction.pinned_action!.to!)
  await run("INSERT INTO subscription (id, plan, referenceId, status) VALUES ('sub', 'business', ?, 'active')", ORG)
  // Reached again once the plan is on, the upgrade leads to the step it was bought for.
  assert.equal((await screen(introduction.pinned_action!.to!)).redirect_to, upgrade.pinned_action!.action!.return_to)
  const form = await screen(checkoutPaid(upgrade.pinned_action!.action!.return_to, 'business'))
  assert.equal(form.fields.find(field => field.key === 'country')!.value, 'CA')
  assert.deepEqual(requests, [], 'Stripe is asked nothing before the form is sent')
  const sent = await send('POST', form.commit!.path, { cookie, origin: 'https://proof.example' }, { ...form.commit!.base, country: 'CA', fee_mode: 'standard', accept_fee_terms: true })
  assert.equal(sent.status, 200, await sent.clone().text())
  assert.deepEqual(links.map(link => link.use_case.account_onboarding.return_url), ['https://proof.example/app/return/payouts?outcome=done'])
  // Setting up again keeps the account's own fee method and status.
  const again = await call('POST', `/api/dashboard/connect?org=${ORG}`, { return_to: 'app' })
  assert.partialDeepStrictEqual(again.account, { stripe_account_id: 'acct_app', fee_mode: 'standard', status: 'pending_review' })
  // The plan ends with setup unfinished: the app is handed to the upgrade again, and Stripe's expired link leads there too.
  await run("UPDATE subscription SET status = 'canceled' WHERE id = 'sub'")
  const asked = requests.length
  const lapsed = await call('POST', `/api/dashboard/connect?org=${ORG}`, { return_to: 'app' })
  const reopened = await send('GET', lapsed.onboarding_url, {})
  assert.equal(reopened.headers.get('location'), `/dashboard/${ORG}/payments/payout-method?return_to=app`)
  const expired = await send('GET', `/api/dashboard/connect/refresh?org=${ORG}&from=menu`, { cookie })
  assert.deepEqual([expired.status, expired.headers.get('location')], [303, `/dashboard/${ORG}/billing/payments?from=menu`])
  assert.equal(requests.length, asked, 'Stripe is asked for no link the plan does not include')
})

test('An agency is offered no payments, and one that already has a Stripe account keeps its screens', { timeout: 120_000 }, async (t) => {
  const { call, run } = await boot(t)
  await run("UPDATE organization SET vertical = 'agency' WHERE id = ?", ORG)
  await run("INSERT INTO subscription (id, plan, referenceId, status) VALUES ('sub', 'business', ?, 'active')", ORG)
  const screen = (path: string, status = 200) => call('GET', resolveDashboardRoute(path)!.documentPath!, undefined, status, 'dashboard')
  const listed = async () => (await screen(`/dashboard/${ORG}/menu`)).rows.some((row: { id: string }) => row.id === 'payments')
  const payoutsRow = async () => (await screen(`/dashboard/${ORG}/earnings`)).rows.some((row: { id: string }) => row.id === 'payments')
  assert.deepEqual([await listed(), await payoutsRow()], [false, false])
  for (const path of ['payments', 'payments/payout-method', 'billing/payments']) await screen(`/dashboard/${ORG}/${path}`, 404)
  const refused = await call('POST', `/api/dashboard/connect?org=${ORG}`, { return_to: 'app' }, 403)
  assert.equal(refused.data.code, 'PAYMENTS_NOT_OFFERED')
  await run("INSERT INTO stripe_connected_accounts (id, organization_id, stripe_account_id, livemode, country, status, created_at, updated_at) VALUES ('connected', ?, 'acct_inn', 0, 'US', 'action_required', ?, ?)", ORG, NOW, NOW)
  assert.deepEqual([await listed(), await payoutsRow()], [true, true])
  const payouts = await screen(`/dashboard/${ORG}/payments/payout-method`)
  assert.equal(payouts.save_label, 'Continue setup')
  // Its plan ended: what it has is still shown, with no payments offer to lead to.
  await run("UPDATE subscription SET status = 'canceled' WHERE id = 'sub'")
  const ended = await screen(`/dashboard/${ORG}/payments/payout-method`)
  assert.deepEqual([ended.save_label, ended.pinned_action], [undefined, undefined])
  assert.ok(ended.rows.some((row: { id: string }) => row.id === 'status'))
})

test('Swift PayoutStatus, EarningsOverview and InvitationSummary: a ready account and earnings without a Stripe request, connection states and an invitation’s delivery', { timeout: 120_000 }, async (t) => {
  const { call, run } = await boot(t)
  assert.equal((await call('GET', `/api/dashboard/connect?org=${ORG}`)).payout, null)
  await run("INSERT INTO stripe_connected_accounts (id, organization_id, stripe_account_id, livemode, country, status, created_at, updated_at) VALUES ('connected', ?, 'acct_inn', 0, 'US', 'ready', ?, ?)", ORG, NOW, NOW)
  const connect = await call('GET', `/api/dashboard/connect?org=${ORG}`)
  // The app's decoders take null for both; the bank and payouts are in Stripe's own dashboard.
  assert.equal(connect.payout, null)
  assert.equal(connect.account.status, 'ready')
  const overview = await call('GET', `/api/dashboard/payments?org=${ORG}&view=overview`)
  assert.equal(overview.payouts, null)
  assert.equal(overview.performance.months.length, 12)
  await run("INSERT INTO subscription (id, plan, referenceId, status) VALUES ('sub', 'business', ?, 'active')", ORG)
  const { connections } = await call('GET', `/api/dashboard/settings?org=${ORG}&connections=1`)
  // `native` is required, so a connection the app has no screen for is left out.
  for (const row of connections) assert.ok(row.summary && row.native && row.note === undefined, row.id)
  assert.equal(connections.some((row: { id: string }) => row.id === 'webhooks'), false)
  assert.equal(connections.find((row: { id: string }) => row.id === 'airbnb').status, 'neutral')
  const listed = (await call('GET', `/api/dashboard/settings?org=${ORG}&connections=1`, undefined, 200, 'dashboard')).connections
  assert.ok(listed.some((row: { id: string }) => row.id === 'webhooks'))
  const board = listed.find((row: { id: string }) => row.id === 'airbnb')
  assert.ok(board.note.label && board.summary === undefined)
  await run("INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES ('invite', ?, 'new@proof.example', 'member', 'pending', ?, ?, ?)", ORG, Math.floor(Date.now() / 1000) + 86_400, Math.floor(Date.now() / 1000), OWNER)
  const members = await call('GET', `/api/dashboard/members?org=${ORG}`)
  assert.deepEqual(members.invitations[0].delivery, { sent: false, failed: false, sent_at: null, message: 'Invitation saved. Email delivery is unconfirmed.' })
})

test('Swift AccountLogin: this device’s row says it is the current session', { timeout: 120_000 }, async (t) => {
  const { call } = await boot(t)
  const login = await call('GET', '/api/account/screen?view=account-login&timezone=America%2FDenver')
  assert.equal(login.devices.rows[0].summary, 'Current session')
  assert.equal(login.devices.rows[0].query, undefined)
  assert.ok(login.linked_accounts.length)
})

test('DocumentForm of the bundled dashboard (7ee209262): a typed due date is due by the end of that day where the task is', { timeout: 120_000 }, async (t) => {
  const { call } = await boot(t)
  const form = await call('GET', `/api/organizations/${ORG}/tasks/form?range=today`)
  // That form sends a field without choices only under the key its `submit` names, as typed unless `submit` asks for another format.
  const typed: Record<string, string> = { title: 'Order candles', due_at: '2027-01-15' }
  const fields = form.fields as Array<{ key: string; choices?: unknown; submit?: { key: string; format: string } }>
  const sent = (values: Record<string, string>) => ({ ...form.form.body, [form.form.idempotency_key]: `candles-${values.due_at}`,
    ...Object.fromEntries(fields.flatMap(field => field.submit && !field.choices && values[field.key] ? [[field.submit.key, values[field.key]]] : [])) })
  assert.deepEqual(fields.filter(field => field.submit && field.submit.format !== 'text'), [])
  const { task } = await call('POST', form.form.path, sent(typed), 201)
  const saved = await call('GET', form.form.readback_path_template.replace('{record_id}', task.id))
  assert.deepEqual([saved.task.title, saved.task.due_at], ['Order candles', '2027-01-16T06:59:59.999Z'])
  assert.match(JSON.stringify(await call('POST', form.form.path, sent({ ...typed, due_at: '01/15/2027' }), 422)), /Enter the due date as year-month-day/)
})

test('Swift ConnectionLeaves: a managed ads account is chosen where none was, with no revision named', { timeout: 120_000 }, async (t) => {
  const { call, db } = await boot(t)
  const google = `/api/organizations/${ORG}/integrations/google-ads`
  const choice = { account_id: 'google-account', customer_id: '1234567890', customer_name: 'Inn ads', service: 'managed-ads' }
  assert.equal((await call('GET', `${google}/accounts?account_id=google-account&service=managed-ads`)).revision, null)
  assert.equal((await call('POST', `${google}/select`, choice)).success, true)
  const { revision } = await call('GET', `${google}/accounts?account_id=google-account&service=managed-ads`)
  assert.deepEqual(await db.prepare("SELECT account_id, target_id, revision FROM organization_integrations WHERE organization_id = ? AND provider = 'google_ads'").bind(ORG).first(), { account_id: 'google-account', target_id: '1234567890', revision })
  // Naming none once an account is connected is still a choice made from an old read.
  await call('POST', `${google}/select`, choice, 409)
  assert.equal((await call('POST', `${google}/select`, { ...choice, revision })).success, true)
})

test('Swift InsightsPage: orders in two currencies read in the business’s own', { timeout: 120_000 }, async (t) => {
  const { call, run } = await boot(t)
  const paid = new Date(Date.now() - 86_400_000).toISOString()
  for (const [index, currency] of ['USD', 'CAD'].entries()) {
    await run(`INSERT INTO conversations (id, organization_id, kind, payload_json, last_message_at, created_at) VALUES (?, ?, 'contact', '{"guest":{"name":"Dylan","email":"dylan@proof.example","phone":null}}', ?, ?)`, `talk-${currency}`, ORG, paid, paid)
    await run(`INSERT INTO orders (id, organization_id, number, conversation_id, location_id, status, delivery_method, currency, subtotal_amount, paid_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'cabin', 'paid', 'pickup', ?, 4000, ?, ?, ?)`, `order-${currency}`, ORG, 1001 + index, `talk-${currency}`, currency, paid, paid, paid)
    await run(`INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, location_id, currency, amount, captured_amount, price_snapshot_json, created_at, updated_at)
      VALUES (?, ?, 'acct_inn', 0, 'order', ?, 'cabin', ?, 4000, 4000, '{}', ?, ?)`, `payment-${currency}`, ORG, `order-${currency}`, currency, paid, paid)
  }
  const page = `/api/dashboard/insights/rates/orders?org=${ORG}`
  const app = await call('GET', page), dashboard = await call('GET', page, undefined, 200, 'dashboard')
  assert.deepEqual(dashboard.filters.offering.choices.map((choice: { param: string }) => choice.param), ['currency'])
  // `Choice.Param` is `kind` or `location_id`, and any other value fails the whole page.
  assert.deepEqual([app.filters.offering, app.note], [null, `${dashboard.note} Currency: USD`])
  assert.deepEqual(app.metrics, dashboard.metrics)
  assert.deepEqual(app.metrics.filter((metric: { key: string }) => ['orders', 'captured'].includes(metric.key)).map((metric: { display: string }) => metric.display), ['1', '$40'])
  const website = `/api/dashboard/settings?org=${ORG}&view=website`
  const unrated = (await call('GET', website)).settings
  assert.deepEqual([unrated.reviews_count, unrated.average_rating], [0, 0])
  // `Review.status` is required, and null for a published review.
  await run("INSERT INTO reviews (id, organization_id, location_id, rating, status, original_review_date, content, author_name) VALUES ('review-cabin', ?, 'cabin', 5, 'approved', ?, 'Quiet.', 'Dylan')", ORG, paid.slice(0, 10))
  const reviews = `/api/dashboard/insights/quality/overall-rating?org=${ORG}`
  assert.deepEqual((await call('GET', reviews)).list.reviews.map((review: { content: string; status: null }) => [review.content, review.status]), [['Quiet.', null]])
  const rated = (await call('GET', website)).settings
  assert.deepEqual([rated.reviews_count, rated.average_rating], [1, 5])
})

test('Swift WebsiteRead: a business with a newsletter loads its Website screen from the database alone', { timeout: 120_000 }, async (t) => {
  const { call, run } = await boot(t)
  const newsletter = { domain_id: crypto.randomUUID(), segment_id: crypto.randomUUID(), topic_id: crypto.randomUUID(), from_email: 'news@inn.example', revision: crypto.randomUUID() }
  await run("UPDATE organization SET settings_json = json_set(settings_json, '$.newsletter', json(?)) WHERE id = ?", JSON.stringify(newsletter), ORG)
  // Resend holds the contacts; the screen names the saved sender and makes no Resend request.
  const { content_editors } = await call('GET', `/api/dashboard/settings?org=${ORG}&view=website`)
  assert.equal(content_editors.find((editor: { id: string }) => editor.id === 'newsletter')?.summary, 'news@inn.example')
})

test('Swift Today: the rent card opens its payment setup, guest email and money request screens on the web', { timeout: 120_000 }, async (t) => {
  const { call, send, home, db, env, run, browserCookie } = await boot(t)
  const manager = { organizationId: ORG, actorId: OWNER, manage: true }
  const cabin = await home('Garden studio')
  const today = localDateAt(new Date(), 'America/Denver')
  const stay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'lease', guest_name: 'Dylan', check_in_date: addLocalDays(today, -40), check_out_date: addLocalDays(today, 120), adults: 1, total_minor: 900_000 })
  const lease = await updateStay(db, env, manager, stay.id, { version: stay.version, monthly_rate_minor: 180_000, rent_due_day: 1 }, 'en')
  const base = `/dashboard/${ORG}`
  const card = async (destination: string) => {
    const { screen } = todayScreenResponseSchema.parse(await call('GET', `/api/dashboard/today?org=${ORG}&range=today&document=true`))
    const action = screen.layout.body.children?.filter(node => node.role === 'list')
      .flatMap(list => list.children ?? []).find(node => node.id === `today-item:unpaid:${stay.id}`)?.action
    assert.ok(action?.kind === 'route' && action.presentation === 'external', 'The rent card opens the browser')
    assert.equal(action.to, `https://proof.example/api/post-login?${new URLSearchParams({ redirect: destination })}`)
    const redirected = await send('GET', action.to, { cookie: browserCookie })
    assert.equal(redirected.status, 302)
    const location = redirected.headers.get('location')
    assert.ok(location)
    assert.equal(location, destination)
    const route = resolveDashboardRoute(location)
    assert.equal(route?.org, ORG)
    assert.ok(route?.documentPath)
    return route.documentPath
  }
  const open = async (path: string) => {
    const response = await send('GET', path, { cookie: browserCookie })
    assert.equal(response.status, 200, await response.clone().text())
    return response.json()
  }
  // The rent card asks a business that takes no payments to set them up, and one that does for the guest's email, then to request the money.
  const payments = await open(await card(`${base}/billing/payments?${new URLSearchParams({ from: 'today', back: base })}`))
  assert.equal(payments.redirect_to, undefined)
  assert.equal(payments.pinned_action?.to, `${base}/billing/upgrade?service=payments&from=today`)
  env.NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_released_apps'
  await run("INSERT INTO subscription (id, plan, referenceId, status) VALUES ('sub', 'business', ?, 'active')", ORG)
  await run("INSERT INTO stripe_connected_accounts (id, organization_id, stripe_account_id, livemode, country, status, card_payments_status, fee_mode, stripe_refreshed_at, created_at, updated_at) VALUES ('connected', ?, 'acct_inn', 0, 'US', 'ready', 'active', 'standard', ?, ?, ?)", ORG, NOW, NOW, NOW)
  const guest = await open(await card(`${base}/bookings/${stay.id}/guest?${new URLSearchParams({ back: base })}`))
  assert.ok(guest.fields.some((field: { key: string }) => field.key === 'guest_email'))
  await updateStay(db, env, manager, stay.id, { version: lease.version, guest_email: 'dylan@proof.example' }, 'en')
  const paymentPath = `${base}/bookings/${stay.id}/payment`
  const request = await card(`${paymentPath}?${new URLSearchParams({ rent_action: 'request', back: base })}`)
  const requestDocument = await open(request)
  assert.equal(requestDocument.back_to, base)
  assert.equal(requestDocument.commit.return_to, `${paymentPath}?${new URLSearchParams({ rent_action: 'history', back: base })}`)
  // The amount is refused above what is owed; owing less than the minimum charge, it is refused with the minimum, since no amount can be sent.
  const amount = async () => (await open(request)).fields.find((field: { key: string }) => field.key === 'amount_minor') as { max: number; invalid_label: string }
  const owed = await amount()
  assert.equal(owed.invalid_label, `Request up to ${new Intl.NumberFormat('en', { style: 'currency', currency: 'USD' }).format(owed.max / 100)}.`)
  await recordStayPayment(db, env, manager, stay.id, { amount_minor: owed.max - 40, method: 'cash', paid_on: today, idempotency_key: 'all-but-40' })
  assert.deepEqual(await amount().then(field => [field.max, field.invalid_label]), [40, 'Blawby’s minimum charge amount is $0.50.'])
})

test('Swift InboxRowView: a clean’s row, drawn from its dates, home and preview and never its title, still names the job', { timeout: 120_000 }, async (t) => {
  const { db, env, queue, call, home } = await boot(t)
  bindDatabaseEvents(db, env)
  const cabin = await home('Cabin 7')
  const today = new Date().toISOString().slice(0, 10)
  const checkout = (options: Intl.DateTimeFormatOptions) => formatCalendarDate(addLocalDays(today, 23), 'en', { month: 'short', day: 'numeric', ...options })
  await createStay(db, env, { organizationId: ORG, actorId: OWNER, manage: true }, { product_id: cabin.id, idempotency_key: 'omar', guest_name: 'Omar Reyes', guest_email: 'omar@proof.example', check_in_date: addLocalDays(today, 20), check_out_date: addLocalDays(today, 23), adults: 3, total_minor: 45_000 })
  // A message about the stay is filled from its reservation and home in the one read a send makes.
  await db.batch([
    db.prepare("UPDATE product_stay_configs SET wifi_network = 'Cabin Guest', bedrooms = 2, check_in_method = 'keypad' WHERE product_id = ?").bind(cabin.id),
    db.prepare("UPDATE products SET details_json = json_object('house_rules', 'Shoes off inside') WHERE id = ?").bind(cabin.id),
  ])
  const stay = await db.prepare('SELECT id, upper(substr(id, 1, 8)) AS code FROM bookings WHERE product_id = ?').bind(cabin.id).first<{ id: string; code: string }>()
  const filled = await readGuestMessageBooking(db, ORG, { query: 'br.id = ?', params: [stay!.id] })
  assert.equal(renderGuestMessage('{{guest_last_name}} {{party_size}} {{nights}} {{confirmation_code}} {{product_name}} {{bedrooms}} {{wifi_network}} {{check_in_method}} {{house_rules}} {{host_first_name}}', filled!.booking, 'en'),
    `Reyes 3 3 ${stay!.code} Cabin 7 2 Cabin Guest Keypad Shoes off inside Owner`)
  // A scheduled message is refused for a home with nothing to fill it, naming both; a home field a message sends is not emptied under it.
  const templates = `/api/dashboard/message-templates?org=${ORG}`
  const schedule = { trigger: 'check_in', offset_days: 0, local_time: '12:00', product_ids: [cabin.id] }
  const unset = await call('POST', templates, { title: 'Manual', body: 'Read this: {{house_manual}}', schedule }, 422)
  assert.equal(unset.message, 'Add “House manual” for Cabin 7, or take it out of the message.')
  assert.deepEqual(unset.data, { code: 'MESSAGE_DETAILS_UNSET', field: 'body', links: [{ label: 'House manual · Cabin 7', to: `/dashboard/${ORG}/products/${cabin.id}/house-manual` }] })
  const wifi = await call('POST', templates, { title: 'Wifi', body: 'Join {{wifi_network}}', schedule }, 201)
  const homePath = `/api/dashboard/stay-homes/${cabin.id}?org=${ORG}`
  const cleared = await call('PATCH', homePath, { wifi_network: null }, 422)
  assert.equal(cleared.message, '“Wifi” sends “Wifi network”. Take it out of that message before you clear it.')
  assert.deepEqual(cleared.data, { code: 'MESSAGE_DETAIL_IN_USE', field: 'wifi_network', links: [{ label: 'Wifi', to: `/dashboard/${ORG}/messages/settings/quick-replies/${wifi.template.id}` }] })
  assert.equal((await db.prepare('SELECT wifi_network FROM product_stay_configs WHERE product_id = ?').bind(cabin.id).first<{ wifi_network: string }>())!.wifi_network, 'Cabin Guest')
  await call('PATCH', homePath, { wifi_network: 'Cabin Guest 2' })
  const held = () => db.prepare("SELECT c.wifi_network, p.details_json ->> '$.house_rules' AS house_rules FROM product_stay_configs c JOIN products p ON p.id = c.product_id WHERE c.product_id = ?").bind(cabin.id).first()
  assert.deepEqual(await held(), { wifi_network: 'Cabin Guest 2', house_rules: 'Shoes off inside' })
  // The product's own fields are held the same way.
  await call('POST', templates, { title: 'Rooms', body: 'It has {{bedrooms}} bedrooms. {{house_rules}}', schedule }, 201)
  await assert.rejects(updateProduct(db, { env, organizationId: ORG, productId: cabin.id, patch: { details_mode: 'merge', details: { house_rules: null } }, actor: { actorId: OWNER } }), { statusCode: 422, message: '“Rooms” sends “House rules”. Take it out of that message before you clear it.' })
  assert.deepEqual(await held(), { wifi_network: 'Cabin Guest 2', house_rules: 'Shoes off inside' })
  const form = await call('GET', `/api/dashboard/message-templates/new?org=${ORG}&view=form`, undefined, 200, 'dashboard')
  const details = form.fields.find((field: { key: string }) => field.key === 'body').insertions.groups.flatMap((group: { choices: { value: string; note?: string }[] }) => group.choices)
  assert.deepEqual(['wifi_network', 'house_manual'].map(key => details.find((choice: { value: string }) => choice.value === `{{${key}}}`).note), [undefined, 'Not set for 1 home'])
  // Its editor reads back the schedule it was saved with, and what taking the schedule away cancels.
  const editor = async () => {
    const { fields } = await call('GET', `/api/dashboard/message-templates/${wifi.template.id}?org=${ORG}&view=form`, undefined, 200, 'dashboard')
    const named = (key: string) => fields.find((field: { key: string }) => field.key === key)
    return [named('quick_schedule').value, named('trigger').value, named('timing').value, named('schedule.local_time').value, named('schedule.product_ids').values, named('quick_schedule').per_choice.values.none.note]
  }
  assert.deepEqual(await editor(), ['custom', 'check_in', 'd:0', '12:00', [cabin.id], '1 scheduled send will be cancelled'])
  await call('PUT', `/api/dashboard/message-templates/${wifi.template.id}?org=${ORG}`, { title: 'Wifi', body: 'Join {{wifi_network}}', version: 1, schedule: null }, 200, 'dashboard')
  assert.deepEqual([(await editor())[0], (await editor()).at(-1)], ['none', '0 scheduled sends will be cancelled'])
  await queue.drain(env, 'stay.changed')
  await queue.drain(env, 'jobs.changed')
  const row = async (from: 'app' | 'dashboard') => {
    const { threads } = await call('GET', `/api/messages?organization_id=${ORG}&kind=jobs`, undefined, 200, from)
    assert.equal(threads.length, 1)
    assert.equal(threads[0].when, formatCalendarRange(addLocalDays(today, 20), addLocalDays(today, 23), 'en'))
    return [threads[0].title, threads[0].home, threads[0].preview, threads[0].preview_from]
  }
  assert.deepEqual(await row('app'), ['Clean up after Omar’s group of 3', 'Cabin 7', `Clean Cabin 7 after Omar checks out, ${checkout({ weekday: 'short' })}, 11:00 AM.`, 'Blawby'])
  // The installed iPhone and Android apps have All, Guests, Airbnb Support and Team: the clean is under Team there. Android sends no version.
  for (const from of ['app', 'dashboard'] as const) assert.deepEqual((await call('GET', `/api/messages?organization_id=${ORG}&kind=team`, undefined, 200, from)).threads.map((thread: { kind: string; title: string }) => [thread.kind, thread.title]), [['team', 'Clean up after Omar’s group of 3']])
  const web = (kind: string) => readWorkspaceInbox(db, ORG, { locale: 'en', userId: OWNER, kind: inboxFilterKind(kind as 'team' | 'jobs'), limit: 10, offset: 0 })
  assert.deepEqual([(await web('team')).threads.length, (await web('jobs')).threads.length], [0, 1])
  assert.deepEqual(await row('dashboard'), ['Clean up after Omar’s group of 3', 'Cabin 7', `Checkout: ${checkout({})}, 11:00 AM`, 'Blawby'])
  // Search finds it by its post's words, by its title in every language, and by the name inside "omar’s"; not by a home or a party its title does not name.
  const found = async (q: string, locale = 'en') => (await call('GET', `/api/messages?${new URLSearchParams({ organization_id: ORG, q })}`, undefined, 200, 'dashboard', locale)).threads.filter((thread: { kind: string }) => thread.kind === 'team').map((thread: { title: string }) => thread.title)
  for (const { locale } of PLATFORM_LOCALES) {
    const { threads: [{ title }] } = await call('GET', `/api/messages?organization_id=${ORG}&kind=jobs`, undefined, 200, 'dashboard', locale)
    assert.deepEqual(await found(title, locale), [title], locale)
  }
  const title = 'Clean up after Omar’s group of 3'
  assert.deepEqual([await found('clean cabin 7 after omar checks out'), await found('omar’s'), await found('mar’s group'), await found('clean up'), await found('7’s group'), await found('omar’s group of 2')], [[title], [title], [title], [title], [], []])
  // A keyboard's straight apostrophe is the title's. A title's word counts in full, or from three letters while it is the one being typed.
  assert.deepEqual([await found("omar's group"), await found('up group'), await found('up gro'), await found('gr'), await found('roup'), await found('gro up')], [[title], [title], [title], [], [], []])
  // The dashboard's list opens an owner's on Guests and everyone else's on All, beside a conversation on that conversation's own kind; a search looks past the chosen filter.
  const inbox = async (query: Record<string, string> = {}) => {
    const { screen } = await call('GET', `/api/messages?${new URLSearchParams({ view: 'screen', org: ORG, ...query })}`, undefined, 200, 'dashboard')
    const rows = screen.layout.body.children.find((node: { id: string }) => node.id === 'inbox-list').children
    return [[...screen.layout.header.children, ...screen.layout.body.children].find((node: { id: string }) => node.id === 'inbox-filters').children.filter((node: { selected: boolean }) => node.selected).map((node: { text: string }) => node.text),
      rows.map((node: { children: { accessibility_label: string }[] }) => node.children[0]!.accessibility_label.replace(': unread', '')).sort()]
  }
  const clean = (await call('GET', `/api/messages?organization_id=${ORG}&kind=jobs`, undefined, 200, 'dashboard')).threads[0].id
  const guest = (await call('GET', `/api/messages?organization_id=${ORG}&kind=guests`, undefined, 200, 'dashboard')).threads.map((thread: { title: string }) => thread.title)
  assert.equal(guest.length, 1)
  const both = [title, ...guest].sort()
  assert.deepEqual(await inbox(), [['Guests'], guest])
  assert.deepEqual(await inbox({ kind: 'all' }), [['All'], both])
  assert.deepEqual(await inbox({ conversation_id: clean }), [['Jobs'], [title]])
  assert.deepEqual(await inbox({ q: 'omar' }), [['Guests'], both])
  // Beside the open conversation, a list whose first page ends before it holds its row too, after the newer one; the page that reaches it puts it in its place.
  const page = async (path: string) => {
    const { layout } = (await call('GET', path, undefined, 200, 'dashboard')).screen
    const find = (id: string) => layout.body.children.find((node: { id: string }) => node.id === id)
    return { ids: find('inbox-list').children.map((node: { id: string }) => node.id.split(':')[1]), more: find('inbox-more')?.action.document.endpoint as string | undefined }
  }
  const [newer, older] = (await call('GET', `/api/messages?organization_id=${ORG}`, undefined, 200, 'dashboard')).threads.map((thread: { id: string }) => thread.id)
  const listPath = `/api/messages?${new URLSearchParams({ view: 'screen', org: ORG, kind: 'all', limit: '1' })}`
  assert.deepEqual((await page(listPath)).ids, [newer])
  const beside = await page(`${listPath}&conversation_id=${older}`)
  assert.deepEqual(beside.ids, [newer, older])
  assert.deepEqual(await page(beside.more!), { ids: [older], more: undefined })
  assert.deepEqual((await page(`${listPath}&offset=1&conversation_id=${newer}`)).ids, [older])
  // So does the list of a conversation the reader has archived, whose row takes it back to Messages.
  await call('POST', `/api/messages/${clean}/archive`, { archived: true }, 200, 'dashboard')
  assert.deepEqual(await inbox({ kind: 'jobs' }), [['Jobs'], []])
  const { layout } = (await call('GET', `/api/messages?${new URLSearchParams({ view: 'screen', org: ORG, conversation_id: clean })}`, undefined, 200, 'dashboard')).screen
  const [archivedRow] = layout.body.children.find((node: { id: string }) => node.id === 'inbox-list').children
  assert.deepEqual(archivedRow.children[1].options.map((option: { action: { body: unknown } }) => option.action.body).at(-1), { archived: false })
  assert.deepEqual(await inbox({ conversation_id: clean }), [['Jobs'], [title]])
  await call('POST', `/api/messages/${clean}/archive`, { archived: false }, 200, 'dashboard')
  assert.deepEqual(await inbox({ q: 'omar', kind: 'support', unread: '1' }), [['Unread', 'Support'], both])
  assert.deepEqual(await inbox({ mailbox: 'past' }), [['Guests'], []])
  await db.prepare("UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?").bind(ORG, OWNER).run()
  assert.deepEqual(await inbox(), [['All'], both])
  assert.deepEqual(await inbox({ mailbox: 'past' }), [['All'], []])
  assert.deepEqual(await inbox({ conversation_id: clean }), [['Jobs'], [title]])
})

test('Swift InboxRowView and ConversationHeader: a help-page case is its sender’s, in the words of Blawby’s own workspace', { timeout: 120_000 }, async (t) => {
  const { db, env, run, call, send, browserCookie } = await boot(t)
  bindDatabaseEvents(db, env)
  // Blawby's own workspace as production stored it, then as the migration leaves it.
  await run(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
    VALUES ('blawby', 'Blawby', 'platform', 'blawby', '{}', 'blawby-theme-v1', 'USD', 'active', 'active', 'flat', 'service', ?, 'America/Los_Angeles')`, NOW)
  await run("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('blawby-en', 'blawby', 'en', 1, 'published')")
  const nonmember = await call('GET', '/api/messages?view=unread&organization_id=blawby', undefined, 404, 'dashboard')
  assert.equal(nonmember.data.code, 'ORGANIZATION_NOT_FOUND')
  const emptyId = await call('GET', '/api/messages?view=unread&organization_id=', undefined, 400, 'dashboard')
  assert.equal(emptyId.data.code, 'INVALID_ORGANIZATION')
  await run("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-blawby', 'blawby', ?, 'owner', 0)", OWNER)
  await run(readFileSync(new URL('../../migrations/0029_platform_workspace_vertical.sql', import.meta.url), 'utf8'))
  const sent = await send('POST', '/api/public/help/contact', {}, { name: 'Hana Host', email: 'hana@proof.example', topic: 'Calendar', message: 'My calendar is not connecting.' })
  assert.equal(sent.status, 201, await sent.clone().text())
  const { conversation_id: id } = await sent.json() as { conversation_id: string }
  const heading = ({ conversation }: { conversation: { kind: string; title: string; participants: { role: string; name: string; title: string }[] } }) =>
    [conversation.kind, conversation.title, conversation.participants.filter(person => person.role === 'guest').map(person => [person.name, person.title])]
  const listed = async (from: 'app' | 'dashboard') => (await call('GET', '/api/messages?organization_id=blawby&kind=support', undefined, 200, from)).threads.map((thread: { id: string; kind: string; title: string }) => [thread.id, thread.kind, thread.title])
  for (const from of ['app', 'dashboard'] as const) assert.deepEqual(await listed(from), [[id, 'guest', 'Hana Host']])
  assert.deepEqual(heading(await call('GET', `/api/messages/${id}`)), ['guest', 'Hana Host', [['Hana Host', 'Person']]])
  assert.deepEqual(heading(await call('GET', `/api/messages/${id}?view=thread`, undefined, 200, 'dashboard')), ['support', 'Hana Host', [['Hana Host', 'Support']]])
  const { title, thread } = await call('GET', `/api/messages/${id}/screen`, undefined, 200, 'dashboard')
  assert.deepEqual([title, heading(thread.page), thread.party, thread.party_label, thread.labels['cms.block_this_guest']], ['Hana Host', ['support', 'Hana Host', [['Hana Host', 'Support']]], 'guests', 'people', 'Block person'])
  const { screen, has_unread: platformHasUnread } = await call('GET', '/api/messages?view=screen&org=platform', undefined, 200, 'dashboard')
  assert.deepEqual(screen.layout.header.children.find((node: { id: string }) => node.id === 'inbox-filters').children.map((node: { text: string }) => node.text), ['All', 'Unread', 'People', 'Support', 'Team', 'Jobs'])
  const { has_unread: innHasUnread } = await call('GET', `/api/messages?organization_id=${ORG}`, undefined, 200, 'dashboard')
  assert.deepEqual([platformHasUnread, innHasUnread], [true, false])
  const browserBadge = await send('GET', '/api/messages?view=unread&organization_id=blawby', { cookie: browserCookie })
  assert.equal(browserBadge.status, 200, await browserBadge.clone().text())
  assert.deepEqual(await browserBadge.json(), { has_unread: platformHasUnread })
  assert.deepEqual(await call('GET', `/api/messages?view=unread&organization_id=${ORG}`, undefined, 200, 'dashboard'), { has_unread: innHasUnread })
  assert.deepEqual(await call('GET', '/api/messages?view=unread'), {
    account_has_unread: false,
    organizations: [{ organization_id: 'blawby', has_unread: platformHasUnread }, { organization_id: ORG, has_unread: innHasUnread }],
    badge_count: 1,
  })
  assert.deepEqual((await readWorkspaceInbox(db, 'blawby', { locale: 'en', userId: OWNER, kind: 'support', limit: 10, offset: 0 })).threads.map(row => [row.id, row.kind, row.title]), [[id, 'support', 'Hana Host']])
  const searchPath = (slug: string) => `/api/dashboard/search?${new URLSearchParams({ org: slug, q: 'My calendar is not connecting' })}`
  const search = async (slug: string) => {
    const { results } = await call('GET', searchPath(slug), undefined, 200, 'dashboard')
    return (results as Array<{ type: string; path: string; snippet: string }>)
      .filter(result => result.type === 'thread').map(({ path, snippet }) => [path, snippet])
  }
  assert.deepEqual(await search('platform'), [[`/dashboard/platform/messages/${id}`, 'My calendar is not connecting.']])
  assert.deepEqual(await search(ORG), [])
  await run("UPDATE member SET role = 'member' WHERE id = 'm-blawby'")
  const denied = await call('GET', searchPath('platform'), undefined, 404, 'dashboard')
  assert.deepEqual(denied, { status: 404, message: 'Not found or access denied' })
})

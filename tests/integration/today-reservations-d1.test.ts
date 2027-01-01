import assert from 'node:assert/strict'
import test from 'node:test'
import { captureEvents } from './support/events.ts'
import { Miniflare } from 'miniflare'
import { hashPassword } from 'better-auth/crypto'
import { setTokenUtil } from 'better-auth/oauth2'
import { createParser } from 'eventsource-parser'
import { H3, H3Event } from 'h3'
import { useStorage } from 'nitro/storage'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import { createProduct, setProductPublication } from '../../server/utils/product-management.ts'
import { createSession, listBookableSessions, setProductBookingConfig } from '../../server/utils/availability.ts'
import { createProductBooking } from '../../server/domain/product-bookings.ts'
import { createTables } from './support/table-product.ts'
import { cancelStay, createStay, createStayRequest, quoteStay, readPublicStayHome, recordStayPayment, stayCheckoutPolicy, updateStay, updateStayHome, type StayAccess } from '../../server/domain/stays.ts'
import { recordDepositEntry, setBookingDeposit } from '../../server/domain/deposit-changes.ts'
import { writeMemberScheduling } from '../../server/domain/member-scheduling.ts'
import { addHomePhotos } from './support/home-photos.ts'
import { setListingAccess } from '../../server/domain/conversation-participants.ts'
import { createPost } from '../../server/utils/post-management.ts'
import { publishPost } from '../../server/utils/social-publication.ts'
import { sendGuestThreadReply } from '../../server/domain/guest-threads/operations.ts'
import { resolveOrganizationMembership } from '../../server/utils/member-access.ts'
import { listOpportunities } from '../../server/domain/opportunities.ts'
import { changeBooking } from '../../server/domain/guest-threads/booking-changes.ts'
import { expireDueTasks } from '../../server/domain/tasks.ts'
import { saveMessageTemplate } from '../../server/domain/guest-messaging.ts'
import { sendDueOutbox } from '../../server/domain/scheduled-guest-messages.ts'
import { layoutDocumentSchema, type DashboardLayout, type DashboardLayoutNode } from '../../shared/dashboard-layout.ts'
import { handleTaskTools, TASK_TOOLS } from '../../server/utils/mcp-tools/tasks.ts'
import type { McpExecutorContext } from '../../server/utils/mcp-tools/execution.ts'
import threadScreenRoute from '../../server/api/messages/[conversation_id]/screen.get.ts'
import { addLocalDays, formatTimestamp, localDateAt, localDateTimeToInstant } from '../../utils/timezone.ts'
import type { BusinessToday, TodayCategory, TodayItem, TodayRange } from '../../shared/dashboard-today.ts'
import type { OpportunityView } from '../../server/domain/opportunities.ts'
import todayRoute from '../../server/api/dashboard/today.get.ts'
import messagesRoute from '../../server/api/messages/index.get.ts'
import { readDashboardAnswer } from '../../server/utils/dashboard-first-paint.ts'
import { resolveRequestTenant } from '../../server/utils/tenant-resolution.ts'
import appVersion from '../../server/middleware/00.app-version.ts'
import accountOrganizationsRoute from '../../server/api/account/organizations.get.ts'
import { prepareToday } from '../../server/domain/today.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen.ts'
import { bookingScreenEndpoint, teamScreenEndpoint } from '../../shared/catalog-routes.ts'
import { CONVERSATION_LEVEL_ID, resolveDashboardLevels, resolveDashboardRoute } from '../../shared/dashboard-route.ts'
import { todayScreenResponseSchema } from '../../shared/today-screen.ts'
import { loadConversationPage } from '../../server/domain/conversation-history.ts'
import { getRequestDataMetrics } from '../../server/utils/request-metrics.ts'
import bookingsRoute from '../../server/api/dashboard/bookings/index.get.ts'
import bookingRoute from '../../server/api/dashboard/bookings/[booking_id].get.ts'
import calendarRoute from '../../server/api/dashboard/bookings/calendar.get.ts'
import createTaskRoute from '../../server/api/organizations/[organization_id]/tasks/index.post.ts'
import completeTaskRoute from '../../server/api/organizations/[organization_id]/tasks/[task_id]/complete.post.ts'
import taskFormRoute from '../../server/api/organizations/[organization_id]/tasks/form.get.ts'
import mcpRoute from '../../server/api/mcp.ts'
import { publicCacheRevision } from '../../server/utils/edge-cache.ts'
import { listQa } from '../../server/utils/location-qa.ts'
import { readFileSync } from 'node:fs'
import { readDashboardSource } from '../ios-contract/dashboard-source.ts'
import { applySchema } from './support/schema.ts'

// Today's cards are the business's own bookings, read from the stored booked
// records in one round trip, with the welcome as the card's action for each
// upcoming booking whose client has not heard from the business and whose host
// wrote preparation for it. Every booking here is made through the operation
// a guest or the business makes it with; nothing a card shows is inserted.

const OWNER = 'today-owner'
const ZONE = 'America/Los_Angeles'
const PASSWORD = 'TodayReservationsProof123!'
const ORGS = { law: 'service', studio: 'experience', inn: 'lodging', bistro: 'restaurant' } as const
type Org = keyof typeof ORGS
type Today = BusinessToday & {
  website?: { address: string; preview_url: string; action: { type: string; to: string } } | null
  tasks?: { id: string; tasks: { id: string; kind: string; status: string }[] }[]
  opportunities?: OpportunityView[]
  opportunity_issues?: string[]
}

async function boot(calendarInstant?: Date, overrides?: Partial<CloudflareEnv>) {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'today-reservations-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, AI: { type: 'ai' }, ORGANIZATION_CACHE: { type: 'kv' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'today-reservations-proof', exportName: 'Hub' } },
  } }] })
  const db = await runtime.getD1Database('DB')
  const events = captureEvents()
  const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: events.binding, BETTER_AUTH_SECRET: 'today-reservations-proof-secret-long-enough', BETTER_AUTH_URL: 'https://proof.example',
    STRIPE_SECRET_KEY: 'sk_test_no_provider_requests', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', NUXT_PUBLIC_HELP_URL: 'https://proof.example/help', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'today-reservations-reply-secret',
    PREVIEW_SECRET: 'today-reservations-preview-proof-secret', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only', ...overrides } as CloudflareEnv
  await applySchema(db)
  await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Owner', 'owner@proof.example', 1, 0, 0)").bind(OWNER).run()
  await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('owner-account', ?, 'credential', ?, ?, 0, 0)").bind(OWNER, OWNER, await hashPassword(PASSWORD)).run()
  // Every day 08:00–22:00, so a reservation or a session can be booked on any day.
  const hours = JSON.stringify({ periods: Array.from({ length: 7 }, (_, day) => ({ open: { day, hour: 8, minute: 0 }, close: { day, hour: 22, minute: 0 } })) })
  for (const [slug, vertical] of Object.entries(ORGS)) {
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, ?, ?, ?, '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', ?, '2026-01-01T00:00:00.000Z', ?)`).bind(slug, slug, slug, slug, vertical, ZONE).run()
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES (?, ?, 'en', 1, 'published')").bind(`${slug}-en`, slug).run()
    await db.prepare("INSERT INTO organization_domains (id, organization_id, domain, type, role, status) VALUES (?, ?, ?, 'custom', 'canonical', 'active')").bind(`${slug}-domain`, slug, `${slug}.proof.example`).run()
    await db.prepare('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, \'owner\', 0)').bind(`${slug}-owner`, slug, OWNER).run()
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, opening_hours, latitude, longitude, created_at, updated_at)
      VALUES (?, ?, 'main', ?, 'active', ?, ?, ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`).bind(`${slug}-site`, slug, `${slug} office`, ZONE, hours, slug === 'inn' ? 8.052 : null, slug === 'inn' ? 98.898 : null).run()
  }
  const request = () => Object.assign(new Request('https://proof.example/api/mcp'), { runtime: { cloudflare: { env } } })
  const auth = createAuth(env)
  const signed = await auth.api.signInEmail({ body: { email: 'owner@proof.example', password: PASSWORD }, asResponse: true })
  assert.equal(signed.status, 200)
  const token = signed.headers.get('set-auth-token')
  assert.ok(token)
  const cookie = [...new Map(signed.headers.getSetCookie().map(value => { const pair = value.split(';')[0]!; return [pair.slice(0, pair.indexOf('=')), pair] })).values()].join('; ')
  const app = new H3()
  let documentEvent: H3Event | undefined
  app.use(event => {
    documentEvent = event
    if (calendarInstant && event.url.pathname === '/api/dashboard/bookings/calendar') event.context.__requestNow = calendarInstant
  })
  app.get('/api/dashboard/today', todayRoute)
  app.get('/api/account/organizations', accountOrganizationsRoute)
  app.get('/api/dashboard/catalog', catalogRoute)
  app.get('/api/dashboard/bookings', bookingsRoute)
  app.get('/api/dashboard/bookings/:booking_id', bookingRoute)
  app.get('/api/dashboard/bookings/calendar', calendarRoute)
  app.get('/api/messages/:conversation_id/screen', threadScreenRoute)
  app.get('/api/organizations/:organization_id/tasks/form', taskFormRoute)
  app.post('/api/organizations/:organization_id/tasks', createTaskRoute)
  app.post('/api/organizations/:organization_id/tasks/:task_id/complete', completeTaskRoute)
  const today = async (org: Org, range: 'today' | 'upcoming', native = false): Promise<Today> => {
    const headers = new Headers({ origin: 'https://proof.example' })
    if (native) headers.set('authorization', `Bearer ${token}`)
    else headers.set('cookie', cookie)
    const response = await app.request(Object.assign(new Request(`https://proof.example/api/dashboard/today?org=${org}&range=${range}`, { headers }),
      { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(response.status, 200, await response.clone().text())
    return await response.json() as Today
  }
  return { runtime, db, env, events, app, token, cookie, event: () => new H3Event(request()), metrics: () => {
    assert.ok(documentEvent)
    return getRequestDataMetrics(documentEvent)
  }, today }
}

test('MCP refreshes the dashboard once per save and advances the site revision for website settings but not Ads', async (t) => {
  const { runtime, db, env, events, app, cookie, event } = await boot(undefined, {
    GOOGLE_CLIENT_ID: 'local-client', GOOGLE_IOS_CLIENT_ID: 'local-ios-client', GOOGLE_CLIENT_SECRET: 'local-client-secret',
    GOOGLE_ADS_DEVELOPER_TOKEN: 'local-developer-token',
  })
  t.after(() => runtime.dispose())
  const token = await setTokenUtil('local-access-token', await createAuth(env).$context)
  await db.batch([
    db.prepare("INSERT INTO account (id, accountId, providerId, userId, accessToken, createdAt, updatedAt) VALUES ('google-link', 'google-owner', 'google', ?, ?, 0, 0)").bind(OWNER, token),
    db.prepare("INSERT INTO organization_integrations (id, organization_id, provider, account_id, target_id, target_name, revision) VALUES ('ads', 'studio', 'google_ads', 'google-link', '1234567890', 'Studio Ads', 'initial')"),
    db.prepare("INSERT INTO subscription (id, plan, referenceId, status) VALUES ('studio-plan', 'business', 'studio', 'active')"),
  ])
  const publications: { type: string; organization_id: string }[] = []
  const hubs = env.GUEST_INBOX_HUBS!
  let hubStatus = 204
  env.GUEST_INBOX_HUBS = {
    idFromName: (name: string) => hubs.idFromName(name),
    get: () => ({ fetch: async (_url: string, init: RequestInit) => {
      publications.push(JSON.parse(String(init.body)))
      return new Response(null, { status: hubStatus })
    } }),
  } as unknown as typeof hubs
  const resourceName = 'customers/1234567890/adGroups/12'
  let providerStatus = 200
  const provider = t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    assert.match(String(input), /^https:\/\/googleads\.googleapis\.com\/v\d+\/customers\/1234567890\/googleAds:mutate$/)
    assert.equal(init?.method, 'POST')
    assert.deepEqual(JSON.parse(String(init?.body)), {
      mutateOperations: [{ adGroupOperation: { update: { resourceName, status: 'PAUSED' }, updateMask: 'status' } }],
    })
    return providerStatus === 200
      ? Response.json({ mutateOperationResponses: [{ adGroupResult: { resourceName } }] })
      : Response.json({ error: { message: 'Change denied' } }, { status: providerStatus })
  })
  app.post('/api/mcp', mcpRoute)
  let id = 0
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await app.request(Object.assign(new Request('https://proof.example/api/mcp', {
      method: 'POST', headers: { cookie, host: 'proof.example', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: { organization_id: 'studio', ...args } } }),
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const body = await response.text()
    assert.equal(response.status, 200, body)
    const messages: string[] = []
    if (response.headers.get('content-type')?.includes('text/event-stream')) {
      createParser({ onEvent: ({ data }) => messages.push(data) }).feed(body)
    } else messages.push(body)
    const reply = messages.map(message => JSON.parse(message)).find(message => message.id === id)
    assert.ok(reply?.result, body)
    return reply.result
  }

  const revision = () => publicCacheRevision(event(), db, 'studio')
  const before = await revision()
  const published = await call('create_qa', { question: 'Are classes available?', answer: 'Yes.', status: 'published' })
  assert.ok(published.structuredContent, JSON.stringify(published))
  assert.equal(published.structuredContent.created, true)
  const [qa] = await listQa(db, 'studio', null, true)
  assert.deepEqual([qa?.id, qa?.question, qa?.answer], [published.structuredContent.id, 'Are classes available?', 'Yes.'])
  const baseline = await revision()
  assert.notEqual(baseline, before)
  assert.equal(await db.prepare("SELECT reason FROM public_resource_cache_invalidations WHERE id = ?").bind(baseline).first('reason'), 'write-through-purge')
  const auditCount = () => db.prepare("SELECT count(*) AS count FROM activity_entries WHERE organization_id = 'studio' AND event_name = 'google_ads.ad_group_updated'").first('count')
  const writeAd = () => call('update_google_ads_ad_group', { ad_group_id: '12', status: 'PAUSED' })
  const saved = await writeAd()
  assert.deepEqual(saved.structuredContent, { ad_group_id: '12', resource_names: [resourceName] }, JSON.stringify(saved))
  assert.equal(await auditCount(), 1)
  assert.equal(await revision(), baseline)
  assert.deepEqual(publications.map(({ type, organization_id }) => ({ type, organization_id })), [
    { type: 'business.changed', organization_id: 'studio' },
    { type: 'business.changed', organization_id: 'studio' },
  ])
  const attribution = events.pending.at(-1)?.body
  assert.ok(attribution?.type === 'mcp.telemetry')
  assert.equal(attribution.record.organization_id, 'studio')

  providerStatus = 400
  const refused = await writeAd()
  assert.equal(refused.isError, true)
  assert.match(refused.content[0].text, /Change denied/)
  assert.equal(await auditCount(), 1)
  assert.equal(publications.length, 2)

  providerStatus = 200
  hubStatus = 503
  const refreshFailed = await writeAd()
  assert.equal(refreshFailed.isError, true)
  const error = JSON.parse(refreshFailed.content[0].text)
  assert.equal(error.code, 'DASHBOARD_PUBLICATION_FAILED')
  assert.equal(error.committed, true)
  assert.equal(error.organization_id, 'studio')
  assert.equal(error.message, 'The change was saved, but open dashboards could not be updated. Reload before retrying.')
  assert.equal(await auditCount(), 2)

  await db.prepare("CREATE TRIGGER reject_ads_audit BEFORE INSERT ON activity_entries WHEN NEW.event_name = 'google_ads.ad_group_updated' BEGIN SELECT RAISE(ABORT, 'reject audit'); END").run()
  const auditFailed = await writeAd()
  assert.equal(auditFailed.isError, true)
  const auditError = JSON.parse(auditFailed.content[0].text)
  assert.equal(auditError.code, 'GOOGLE_ADS_ACTIVITY_WRITE_FAILED')
  assert.equal(auditError.committed, true)
  assert.equal(await auditCount(), 2)
  assert.equal(await revision(), baseline)
  assert.equal(provider.mock.callCount(), 4)

  hubStatus = 204
  const revisionCount = () => db.prepare("SELECT count(*) AS total FROM public_resource_cache_invalidations WHERE organization_id = 'studio'").first<number>('total')
  const rows = await revisionCount()
  const sent = publications.length
  const website = await call('update_organization_settings', { font_preset: 'mali' })
  assert.equal(website.structuredContent?.saved_fields?.font_preset, 'mali', JSON.stringify(website))
  assert.equal(await db.prepare("SELECT json_extract(settings_json, '$.config.font_preset') AS font FROM organization WHERE id = 'studio'").first('font'), 'mali')
  assert.notEqual(await revision(), baseline)
  assert.deepEqual({ revisions: (await revisionCount())! - rows!, notices: publications.length - sent }, { revisions: 1, notices: 1 })
})

/** A scheduled offering at the organization's site, with a session on `day` at 10:00. */
async function offering(db: D1Database, env: CloudflareEnv, org: Org, input: { kind: 'service' | 'experience'; name: string; details?: Record<string, unknown>; day: string }) {
  const product = await createProduct(db, { env, organizationId: org, actor: { actorId: OWNER }, product: {
    kind: input.kind, name: input.name, ...(input.details ? { details: input.details } : {}),
    variants: [{ name: 'Standard', prices: [{ unit_amount: 0, currency: 'USD', type: 'one_time' }] }],
  } })
  // The place and publication are the owner's separate decisions with their own readiness rules; the booking path reads the stored flags.
  await db.prepare('INSERT INTO product_locations (organization_id, product_id, location_id, active, published, created_by, updated_by) VALUES (?, ?, ?, 1, 1, ?, ?)').bind(org, product.id, `${org}-site`, OWNER, OWNER).run()
  // A consultation is held by an attorney, in their own working hours.
  if (input.kind === 'service') await db.prepare(`INSERT INTO member_scheduling (member_id, organization_id, public_name, public_approved, timezone, weekly_json, time_off_json, updated_at, updated_by)
    VALUES (?, ?, 'Attorney Owner', 1, ?, ?, '[]', ?, ?) ON CONFLICT DO NOTHING`).bind(`${org}-owner`, org, ZONE, JSON.stringify([0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '00:00', end: '23:59' }))), new Date().toISOString(), OWNER).run()
  await setProductBookingConfig(db, { organizationId: org, productId: product.id, actorId: OWNER, env, patch: { duration_minutes: 60, default_capacity: 6, confirmation_mode: 'instant',
    ...(input.kind === 'service' ? { scheduling_mode: 'provider', assigned_member_id: `${org}-owner` } : { scheduling_mode: 'business', assigned_member_id: `${org}-owner` }) } })
  await db.prepare('INSERT INTO product_publications (organization_id, product_id, published, created_by, updated_by) VALUES (?, ?, 1, ?, ?)').bind(org, product.id, OWNER, OWNER).run()
  const startsAt = localDateTimeToInstant(input.day, '10:00', ZONE, 'compatible').toISOString()
  const [session] = await createSession(db, { env, organizationId: org, productId: product.id, locationId: `${org}-site`, startsAt, endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString(), actorId: OWNER, idempotencyKey: `${product.id}-session` })
  return { product, session: session!, startsAt }
}

/**
 * The bundled dashboard's own Today and Add task decoders. The released clients
 * use a strict layout schema, including on the links below a filtered list.
 */
async function releasedTaskSchema(screen: 'form' | 'today'): Promise<{ safeParse(value: unknown): { error?: { issues: unknown[] } } }> {
  // ios/dashboard-revision in blawby-ios-app contract/1.9.6-74.
  const revision = readFileSync(new URL('../ios-contract/dashboard-revision', import.meta.url), 'utf8').trim()
  return readDashboardSource(revision, async directory => {
    if (screen === 'today') return (await import(`${directory}/shared/today-screen.ts`)).todayScreenResponseSchema
    return (await import(`${directory}/shared/task-form.ts`)).taskFormSchema
  })
}

const operator = (key: string) => ({ userId: OWNER, idempotencyKey: key, source: 'operator', externalReference: null, guestAcknowledgement: false })

test('Today shows every booking type as one card for its own business, with the welcome as its action only where it applies', { timeout: 180_000 }, async () => {
  const { runtime, db, env, events, app, token, cookie, event, metrics, today } = await boot()
  try {
    app.use(appVersion)
    const nativeToday = await today('bistro', 'today', true)
    assert.ok(nativeToday.website)
    assert.equal(nativeToday.website.address, 'https://bistro.proof.example/')
    assert.equal(nativeToday.website.action.type, 'visit')
    assert.equal(nativeToday.website.action.to, 'https://bistro.proof.example/?view=public')
    assert.ok(new URL(nativeToday.website.preview_url).searchParams.get('preview_token'))
    assert.deepEqual(nativeToday.opportunities?.map(step => step.title), ['Blawby Payments', 'Add your first dish', 'Add photos of “bistro office”'])
    assert.deepEqual(nativeToday.opportunity_issues, [])
    const nativeUpcoming = await today('bistro', 'upcoming', true)
    assert.equal(nativeUpcoming.website, null)
    assert.deepEqual(nativeUpcoming.tasks, [])
    assert.deepEqual(nativeUpcoming.opportunities?.map(step => step.title), ['Blawby Payments', 'Add your first dish', 'Add photos of “bistro office”'])
    assert.equal((await today('bistro', 'today')).website?.address, nativeToday.website.address)
    // Today's Add task form decodes in the released apps' own schema.
    const taskForm = await app.request(Object.assign(new Request('https://proof.example/api/organizations/bistro/tasks/form?range=today', { headers: { origin: 'https://proof.example', authorization: `Bearer ${token}` } }),
      { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(taskForm.status, 200, await taskForm.clone().text())
    assert.deepEqual((await releasedTaskSchema('form')).safeParse(await taskForm.json()).error?.issues ?? [], [])

    const localToday = localDateAt(new Date(), ZONE)
    const inTwoDays = addLocalDays(localToday, 2), inThreeDays = addLocalDays(localToday, 3)

    // A legal consultation with preparation, and one without.
    const preparation = 'Gather any existing will or trust documents and a list of your assets.'
    const estate = await offering(db, env, 'law', { kind: 'service', name: 'Estate Planning Consultation', day: inTwoDays,
      details: { preparation, what_to_bring: ['Photo ID', 'Current will'] } })
    const intake = await offering(db, env, 'law', { kind: 'service', name: 'Initial Case Review', day: inThreeDays })
    const book = async (org: Org, slug: string, sessionId: string, guest: string, party: number, key: string) => {
      const created = await createProductBooking(event(), { organizationId: org, slug, financialWritesAllowed: false, operator: operator(key),
        body: { guest_name: guest, guest_email: `${key}@proof.example`, product_session_id: sessionId, party_size: party } })
      assert.equal(created.status, 201, JSON.stringify(created.body))
      return created.body.conversation_id as string
    }
    const evaConsultation = await book('law', estate.product.slug, estate.session.id, 'Eva Ortiz', 1, 'eva-consultation')
    const ianConsultation = await book('law', intake.product.slug, intake.session.id, 'Ian Reed', 1, 'ian-consultation')

    // An experience with only something to bring.
    const pottery = await offering(db, env, 'studio', { kind: 'experience', name: 'Wheel Throwing Class', day: inTwoDays, details: { what_to_bring: ['Clothes that can get muddy'] } })
    await book('studio', pottery.product.slug, pottery.session.id, 'Bruno Silva', 3, 'bruno-class')

    // A home whose arrival guide has directions and wifi.
    const manager: StayAccess = { organizationId: 'inn', actorId: OWNER, manage: true }
    const home = await createProduct(db, { env, organizationId: 'inn', actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Seaview Cottage', variants: [{ name: 'Night', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'inn-site', check_in_time: '16:00', check_out_time: '10:00', max_guests: 6, min_nights: 1, assigned_member_id: 'inn-owner' },
    } })
    const directions = 'Take the coast road past the lighthouse; the cottage is the blue door.'
    await updateStayHome(env, db, manager, home.id, { directions, wifi_network: 'Seaview', wifi_password: 'saltwater' })
    const stay = await createStay(db, env, manager, { product_id: home.id, idempotency_key: 'diana-stay', check_in_date: inTwoDays, check_out_date: addLocalDays(inTwoDays, 3),
      adults: 2, children: 0, guest_name: 'Diana Lee', guest_email: 'diana@proof.example', guest_phone: '+12025550101', total_minor: 45_000 })
    assert.ok(stay.conversation_id, 'a stay with a guest email has a conversation')
    await events.runNext(env, 'stay.changed')

    // A table reservation: a booking of the bistro's tables at 18:00.
    const tables = await createTables(db, env, { organizationId: 'bistro', locationId: 'bistro-site', actorId: OWNER, memberId: 'bistro-owner', name: 'Bistro table',
      durationMinutes: 90, seats: 20, open: '17:00', lastSeating: '20:00' })
    const evening = localDateTimeToInstant(inTwoDays, '18:00', ZONE, 'compatible').toISOString()
    const seating = (await listBookableSessions(db, { env, organizationId: 'bistro', productId: tables.id, fromInstant: evening, toInstant: new Date(Date.parse(evening) + 1).toISOString() }))[0]
    assert.equal(seating?.starts_at, evening)
    const table = await createProductBooking(event(), { organizationId: 'bistro', slug: tables.slug, financialWritesAllowed: false, operator: operator('nora-table'),
      body: { guest_name: 'Nora Park', guest_email: 'nora@proof.example', guest_phone: '+66812345679', product_session_id: seating!.id, party_size: 4 } })
    assert.equal(table.status, 201, JSON.stringify(table.body))

    // The native calendar's explicit location filter reads the same persisted booking.
    for (const [org, location, expected] of [['bistro', 'bistro-site', [table.body.booking_id]], ['bistro', 'law-site', []], ['inn', 'inn-site', [stay.id]], ['inn', 'bistro-site', []]] as const) {
      const response = await app.request(Object.assign(new Request(`https://proof.example/api/dashboard/bookings?org=${org}&from=${inTwoDays}&to=${inThreeDays}&location_id=${location}`, {
        headers: { authorization: `Bearer ${token}` },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      const result = await response.json() as { bookings: Array<{ booking_id: string }> }
      assert.deepEqual(result.bookings.map(booking => booking.booking_id), expected)
    }

    const law = await today('law', 'upcoming'), studio = await today('studio', 'upcoming'), inn = await today('inn', 'upcoming'), bistro = await today('bistro', 'upcoming')
    const shape = (card: TodayItem) => ({ id: card.id, headline: card.headline, line: card.line, action: card.action, to: card.to })
    // These reads, like the released iOS app's, do not say the viewer's zone, so each time names the home's.
    const visit = (instant: string) => `${new Intl.DateTimeFormat('en', { timeZone: ZONE, weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(instant))} · ${new Intl.DateTimeFormat('en', { timeZone: ZONE, hour: 'numeric', minute: '2-digit', timeZoneName: 'shortGeneric' }).format(new Date(instant))}`
    const record = async (conversationId: string) => String(await db.prepare('SELECT booking_id FROM conversations WHERE id = ?').bind(conversationId).first('booking_id'))
    const [evaBooking, ianBooking] = await Promise.all([record(evaConsultation), record(ianConsultation)])

    // A card about one person shows them, a class everyone booked into it.
    assert.deepEqual([...law.cards, ...bistro.cards, ...studio.cards].map(card => card.guest?.initial ?? null), ['E', 'I', 'N', null])
    // Each business sees its own bookings and nothing of another's, in the business's own word.
    assert.deepEqual(law.cards.map(shape), [
      { id: `booking:${evaBooking}`, headline: 'Eva has a consultation', line: 'Estate Planning Consultation · law office', action: { title: 'Share how to prepare', detail: '', icon: 'i-lucide-messages-square' }, to: `/dashboard/law/messages/${evaConsultation}/reservation/${evaBooking}?pane=beside` },
      { id: `booking:${ianBooking}`, headline: 'Ian has a consultation', line: 'Initial Case Review · law office', action: { title: 'Say hello to your client', detail: '', icon: 'i-lucide-messages-square' }, to: `/dashboard/law/messages/${ianConsultation}/reservation/${ianBooking}?pane=beside` },
    ])
    assert.deepEqual([law.title, law.cards[0]!.when], ['You have 2 upcoming consultations', visit(estate.startsAt)])
    // A class is one card for everyone booked into it, and opens the date's own conversation to write to them all.
    const classConversation = String(await db.prepare("SELECT id FROM conversations WHERE kind = 'session' AND product_session_id = ?").bind(pottery.session.id).first('id'))
    assert.deepEqual(studio.cards.map(shape), [
      { id: `class:${pottery.session.id}`, headline: 'Wheel Throwing Class', line: 'studio office · 3 guests', action: { title: 'Message guests', detail: '', icon: 'i-lucide-messages-square' },
        to: `/dashboard/studio/messages/${classConversation}` },
    ])
    assert.equal(studio.title, 'You have 1 upcoming class')
    // On web the same card's conversation says which Today to go back to.
    const studioWeb = await app.request(Object.assign(new Request('https://proof.example/api/dashboard/today?org=studio&range=upcoming&document=true', {
      headers: { cookie, origin: 'https://proof.example' },
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const classCard = todayScreenResponseSchema.parse(await studioWeb.json()).screen.layout.body.children?.flatMap(node => node.children ?? [])
      .find(node => node.id === `today-item:class:${pottery.session.id}`)
    const classAction = classCard?.action ?? classCard?.children?.[0]?.action
    assert.equal(classAction?.kind === 'route' && classAction.to, `/dashboard/studio/messages/${classConversation}?back=%2Fdashboard%2Fstudio%3Frange%3Dupcoming`)
    // The owner looks after the home, so the clean after Diana's stay is theirs too, on its own day.
    const turnover = String(await db.prepare("SELECT id FROM tasks WHERE kind = 'turnover' AND subject_id = ?").bind(stay.id).first('id'))
    const turnoverConversation = await db.prepare("SELECT id FROM conversations WHERE organization_id = 'inn' AND kind = 'team' AND booking_id = ?").bind(stay.id).first<string>('id')
    assert.ok(turnoverConversation)
    const turnoverPath = `/dashboard/inn/messages/${turnoverConversation}`
    const nativeInn = await today('inn', 'upcoming', true)
    const nativeTurnover = nativeInn.tasks?.flatMap(section => section.tasks).find(task => task.id === turnover)
    assert.ok(nativeTurnover)
    assert.equal(nativeTurnover.kind, 'turnover')
    assert.equal(nativeTurnover.status, 'open')
    assert.deepEqual(inn.cards.map(shape), [
      { id: `booking:${stay.id}`, headline: 'Diana’s group of 2 checks in', line: 'Seaview Cottage', action: { title: 'Share info about your place', detail: '', icon: 'i-lucide-messages-square' }, to: `/dashboard/inn/messages/${stay.conversation_id}/reservation/${stay.id}?pane=beside` },
      // The owner's own clean opens the job's conversation, where its Done is.
      { id: `task:${turnover}`, headline: 'Clean up after Diana’s group of 2', line: 'Seaview Cottage', action: { title: 'Open the job', detail: '', icon: 'i-lucide-brush-cleaning' },
        to: turnoverPath },
    ])
    assert.equal(inn.title, 'You have 1 upcoming reservation and 1 upcoming cleaning job')
    const shortDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
    const night = (date: string) => shortDay.format(new Date(`${date}T00:00:00Z`))
    assert.equal(inn.cards[0]!.when, `${night(inTwoDays)} – ${night(addLocalDays(inTwoDays, 3))}`)
    const readDocument = async (path: string, headers: Record<string, string> = { authorization: `Bearer ${token}`, origin: 'https://proof.example' }) => {
      const response = await app.request(Object.assign(new Request(new URL(path, 'https://proof.example'), {
        headers,
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      return await response.json()
    }
    const upcomingPath = '/api/dashboard/today?org=inn&range=upcoming&document=true'
    const upcomingItem = (layout: DashboardLayout, id: string) => layout.body.children
      ?.find(node => node.id === 'today-list')?.children?.find(node => node.id === `today-item:${id}`)
    const reservationId = `booking:${stay.id}`
    const reservationLink = (layout: DashboardLayout) => {
      const card = upcomingItem(layout, reservationId)
      assert.ok(card?.style && card.children && card.action?.kind === 'route')
      assert.equal(card.role, 'listitem')
      assert.equal(card.accessibility_label, inn.cards[0]!.headline)
      assert.equal(card.action.presentation, 'page')
      assert.equal(layout.styles[card.style]?.align, 'stretch')
      assert.equal(card.children.length, 1)
      const [lead] = card.children
      assert.ok(lead?.children)
      assert.equal(lead.kind, 'column')
      assert.equal(lead.style, 'card_lead')
      assert.equal(lead.action, undefined)
      assert.equal(lead.role, undefined)
      assert.equal(lead.accessibility_label, undefined)
      assert.equal(layout.styles[lead.style]?.align, 'center')
      assert.equal(layout.styles[lead.style]?.fill_width, true)
      assert.deepEqual(lead.children.map(node => node.id), ['when', 'guest-initial', 'title', 'line', 'divider', 'action'].map(part => `${part}:${reservationId}`))
      assert.equal(lead.children.at(-1)?.action, undefined)
      return card.action
    }
    const upcomingDocument = await readDocument(upcomingPath, { cookie })
    const upcomingLayout = todayScreenResponseSchema.parse(upcomingDocument).screen.layout
    const upcomingBack = '/dashboard/inn?range=upcoming'
    const reservationPath = `/dashboard/inn/messages/${stay.conversation_id}/reservation/${stay.id}?pane=beside`
    assert.equal(reservationLink(upcomingLayout).to, `${reservationPath}&${new URLSearchParams({ back: upcomingBack })}`)
    const turnoverAction = upcomingItem(upcomingLayout, `task:${turnover}`)?.action
    assert.ok(turnoverAction?.kind === 'route')
    const [turnoverPost] = await db.prepare("SELECT id FROM messages WHERE conversation_id = ? AND json_extract(payload_json, '$.job.task_id') = ?").bind(turnoverConversation, turnover).all<{ id: string }>().then(result => result.results)
    assert.ok(turnoverPost)
    assert.equal(turnoverAction.to, `${turnoverPath}?${new URLSearchParams({ back: upcomingBack, message_id: turnoverPost.id })}`)
    assert.equal(resolveDashboardRoute(turnoverAction.to)?.over, upcomingBack)
    const upcomingHeading = upcomingLayout.body.children?.find(node => node.id === 'today-title')
    assert.ok(upcomingHeading?.children)
    assert.equal(upcomingHeading?.role, 'heading')
    assert.deepEqual(upcomingHeading.children.map(part => part.text), ['You have ', '1 upcoming reservation', ' and ', '1 upcoming cleaning job'])
    const countLinks = upcomingHeading.children.filter(part => part.action !== undefined)
    assert.deepEqual(countLinks.map(part => part.accessibility_label), ['1 upcoming reservation', '1 upcoming cleaning job'])
    const reservationCount = countLinks[0]!.action
    assert.ok(reservationCount?.kind === 'route')
    const todayInZone = localDateAt(new Date(), ZONE)
    const calendarTo = '/dashboard/inn/calendar?' + new URLSearchParams({ view: 'homes', from: todayInZone, to: addLocalDays(todayInZone, 30), back: upcomingBack })
    assert.equal(reservationCount.to, calendarTo)
    const calendar = resolveDashboardRoute(reservationCount.to)
    assert.ok(calendar)
    assert.equal(calendar.over, upcomingBack)
    const calendarDocument = await readDocument(calendar.documentPath, { cookie })
    assert.equal(calendarDocument.business_calendar.view, 'homes')
    const cleanCount = countLinks[1]!.action
    assert.ok(cleanCount?.kind === 'route' && cleanCount.document?.kind === 'agenda')
    assert.equal(cleanCount.to, '/dashboard/inn?range=upcoming&category=clean')
    const endpoint = new URL(cleanCount.document.endpoint, 'https://proof.example')
    assert.equal(endpoint.pathname, '/api/dashboard/today')
    assert.deepEqual(['org', 'document', 'range', 'category'].map(key => endpoint.searchParams.get(key)), ['inn', 'true', 'upcoming', 'clean'])
    const layout = todayScreenResponseSchema.parse(await readDocument(cleanCount.document.endpoint, { cookie })).screen.layout
    assert.equal(layout.body.children?.find(node => node.id === 'today-title')?.text, 'You have 1 upcoming cleaning job')
    const cards = layout.body.children?.filter(node => node.role === 'list').flatMap(node => node.children ?? [])
    assert.deepEqual(cards?.map(card => card.id), [`today-item:task:${turnover}`])
    const cleanAction = cards?.[0]?.action
    assert.ok(cleanAction?.kind === 'route')
    assert.equal(cleanAction.to, `${turnoverPath}?${new URLSearchParams({ back: cleanCount.to, message_id: turnoverPost.id })}`)
    assert.equal(resolveDashboardRoute(cleanAction.to)?.over, cleanCount.to)
    const androidDocument = await readDocument(upcomingPath, { authorization: `Bearer ${token}` })
    const androidLayout = todayScreenResponseSchema.parse(androidDocument).screen.layout
    const androidAction = upcomingItem(androidLayout, reservationId)?.action
    assert.equal(androidAction?.kind, 'route')
    assert.equal(androidAction.to, `/dashboard/inn/messages/${stay.conversation_id}`)
    assert.ok(androidAction.draft?.includes(directions))
    const androidCount = androidLayout.body.children?.find(node => node.id === 'today-title')?.children?.[1]?.action
    assert.ok(androidCount?.kind === 'route')
    assert.equal(androidCount.presentation, 'external')
    assert.equal(new URL(androidCount.to).searchParams.get('redirect'), calendarTo)
    const swiftDocument = await readDocument(upcomingPath, { authorization: `Bearer ${token}`, 'x-blawby-app-version': '1.9.8 (76)' })
    const swiftAction = reservationLink(todayScreenResponseSchema.parse(swiftDocument).screen.layout)
    assert.equal(swiftAction.to, `/dashboard/inn/messages/${stay.conversation_id}`)
    assert.ok(swiftAction.draft?.includes(directions))
    // Build 76 draws a row of separate texts, so each count is its words over a rule in the heading's ink, never the accent.
    const swiftScreen = todayScreenResponseSchema.parse(swiftDocument).screen.layout
    const swiftHeading = swiftScreen.body.children?.find(node => node.id === 'today-title')
    assert.deepEqual(swiftHeading?.children?.map(part => [part.kind, part.style, part.text ?? part.children?.map(child => child.text ?? child.style)]), [
      ['text', 'count_literal', 'You have '], ['column', 'count_link', ['1 upcoming reservation', 'count_rule']],
      ['text', 'count_literal', ' and '], ['column', 'count_link', ['1 upcoming cleaning job', 'count_rule']]])
    assert.deepEqual(swiftHeading.children.flatMap(part => part.action?.kind === 'route' ? [part.action.to] : []),
      [calendarTo, '/dashboard/inn?range=upcoming&category=clean'])
    assert.deepEqual([swiftScreen.styles.count_literal?.foreground, swiftScreen.styles.count_rule?.background], ['text', 'text'])
    const tasksEntry = (layout: DashboardLayout) => layout.header.children
      ?.find(node => node.id === 'today-views')?.children?.find(node => node.id === 'today-tasks')?.action
    const upcomingTasks = tasksEntry(upcomingLayout)
    const installedTasks = tasksEntry(androidLayout)
    assert.ok(upcomingTasks?.kind === 'route' && upcomingTasks.presentation === 'page')
    assert.equal(upcomingTasks.to, '/dashboard/inn/tasks?range=upcoming')
    const upcomingList = resolveDashboardRoute(upcomingTasks.to)
    assert.ok(upcomingList?.id === 'organization-tasks')
    const tasksPage = layoutDocumentSchema.parse(await readDocument(upcomingList.documentPath, { cookie }))
    assert.equal(tasksPage.screen.back_to, '/dashboard/inn?range=upcoming')
    assert.ok(installedTasks?.kind === 'route' && installedTasks.presentation === 'external')
    const handoff = new URL(installedTasks.to)
    assert.deepEqual([handoff.pathname, handoff.searchParams.get('redirect')], ['/api/post-login', upcomingTasks.to])

    const reservation = catalogScreenDocumentSchema.parse(await readDocument(bookingScreenEndpoint('inn', stay.id, 'detail', { back: `/dashboard/inn/calendar/reservation/${stay.id}` })))
    assert.deepEqual([metrics().batchRoundTrips, metrics().singleStatementRoundTrips], [1, 0])
    // The host reads the guest's arrival details through one Arrival guide row, the guide as the guest sees it, not the itinerary rows themselves.
    assert.equal(reservation.rows.some(row => row.id === 'directions'), false)
    const guide = new URL(reservation.rows.find(row => row.id === 'arrival-guide')!.to!, 'https://proof.example')
    assert.deepEqual([guide.pathname, guide.searchParams.get('guide'), guide.searchParams.get('editMode')], [`/dashboard/inn/products/${home.id}`, 'arrival', 'preview'])
    assert.deepEqual(reservation.rows.slice(0, 4).map(row => row.id), ['summary', 'stay-home', 'message', 'call'])
    assert.deepEqual(reservation.rows.filter(row => row.id === 'message' || row.id === 'call').map(row => [row.group, row.pill_action, row.label]),
      [['contact', true, 'Message'], ['contact', true, 'Call']])
    assert.equal(reservation.groups?.find(group => group.id === 'contact')?.phone_footer, true)
    assert.equal(reservation.rows.find(row => row.id === 'message')?.to, `/dashboard/inn/messages/${stay.conversation_id}`)
    assert.equal(reservation.rows.find(row => row.id === 'call')?.external_url, 'tel:+12025550101')
    assert.deepEqual(reservation.header_actions?.map(row => [row.id, row.wide_only]), [['message', true], ['call', true]])
    await db.prepare("UPDATE member SET role = 'property_manager' WHERE id = 'inn-owner'").run()
    try {
      const operational = await readDocument(`/api/dashboard/bookings/${stay.id}?org=inn`)
      assert.equal(operational.manage, false)
      for (const field of ['guest_phone', 'total_minor', 'paid_minor', 'monthly_rate_minor', 'payments', 'deposit']) {
        assert.equal(field in operational.booking, false, field)
      }
      const pane = catalogScreenDocumentSchema.parse(await readDocument(bookingScreenEndpoint('inn', stay.id, 'detail')))
      assert.equal(pane.rows.some(row => row.id === 'call' || row.id === 'total'), false)
      // The dates change opens from the record's one Manage reservation.
      assert.equal(pane.rows.find(row => row.id === 'manage')?.document?.endpoint, bookingScreenEndpoint('inn', stay.id, 'manage'))
      const manage = catalogScreenDocumentSchema.parse(await readDocument(bookingScreenEndpoint('inn', stay.id, 'manage')))
      assert.equal(manage.rows.find(row => row.id === 'dates')?.document?.endpoint, bookingScreenEndpoint('inn', stay.id, 'dates'))
      const dates = catalogScreenDocumentSchema.parse(await readDocument(bookingScreenEndpoint('inn', stay.id, 'dates')))
      assert.ok(dates.fields.some(field => field.key === 'check_in_date'))
      assert.equal(dates.fields.some(field => field.key === 'total_minor' || field.key === 'monthly_rate_minor'), false)
    } finally {
      await db.prepare("UPDATE member SET role = 'owner' WHERE id = 'inn-owner'").run()
    }


    const member = catalogScreenDocumentSchema.parse(await readDocument(teamScreenEndpoint('law', 'member', { member_id: 'law-owner' })))
    const { batchRoundTrips, singleStatementRoundTrips } = metrics()
    assert.deepEqual([batchRoundTrips, singleStatementRoundTrips], [1, 0])
    const hours = member.rows.find(row => row.id === 'hours')
    assert.equal(member.auto_open, undefined)
    assert.equal(hours?.to, '/dashboard/law/team/law-owner/hours')
    assert.deepEqual(hours?.lines?.map(line => line.split(' · ')[0]), ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'])
    assert.ok(hours?.document)
    const hoursEditor = catalogScreenDocumentSchema.parse(await readDocument(hours.document.endpoint))
    assert.deepEqual(hours?.lines, hoursEditor.rows.slice(1).map(row => `${row.label} · ${row.summary}`))
    // A restaurant has no host-written preparation, so its reservation has no welcome.
    assert.deepEqual(bistro.cards.map(shape), [
      { id: `booking:${table.body.booking_id}`, headline: 'Nora’s group of 4 arrives', line: 'bistro office', action: { title: 'Say hello to your guests', detail: '', icon: 'i-lucide-messages-square' }, to: `/dashboard/bistro/messages/${table.body.conversation_id}/reservation/${table.body.booking_id}?pane=beside` },
    ])
    assert.equal(bistro.title, 'You have 1 upcoming reservation')
    // Upcoming bookings are not today's: Today holds only the setup a business that cannot take payment has left.
    for (const org of Object.keys(ORGS) as Org[]) {
      const { title, cards } = await today(org, 'today')
      // The bistro's tables are not a menu: it still has its first dish to add.
      const dish = org === 'bistro' ? [['product.create:bistro', 'Add your first dish', 'Start your menu', '/dashboard/bistro/products/first-menu']] : []
      const photoProducts = org === 'studio' ? [pottery.product] : org === 'inn' ? [home] : []
      // An inn's homes are its listings; its address record has no public page to photograph.
      const photos = [
        ...(org === 'inn' ? [] : [[`business_location.photo:${org}-site`, `Add photos of “${org} office”`, 'Help people see what to expect', `/dashboard/${org}/locations/main/photos`]]),
        ...(org === 'law' ? [[`product.description:${estate.product.id}`, `Describe “${estate.product.name}”`, 'Help people decide whether it’s right for them', `/dashboard/law/products/${estate.product.id}/description`]] : []),
        ...photoProducts.flatMap(product => [[`product.photo:${product.id}`, `Add photos of “${product.name}”`, 'Help people see what to expect', `/dashboard/${org}/products/${product.id}/photo`],
          [`product.description:${product.id}`, `Describe “${product.name}”`, 'Help people decide whether it’s right for them', `/dashboard/${org}/products/${product.id}/description`]]),
      ]
      assert.deepEqual({ title, cards: cards.map(card => [card.id, card.headline, card.action.title, card.to]) },
        { title: org === 'bistro' ? 'Finish setting up to take bookings' : 'Nothing needs you today', cards: [[`payments.connect:${org}`, 'Blawby Payments', 'Set up payments', `/dashboard/${org}/billing/payments?from=today`], ...dish, ...photos].slice(0, 3) })
    }

    // The message is written from the offering's and the home's own fields, and the conversation opens with it.
    const consultationMessage = law.cards[0]!.draft!
    assert.match(consultationMessage, /^Hi Eva,\n\nLooking forward to seeing you for Estate Planning Consultation on .+\.\n\n/)
    assert.ok(consultationMessage.endsWith(`Before your consultation:\n${preparation}\n\nWhat to bring:\n- Photo ID\n- Current will`), consultationMessage)
    const stayMessage = inn.cards[0]!.draft!
    assert.match(stayMessage, /^Hi Diana,\n\nLooking forward to hosting you at Seaview Cottage from .+\.\n\n/)
    assert.ok(stayMessage.endsWith(`Directions:\n${directions}\n\nWifi details:\nWifi network: Seaview\nWifi password: saltwater`), stayMessage)
    assert.equal(law.cards[1]!.draft, null)

    // MCP's list_opportunities lists the same welcome, with the same message.
    const membership = await resolveOrganizationMembership(env, { organizationId: 'law', userId: OWNER })
    assert.ok(membership)
    const organization: McpExecutorContext['organization'] = { env, db, membership, organizationId: 'law', userId: OWNER, role: 'owner', isPlatformAdmin: false, scopes: [] }
    const welcomes = async () => ((await handleTaskTools({ toolName: 'list_opportunities', organization, args: {} })) as { opportunities: OpportunityView[] }).opportunities
      .filter(opportunity => opportunity.conversation_id !== null).map(opportunity => [opportunity.id, opportunity.conversation_id, opportunity.message])
    assert.deepEqual(await welcomes(), [[`booking.welcome:${evaConsultation}`, evaConsultation, consultationMessage]])

    // The host's message takes the welcome off the card; the card stays.
    const replied = await sendGuestThreadReply(db, { threadId: evaConsultation, organizationId: 'law', body: consultationMessage,
      actorUserId: OWNER, idempotencyKey: 'eva-welcome', env })
    assert.equal(replied.ok, true, JSON.stringify(replied))
    const after = await today('law', 'upcoming')
    assert.deepEqual(after.cards.map(card => [card.headline, card.action.title, card.draft]), [
      ['Eva has a consultation', 'Say hello to your client', null],
      ['Ian has a consultation', 'Say hello to your client', null],
    ])
    assert.deepEqual(await welcomes(), [])
    // The sent message is the conversation's, read back from the ledger.
    assert.equal(await db.prepare("SELECT body FROM messages WHERE conversation_id = ? AND author_kind = 'member'").bind(evaConsultation).first('body'), consultationMessage)

    // A year marks the day of each timed booking and post, read in one batch, its days aggregated in SQL
    // rather than read as records, with access, `q` and cancellation applied as the agenda applies them.
    const yearOf = async (org: Org, year: string, q?: string) => {
      const path = `/dashboard/${org}/calendar?${new URLSearchParams({ view: 'year', month: `${year}-01`, ...q ? { q } : {} })}`
      const response = await app.request(Object.assign(new Request('https://proof.example/api/dashboard/bookings/calendar?' + new URLSearchParams({ view: 'screen', path }), {
        headers: { authorization: `Bearer ${token}`, 'x-blawby-timezone': ZONE },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      assert.deepEqual([metrics().batchRoundTrips, metrics().singleStatementRoundTrips], [1, 0])
      const grid = catalogScreenDocumentSchema.parse(await response.json()).year_grid
      assert.ok(grid, 'the year view draws a year grid')
      assert.equal(grid.today, localToday)
      // A day keeps the year's search.
      assert.equal(grid.day_to, `/dashboard/${org}/calendar?view=month&month=YYYY-MM&date=YYYY-MM-DD${q ? `&q=${q}` : ''}`)
      const dates = (pick: 'booked' | 'scheduled') => grid.months.flatMap(month => month[pick].map(day => `${month.key}-${String(day).padStart(2, '0')}`))
      return { booked: dates('booked'), scheduled: dates('scheduled') }
    }
    const inYear = (year: string, days: string[]) => days.filter(day => day.startsWith(year))
    const stayYear = inTwoDays.slice(0, 4)

    // The table's evening and a published post are days with something scheduled, not nights held; `q` keeps the post by its title.
    const post = await createPost(db, env, 'bistro', { post: { title: 'Harvest dinner', body: 'Five courses from the farm.' }, idempotencyKey: 'harvest-post' }, OWNER)
    const published = await publishPost(env, 'bistro', post.post.id, { expectedUpdatedAt: post.post.updated_at, targets: [{ channel: 'organization' }] }, OWNER)
    assert.deepEqual(published.outcomes.map(outcome => outcome.status), ['published'])
    const postDay = localDateAt(new Date(String(await db.prepare('SELECT published_at FROM content_documents WHERE id = ?').bind(post.post.id).first('published_at'))), ZONE)
    for (const year of new Set([stayYear, postDay.slice(0, 4)])) {
      assert.deepEqual(await yearOf('bistro', year), { booked: [], scheduled: inYear(year, [...new Set([inTwoDays, postDay])].sort()) })
      assert.deepEqual((await yearOf('bistro', year, 'harvest')).scheduled, inYear(year, [postDay]))
      assert.deepEqual((await yearOf('bistro', year, 'nora')).scheduled, inYear(year, [inTwoDays]))
    }

    const calendarOf = async (query: Record<string, string>, status = 200, day = '') => {
      const path = `/dashboard/inn/calendar${day && `/${day}`}?${new URLSearchParams(query)}`
      const response = await app.request(Object.assign(new Request('https://proof.example/api/dashboard/bookings/calendar?' + new URLSearchParams({ view: 'screen', path }), {
        headers: { authorization: `Bearer ${token}`, 'x-blawby-timezone': ZONE },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, status, await response.clone().text())
      assert.deepEqual([metrics().batchRoundTrips, metrics().singleStatementRoundTrips], [1, 0])
      return status === 200 ? catalogScreenDocumentSchema.parse(await response.json()) : null
    }
    const shows = (document: Awaited<ReturnType<typeof calendarOf>>) => {
      const operation = document!.business_calendar!.operation
      return [document!.business_calendar!.view, operation?.kind === 'inventory' ? operation.scope?.all_homes_window.homes.map(row => row.home.product_id) : undefined]
    }
    // A workspace that only lets homes has one calendar. The address the released apps open a home at names no view, and is All Homes too.
    const homesOnly = await calendarOf({})
    assert.deepEqual([shows(homesOnly), homesOnly!.filters, homesOnly!.toolbar], [['homes', [home.id]], undefined, []])
    assert.deepEqual(shows(await calendarOf({ product_id: home.id, month: inTwoDays.slice(0, 7) })), ['homes', [home.id]])
    // A stay holds its nights on All Homes until it is cancelled, and then marks nothing.
    const held = async () => {
      const operation = (await calendarOf({ from: inTwoDays }))!.business_calendar!.operation
      assert.ok(operation?.kind === 'inventory' && operation.scope)
      const { homes, bookings } = operation.scope.all_homes_window
      return { bars: bookings.map(booking => booking.booking_id), nights: homes.flatMap(row => row.nights.filter(night => night.booking_id !== null || !night.available).map(night => [night.date, night.booking_id])) }
    }
    const nightsOf = (id: string, ...days: number[]) => days.map(offset => [addLocalDays(inTwoDays, offset), id])
    const cleo = await createStay(db, env, manager, { product_id: home.id, idempotency_key: 'cleo-stay', check_in_date: addLocalDays(inTwoDays, 4), check_out_date: addLocalDays(inTwoDays, 6),
      adults: 1, children: 0, guest_name: 'Cleo Grant', guest_email: 'cleo@proof.example', guest_phone: '+12025550103', total_minor: 30_000 })
    assert.deepEqual(await held(), { bars: [stay.id, cleo.id], nights: [...nightsOf(stay.id, 0, 1, 2), ...nightsOf(cleo.id, 4, 5)] })
    await cancelStay(db, env, manager, cleo.id, { version: cleo.version, actorRole: 'owner' })
    assert.deepEqual(await held(), { bars: [stay.id], nights: nightsOf(stay.id, 0, 1, 2) })
    await calendarOf({ view: 'month' }, 404)
    await calendarOf({}, 404, inTwoDays)

    // One that takes other bookings as well keeps their agenda, with All Homes one of its views and the calendar it opens on.
    const paddle = await offering(db, env, 'inn', { kind: 'experience', name: 'Sunset paddle', day: inTwoDays })
    await book('inn', paddle.product.slug, paddle.session.id, 'Pia Holm', 2, 'pia-paddle')
    const mixed = await calendarOf({})
    assert.deepEqual([shows(mixed), mixed!.active_filter, mixed!.filters!.map(view => view.value)], [['homes', [home.id]], 'homes', ['list', 'month', 'year', 'homes', 'places', 'availability']])
    assert.deepEqual(mixed!.toolbar!.map(item => [item.id, item.to]), [['add-booking', '/dashboard/inn/bookings/new']])
    const month = await calendarOf({ view: 'month', month: inTwoDays.slice(0, 7) })
    // Its guest is on the paddle's day; Diana, who arrives at the home that day, is on All Homes.
    assert.deepEqual(month!.date_grid!.months[0]!.days.find(day => day.date === inTwoDays)!.entries, ['Pia Holm'])
    assert.ok(month!.toolbar!.some(item => item.id === 'add-booking'))
    assert.deepEqual((await calendarOf({}, 200, inTwoDays))!.rows.map(row => row.label), ['Pia Holm'])
    assert.deepEqual(await yearOf('inn', stayYear), { booked: [], scheduled: [inTwoDays] })
    assert.deepEqual(shows(await calendarOf({ view: 'places' })), ['places', undefined])
    assert.deepEqual(shows(await calendarOf({ product_id: home.id, month: inTwoDays.slice(0, 7) })), ['homes', [home.id]])
    const schedule = await calendarOf({ product_id: paddle.product.id, month: inTwoDays.slice(0, 7) })
    assert.deepEqual([shows(schedule), schedule!.title], [['month', undefined], 'Sunset paddle'])

    // A host reads the table's reservation through a listing grant without being its assignee.
    await db.batch([
      db.prepare("UPDATE member SET role = 'host' WHERE id = 'bistro-owner'"),
      db.prepare("INSERT INTO listing_message_members (organization_id, listing_id, member_id, access) VALUES ('bistro', ?, 'bistro-owner', 'calendar_and_messaging')").bind(tables.id),
    ])
    const hostedToday = todayScreenResponseSchema.parse(await readDocument('/api/dashboard/today?org=bistro&range=upcoming&document=true', { cookie }))
    const hostedCount = hostedToday.screen.layout.body.children?.find(node => node.id === 'today-title')
      ?.children?.find(part => part.accessibility_label === '1 upcoming reservation')?.action
    assert.ok(hostedCount?.kind === 'route')
    const hostedCalendar = resolveDashboardRoute(hostedCount.to)
    assert.ok(hostedCalendar)
    const hostedDocument = catalogScreenDocumentSchema.parse(await readDocument(hostedCalendar.documentPath, { cookie }))
    assert.deepEqual(hostedDocument.rows.map(row => row.id), [`booking:${table.body.conversation_id}`])
    const picker = hostedDocument.business_calendar?.date_picker
    assert.ok(picker)
    const pickedMonth = new URL(picker.to, 'https://proof.example')
    assert.deepEqual([pickedMonth.searchParams.get('from'), pickedMonth.searchParams.get('to')], [null, null])
    pickedMonth.searchParams.set('month', inTwoDays.slice(0, 7))
    const pickedCalendar = resolveDashboardRoute(pickedMonth.pathname + pickedMonth.search)
    assert.ok(pickedCalendar)
    assert.equal(catalogScreenDocumentSchema.parse(await readDocument(pickedCalendar.documentPath, { cookie })).business_calendar?.view, 'list')
  } finally {
    await runtime.dispose()
  }
})

test('Today retains the preceding clean on a same-day arrival before and after its check-in time', { timeout: 180_000 }, async () => {
  const { runtime, db, env, events } = await boot()
  try {
    const day = addLocalDays(localDateAt(new Date(), ZONE), 2)
    const manager: StayAccess = { organizationId: 'inn', actorId: OWNER, manage: true }
    const home = await createProduct(db, { env, organizationId: 'inn', actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Turnover home', variants: [{ name: 'Night', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'inn-site', check_in_time: '14:00', check_out_time: '11:00', max_guests: 4, min_nights: 1, assigned_member_id: 'inn-owner' },
    } })
    const departure = await createStay(db, env, manager, { product_id: home.id, idempotency_key: 'turnover-departure', check_in_date: addLocalDays(day, -1), check_out_date: day, adults: 2, children: 0, guest_name: 'Departing Guest', total_minor: 0 })
    const arrival = await createStay(db, env, manager, { product_id: home.id, idempotency_key: 'turnover-arrival', check_in_date: day, check_out_date: addLocalDays(day, 1), adults: 2, children: 0, guest_name: 'Arriving Guest', total_minor: 0 })
    await events.runNext(env, 'stay.changed')
    await events.runNext(env, 'stay.changed')
    // The clean is the owner's work, and keeps the dot on, until the next guests' check-in passes.
    for (const [clock, dot] of [['13:00', true], ['15:00', false]] as const) {
      const plan = prepareToday({ slug: 'inn', userId: OWNER, range: 'today', now: localDateTimeToInstant(day, clock, ZONE), staffAccessWrites: false, document: true })
      const result = await plan.read(await db.batch(plan.queries.map(query => db.prepare(query.query).bind(...query.params ?? []))))
      assert.equal(result.document?.has_today_work, dot, clock)
      assert.ok(result.cards.find(card => card.id === `departure:${departure.id}`))
      const card = result.cards.find(card => card.id === `arrival:${arrival.id}`)
      // The line says how the clean stands; the strip names what the tap opens.
      assert.deepEqual([card?.line, card?.action.title], ['Turnover home · Not cleaned yet', 'Say hello to your guests'])
    }
  } finally { await runtime.dispose() }
})

test('The calendar opens on the business’s today in every view, and All Homes marks each home’s civil date in its row, in one calendar batch', { timeout: 180_000 }, async () => {
  const clock = new Date('2026-12-15T19:35:00Z')
  const { runtime, db, env, app, token, metrics, event } = await boot(clock)
  try {
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, opening_hours, created_at, updated_at)
      SELECT 'inn-east', organization_id, 'east', 'East site', status, 'Asia/Bangkok', opening_hours, created_at, updated_at
      FROM business_locations WHERE id = 'inn-site'`).run()
    const create = (location: string, name: string) => createProduct(db, { env, organizationId: 'inn', actor: { actorId: OWNER }, product: {
      kind: 'stay', name, variants: [{ name: 'Night', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: location, check_in_time: '16:00', check_out_time: '10:00', max_guests: 6, min_nights: 1, assigned_member_id: 'inn-owner' },
    } })
    await create('inn-east', 'Eastern home')
    // The reader is in Tokyo, a day ahead of the business in Los Angeles; `zone` is null for a reader whose zone the request does not name.
    const request = (month = '', zone: string | null = 'Asia/Tokyo', path = '/dashboard/inn/calendar?view=homes' + (month && '&month=' + month)) => {
      const query = new URLSearchParams({ view: 'screen', path, pagination: 'grid' })
      return app.request(Object.assign(new Request('https://proof.example/api/dashboard/bookings/calendar?' + query, {
        headers: { authorization: `Bearer ${token}`, ...(zone ? { 'x-blawby-timezone': zone } : {}) },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    }
    const read = async (month?: string, zone?: string | null) => {
      const response = await request(month, zone)
      assert.equal(response.status, 200, await response.clone().text())
      const operation = catalogScreenDocumentSchema.parse(await response.json()).business_calendar?.operation
      if (operation?.kind !== 'inventory' || !operation.scope) throw new Error('The calendar did not send its opening inventory')
      const { batchRoundTrips, singleStatementRoundTrips } = metrics()
      assert.deepEqual([batchRoundTrips, singleStatementRoundTrips], [1, 0])
      return operation.scope
    }
    const east = await read()
    // It is the 15th for the business; the Bangkok home's row is on the 16th.
    assert.equal(east.all_homes.today, '2026-12-15')
    assert.equal(east.all_homes.viewport.anchor, '2026-12-15')
    // The header's own zone is in the map too, as the released iOS 1.9.6 (74) dashboard reads it.
    assert.deepEqual(east.all_homes.today_by_timezone, { 'Asia/Bangkok': '2026-12-16', 'America/Los_Angeles': '2026-12-15' })
    assert.equal(east.all_homes_window.homes[0]?.home.timezone, 'Asia/Bangkok')
    await create('inn-site', 'Western home')
    const mixed = await read()
    assert.equal(mixed.all_homes.viewport.anchor, '2026-12-15')
    assert.deepEqual(mixed.all_homes.today_by_timezone, { 'America/Los_Angeles': '2026-12-15', 'Asia/Bangkok': '2026-12-16' })
    assert.deepEqual(mixed.all_homes_window.homes.map(row => row.home.timezone), ['Asia/Bangkok', 'America/Los_Angeles'])
    // Around the month change the business's day decides which month opens at today, whatever UTC or the reader reads.
    for (const [instant, today, month, anchor] of [
      ['2027-01-01T03:00:00Z', '2026-12-31', '2026-12', '2026-12-31'],
      ['2027-01-01T03:00:00Z', '2026-12-31', '2027-01', '2027-01-01'],
      ['2027-01-01T09:00:00Z', '2027-01-01', '2027-01', '2027-01-01'],
      ['2027-01-01T09:00:00Z', '2027-01-01', '2026-12', '2026-12-01'],
    ] as const) for (const zone of [null, 'Asia/Tokyo']) {
      clock.setTime(Date.parse(instant))
      const { all_homes, all_homes_window: opening } = await read(month, zone)
      assert.deepEqual([all_homes.today, all_homes.viewport.anchor], [today, anchor])
      assert.equal(opening.from, anchor === today ? addLocalDays(today, -1) : anchor)
      assert.deepEqual(opening.homes.map(row => [row.home.timezone, row.nights[0]?.date, addLocalDays(row.nights.at(-1)!.date, 1)]),
        ['Asia/Bangkok', 'America/Los_Angeles'].map(site => [site, opening.from, opening.to]))
      // The firm's agenda, opened on no month, opens on the business's and marks the same day.
      const agenda = await request('', zone, '/dashboard/law/calendar?view=month')
      assert.equal(agenda.status, 200, await agenda.clone().text())
      const { date_grid, business_calendar } = catalogScreenDocumentSchema.parse(await agenda.json())
      assert.deepEqual([date_grid?.today, business_calendar?.month, business_calendar?.date], [today, today.slice(0, 7), today])
    }

    // The table is already on its next civil date when the workspace opens Today.
    const tokyoDay = addLocalDays(localDateAt(new Date(), 'UTC'), 3)
    clock.setTime(Date.parse(`${tokyoDay}T03:00:00Z`))
    await db.prepare("UPDATE business_locations SET timezone = 'Asia/Tokyo' WHERE id = 'bistro-site'").run()
    const table = await createTables(db, env, { organizationId: 'bistro', locationId: 'bistro-site', actorId: OWNER, memberId: 'bistro-owner',
      name: 'East table', durationMinutes: 90, seats: 20, open: '17:00', lastSeating: '20:00' })
    const start = localDateTimeToInstant(tokyoDay, '18:00', 'Asia/Tokyo', 'compatible').toISOString()
    const seating = (await listBookableSessions(db, { env, organizationId: 'bistro', productId: table.id, fromInstant: start, toInstant: new Date(Date.parse(start) + 1).toISOString() }))[0]
    assert.ok(seating)
    const booking = await createProductBooking(event(), { organizationId: 'bistro', slug: table.slug, financialWritesAllowed: false, operator: operator('east-table'),
      body: { guest_name: 'Table guest', guest_email: 'table-guest@proof.example', guest_phone: '+12025550142', product_session_id: seating.id, party_size: 2 } })
    assert.equal(booking.status, 201, JSON.stringify(booking.body))
    const todayPlan = prepareToday({ slug: 'bistro', userId: OWNER, range: 'today', now: clock, document: true })
    const todayRows = await db.batch(todayPlan.queries.map(query => db.prepare(query.query).bind(...query.params ?? [])))
    const counted = todayScreenResponseSchema.parse((await todayPlan.read(todayRows)).document).screen.layout.body.children
      ?.find(node => node.id === 'today-title')?.children?.find(part => part.accessibility_label === '1 reservation')?.action
    assert.ok(counted?.kind === 'route')
    assert.equal(new URL(counted.to, 'https://proof.example').searchParams.get('date'), addLocalDays(tokyoDay, -1))
    const listRoute = resolveDashboardRoute(counted.to)
    assert.ok(listRoute)
    const listed = await app.request(Object.assign(new Request('https://proof.example' + listRoute.documentPath, {
      headers: { authorization: `Bearer ${token}` },
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(listed.status, 200, await listed.clone().text())
    const visible = catalogScreenDocumentSchema.parse(await listed.json())
    assert.deepEqual(visible.rows.map(row => row.id), [`booking:${booking.body.conversation_id}`])

    clock.setTime(Date.parse('2026-12-15T19:35:00Z'))
    await db.prepare("UPDATE business_locations SET timezone = 'Unknown/Missing' WHERE id = 'inn-east'").run()
    const invalid = await request()
    assert.equal(invalid.status, 409, await invalid.clone().text())
    assert.match(await invalid.text(), /The calendar home requires a valid timezone/)
    assert.deepEqual([metrics().batchRoundTrips, metrics().singleStatementRoundTrips], [1, 0])
  } finally {
    await runtime.dispose()
  }
})

test('Today and Tasks say the same next step for a task, and Tasks says whose it is and what kind', { timeout: 180_000 }, async () => {
  const { runtime, db, env, events, app, token, event, today } = await boot()
  try {
    const day = addLocalDays(localDateAt(new Date(), ZONE), 2)
    // Sam is an attorney at the firm and Mia cleans at the inn.
    const signIn = async (id: string, name: string, org: Org, role: string) => {
      await db.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)').bind(id, name, `${id}@proof.example`).run()
      await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, 0, 0)").bind(`${id}-account`, id, id, await hashPassword(PASSWORD)).run()
      await db.prepare('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, 0)').bind(`${org}-${id}`, org, id, role).run()
      const signed = await createAuth(env).api.signInEmail({ body: { email: `${id}@proof.example`, password: PASSWORD }, asResponse: true })
      assert.equal(signed.status, 200)
      return signed.headers.get('set-auth-token')!
    }
    const adminToken = await signIn('sam', 'Sam Hill', 'law', 'admin')
    const miaToken = await signIn('mia', 'Mia Torres', 'inn', 'cleaner')

    // The words of one task's card on the Tasks list, top to bottom, without the clock's.
    const card = async (org: Org, id: string, bearer = token!, range = 'today') => {
      const response = await app.request(Object.assign(new Request(`https://proof.example/api/dashboard/today?${new URLSearchParams({ document: 'true', view: 'tasks', org, range })}`, {
        headers: { authorization: `Bearer ${bearer}`, origin: 'https://proof.example' } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      const { screen } = layoutDocumentSchema.parse(await response.json())
      const words = new Map<string, string>()
      const visit = (node: DashboardLayoutNode) => { if (node.text) words.set(node.id, node.text); node.children?.forEach(visit) }
      visit(screen.layout.body)
      return ['title', 'line', 'action-title', 'action-detail'].map(part => words.get(`${part}:task:${id}`))
    }
    // The dot on the Today tab, as the shell, Today and Tasks each answer it.
    const read = async (path: string, bearer: string, headers: Record<string, string> = {}) => {
      const response = await app.request(Object.assign(new Request(new URL(path, 'https://proof.example'), {
        headers: { authorization: `Bearer ${bearer}`, origin: 'https://proof.example', ...headers },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      return response.json()
    }
    const cards = (nodes: DashboardLayoutNode[] | undefined) => nodes?.filter(node => node.role === 'list').flatMap(node => node.children ?? [])
    const openFromCount = async (org: Org, bearer: string, range: TodayRange, category: TodayCategory, count: string, cardId: string) => {
      const agenda = async (path: string) => {
        const { screen } = todayScreenResponseSchema.parse(await read(path, bearer, { 'x-blawby-app-platform': 'ios' }))
        // Every card opens something: itself, or its lead above a Claim or Done strip.
        for (const item of cards(screen.layout.body.children) ?? []) assert.equal((item.action ?? item.children?.[0]?.action)?.kind, 'route', item.id)
        return screen
      }
      const unfiltered = (await agenda(`/api/dashboard/today?document=true&org=${org}&range=${range}`)).layout.body.children
      const links = unfiltered?.filter(node => node.role === 'heading').flatMap(node => node.children ?? []).filter(part => part.action)
      const allCards = cards(unfiltered)
      if (range === 'upcoming') {
        const heading = unfiltered?.find(node => node.id === 'today-title')
        assert.equal(heading?.text, `You have ${count}`)
        assert.deepEqual(heading?.children?.filter(part => part.action).map(part => part.accessibility_label), [count])
        assert.deepEqual(allCards?.map(card => card.id), [`today-item:${cardId}`])
      }
      const matchingLinks = links?.filter(part => part.accessibility_label === count)
      assert.equal(matchingLinks?.length, 1)
      const filter = matchingLinks?.[0]?.action
      assert.ok(filter?.kind === 'route' && filter.document?.kind === 'agenda')
      const base = `/dashboard/${org}`
      const back = range === 'upcoming' ? `${base}?range=upcoming` : base
      assert.equal(filter.to, `${back}${range === 'upcoming' ? '&' : '?'}category=${category}`)
      if (category === 'change' || category === 'clean') {
        const installed = await read(filter.document.endpoint, bearer)
        assert.deepEqual((await releasedTaskSchema('today')).safeParse(installed).error?.issues ?? [], [])
      }
      const screen = await agenda(filter.document.endpoint)
      const { layout } = screen
      const filtered = layout.body.children
      assert.ok(filtered)
      assert.equal(filtered.find(node => node.id === 'today-title')?.text, `You have ${count}`)
      if (category === 'clean' || category === 'change') {
        assert.equal(screen.header_dismiss, true)
        assert.equal(screen.back_to, back)
      } else {
        const viewAll = filtered.find(node => node.id === 'today-view-all')?.action
        assert.ok(viewAll?.kind === 'route')
        assert.equal(viewAll.to, back)
      }
      const visible = cards(filtered)
      assert.deepEqual(visible?.map(card => card.id), [`today-item:${cardId}`])
      return { filtered, header: layout.header, open: visible?.[0]?.action, allCards }
    }
    const dot = async (org: Org, bearer = token!) => {
      const { organizations } = await read('/api/account/organizations', bearer) as { organizations: Array<{ slug: string; has_today_work: boolean }> }
      return [organizations.find(entry => entry.slug === org)?.has_today_work, (await read(`/api/dashboard/today?document=true&org=${org}`, bearer) as { has_today_work: boolean }).has_today_work,
        (await read(`/api/dashboard/today?document=true&view=tasks&org=${org}`, bearer) as { has_today_work: boolean }).has_today_work]
    }
    const on = [true, true, true], off = [false, false, false]
    assert.deepEqual(await dot('law'), off)
    const task = async (kind: string, bookingId: string) => String(await db.prepare("SELECT id FROM tasks WHERE kind = ? AND status = 'open' AND ? IN (subject_id, (SELECT booking_id FROM scheduled_guest_messages g WHERE g.id = subject_id))").bind(kind, bookingId).first('id'))

    // The firm proposed Eva another time: it has nothing to accept or decline.
    const estate = await offering(db, env, 'law', { kind: 'service', name: 'Estate Planning Consultation', day })
    const laterAt = localDateTimeToInstant(day, '15:00', ZONE, 'compatible').toISOString()
    const [later] = await createSession(db, { env, organizationId: 'law', productId: estate.product.id, locationId: 'law-site', startsAt: laterAt, endsAt: new Date(Date.parse(laterAt) + 3_600_000).toISOString(), actorId: OWNER, idempotencyKey: 'later' })
    const eva = await createProductBooking(event(), { organizationId: 'law', slug: estate.product.slug, financialWritesAllowed: false, operator: operator('eva'),
      body: { guest_name: 'Eva Ortiz', guest_email: 'eva@proof.example', product_session_id: estate.session.id, party_size: 1 } })
    assert.equal(eva.status, 201, JSON.stringify(eva.body))
    const evaId = String(eva.body.booking_id)
    const version = Number(await db.prepare('SELECT version FROM bookings WHERE id = ?').bind(evaId).first('version'))
    await changeBooking(db, env, { organizationId: 'law', bookingId: evaId, actorUserId: OWNER, body: { product_session_id: later!.id, party_size: 1, version }, apply: false, idempotencyKey: 'propose' }, 'en')
    await events.drain(env, 'booking.change')
    const proposal = await task('booking_change', evaId)
    assert.deepEqual(await card('law', proposal, token!, 'upcoming'), ['Change proposed to Eva', 'Estate Planning Consultation', 'Change proposal waiting on the client', undefined])
    const proposed = (await today('law', 'today')).cards.find(item => item.id === `task:${proposal}`)
    assert.deepEqual([proposed?.headline, proposed?.action], ['Change proposed to Eva', { title: 'Change proposal waiting on the client', detail: '', icon: 'i-lucide-calendar-check' }])

    assert.deepEqual(await dot('law'), on)

    // A consultation whose name was left blank is still about a client and a consultation.
    await db.prepare("UPDATE conversations SET payload_json = json_set(payload_json, '$.guest.name', '') WHERE organization_id = 'law' AND booking_id = ?").bind(evaId).run()
    assert.equal((await card('law', proposal, token!, 'upcoming'))[0], 'Change proposed to a client')
    assert.equal((await today('law', 'today')).cards.find(item => item.id === `task:${proposal}`)?.headline, 'Change proposed to a client')
    assert.deepEqual((await today('law', 'upcoming')).cards.find(item => item.id === `booking:${evaId}`)?.action, { title: 'Open the consultation', detail: '', icon: 'i-lucide-calendar-check' })

    // A request Sam looks after is still the owner's to review.
    const review = await offering(db, env, 'law', { kind: 'service', name: 'Initial Case Review', day })
    await db.prepare(`INSERT INTO member_scheduling (member_id, organization_id, public_name, public_approved, timezone, weekly_json, time_off_json, updated_at, updated_by)
      SELECT 'law-sam', organization_id, 'Sam Hill', 1, timezone, weekly_json, '[]', updated_at, updated_by FROM member_scheduling WHERE member_id = 'law-owner'`).run()
    await setProductBookingConfig(db, { organizationId: 'law', productId: review.product.id, actorId: OWNER, env, patch: { confirmation_mode: 'review', assigned_member_id: 'law-sam' } })
    const requestedAt = localDateTimeToInstant(day, '18:00', ZONE, 'compatible').toISOString()
    const [requested] = await createSession(db, { env, organizationId: 'law', productId: review.product.id, locationId: 'law-site', startsAt: requestedAt, endsAt: new Date(Date.parse(requestedAt) + 3_600_000).toISOString(), actorId: OWNER, idempotencyKey: 'requested' })
    const ian = await createProductBooking(event(), { organizationId: 'law', slug: review.product.slug, financialWritesAllowed: false, operator: operator('ian'),
      body: { guest_name: 'Ian Reed', guest_email: 'ian@proof.example', product_session_id: requested!.id, party_size: 1 } })
    assert.equal(ian.status, 201, JSON.stringify(ian.body))
    assert.deepEqual(await card('law', await task('booking_review', String(ian.body.booking_id)), token!, 'upcoming'),
      ['Ian wants to book', 'Initial Case Review · Assigned to Sam', 'Review the request', undefined])
    assert.deepEqual((await today('law', 'today')).cards.find(item => item.id === `booking:${ian.body.booking_id}`)?.action, { title: 'Review the request', detail: '', icon: 'i-lucide-calendar-check' })
    const changeList = await openFromCount('law', token!, 'today', 'change', '1 change request', `task:${proposal}`)
    const controls = changeList.header.children?.find(node => node.id === 'tasks-heading')?.children
    assert.deepEqual(controls?.map(node => node.id), ['tasks-title', 'today-full-tasks', 'tasks-search-toggle'])
    assert.equal(controls?.[0]?.role, 'heading')
    assert.equal(controls?.[0]?.text, 'Tasks')
    const strip = changeList.filtered.find(node => node.id === 'task-kinds')
    assert.deepEqual(strip?.children?.map(node => node.id), [
      'task-filters', 'task-kind-all', 'task-filter-mine', 'task-kind-booking_change', 'task-kind-other',
    ])
    assert.deepEqual(strip?.children?.[0]?.children?.map(node => node.id), ['task-filter-today', 'task-filter-upcoming', 'task-filter-history'])
    const fullTasksLink = controls?.find(node => node.id === 'today-full-tasks')
    assert.equal(fullTasksLink?.text, 'View all')
    const fullTasks = fullTasksLink?.action
    assert.ok(fullTasks?.kind === 'route' && fullTasks.document?.kind === 'layout')
    assert.equal(fullTasks.to, '/dashboard/law/tasks?kind=booking_change')
    assert.equal(resolveDashboardRoute(fullTasks.to)?.id, 'organization-tasks')
    const tasksDocument = layoutDocumentSchema.parse(await read(fullTasks.document.endpoint, token!))
    const taskKinds = tasksDocument.screen.layout.body.children?.find(node => node.id === 'task-kinds')
    assert.equal(taskKinds?.children?.find(node => node.id === 'task-kind-booking_change')?.selected, true)

    const requests = todayScreenResponseSchema.parse(await read('/api/dashboard/today?document=true&org=law', token!, { 'x-blawby-app-platform': 'ios' }))
    const headings = requests.screen.layout.body.children?.filter(node => node.role === 'heading')
    const requestLinks = headings?.flatMap(node => node.children ?? []).filter(part => part.accessibility_label === '1 request')
    assert.equal(requestLinks?.length, 1)
    const requestLink = requestLinks?.[0]?.action
    assert.ok(requestLink?.kind === 'route')
    assert.equal(requestLink.to, `/dashboard/law/calendar?view=list&date=${localDateAt(new Date(), ZONE)}&status=pending&back=%2Fdashboard%2Flaw`)
    const calendar = resolveDashboardRoute(requestLink.to)
    assert.ok(calendar?.screen === 'business_calendar')
    assert.equal(calendar.over, '/dashboard/law')
    const calendarDocument = catalogScreenDocumentSchema.parse(await read(calendar.documentPath, token!))
    assert.deepEqual(calendarDocument.rows.map(row => row.id), [`booking:${ian.body.conversation_id}`])

    // Diana was added with no email: her welcome is not stored, and her stay asks for the address it needs.
    const manager: StayAccess = { organizationId: 'inn', actorId: OWNER, manage: true }
    const home = await createProduct(db, { env, organizationId: 'inn', actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Seaview Cottage', variants: [{ name: 'Night', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'inn-site', check_in_time: '16:00', check_out_time: '10:00', max_guests: 6, min_nights: 1, assigned_member_id: 'inn-mia' },
    } })
    await saveMessageTemplate(db, env, manager, null, { title: 'Welcome', body: 'Thanks for booking.', schedule: { trigger: 'booking_received', delay_minutes: 5, product_ids: [home.id] } })
    const stay = await createStay(db, env, manager, { product_id: home.id, idempotency_key: 'diana', check_in_date: day, check_out_date: addLocalDays(day, 3), adults: 2, guest_name: 'Diana Lee', total_minor: 45_000 })
    await events.drain(env, 'stay.changed')
    const messages = () => db.prepare('SELECT template_title, status FROM scheduled_guest_messages WHERE booking_id = ? ORDER BY due_at').bind(stay.id).all().then(rows => rows.results)
    assert.deepEqual(await messages(), [])
    const contact = await task('message_delivery', stay.id)
    assert.deepEqual(await card('inn', contact), ['Add Diana’s email', 'Seaview Cottage', 'Add email', 'Welcome'])
    const asked = (await today('inn', 'today')).cards.find(item => item.id === `task:${contact}`)
    assert.deepEqual([asked?.headline, asked?.line, asked?.action, asked?.to],
      ['Add Diana’s email', 'Seaview Cottage', { title: 'Add email', detail: 'Welcome', icon: 'i-lucide-pencil' }, `/dashboard/inn/bookings/${stay.id}/guest?${new URLSearchParams({ back: '/dashboard/inn' })}`])
    // It is the owner's to do today; the cleaner's own job is days away.
    assert.deepEqual([await dot('inn'), await dot('inn', miaToken)], [on, off])
    // Nothing failed, so the day counts it as a task.
    assert.equal((await today('inn', 'today')).title, 'You have 1 task')
    // The welcome fell due while she could not be reached; with her email it is planned as her booking would have planned it, and goes.
    const due = new Date(Date.now() + 10 * 60_000).toISOString()
    assert.deepEqual(await sendDueOutbox(db, env, 'inn', due).then(({ sent, failed }) => ({ sent, failed })), { sent: 0, failed: 0 })
    await updateStay(db, env, manager, stay.id, { version: stay.version, guest_email: 'diana@proof.example' }, 'en')
    await events.drain(env, 'stay.changed')
    assert.deepEqual(await messages(), [{ template_title: 'Welcome', status: 'pending' }])
    assert.equal(await db.prepare('SELECT status FROM tasks WHERE id = ?').bind(contact).first('status'), 'done')
    assert.equal((await today('inn', 'today')).cards.some(item => item.id === `task:${contact}`), false)
    await sendDueOutbox(db, env, 'inn', due)
    assert.deepEqual(await messages(), [{ template_title: 'Welcome', status: 'sent' }])

    assert.deepEqual(await dot('inn'), off)

    // From each role's Upcoming count, open the exact filtered set and then its card.
    const clean = await task('turnover', stay.id)
    const cleanConversation = await db.prepare("SELECT id FROM conversations WHERE organization_id = 'inn' AND kind = 'team' AND booking_id = ?").bind(stay.id).first<string>('id')
    assert.ok(cleanConversation)
    const openUpcomingConversation = async (org: Org, bearer: string, category: 'consultation' | 'clean', count: string, cardId: string, userId: string, conversationId: string) => {
      const { open, allCards } = await openFromCount(org, bearer, 'upcoming', category, count, cardId)
      assert.ok(open?.kind === 'route')
      const destination = resolveDashboardRoute(open.to)
      assert.ok(destination?.id === CONVERSATION_LEVEL_ID)
      assert.equal(destination.org, org)
      const unfiltered = allCards?.[0]?.action
      assert.ok(unfiltered?.kind === 'route')
      const conversationPath = `/dashboard/${org}/messages/${conversationId}`
      const back = `/dashboard/${org}?range=upcoming`
      const filteredBack = `${back}&category=${category}`
      const page = await loadConversationPage(db, env, { organizationId: org, userId, conversationId }, { before: null, limit: 40 })
      const job = category === 'clean' ? Object.entries(page.job_actions ?? {}).find(([, taskId]) => cardId === `task:${taskId}`) : undefined
      if (category === 'clean') assert.ok(job, 'The cleaning card has a job post in its conversation')
      const focus = job ? { message_id: job[0] } : {}
      assert.equal(unfiltered.to, `${conversationPath}?${new URLSearchParams({ back, ...focus })}`)
      assert.equal(resolveDashboardRoute(unfiltered.to)?.over, back)
      assert.deepEqual(open, { ...unfiltered, to: `${conversationPath}?${new URLSearchParams({ back: filteredBack, ...focus })}` })
      assert.equal(destination.over, filteredBack)
      const path = new URL(destination.documentPath, 'https://proof.example')
      assert.equal(path.pathname, `/api/messages/${encodeURIComponent(conversationId)}/screen`)
      if (job) {
        const result = await read(destination.documentPath, bearer) as { thread: { message_id: string; page: typeof page } }
        assert.equal(result.thread.message_id, job[0])
        assert.equal(result.thread.page.entries.find(entry => entry.id === job[0])?.type, 'message')
        assert.equal(result.thread.page.job_actions?.[job[0]], job[1])
      }
      return page
    }
    // Unanswered, the proposal expires: the wake closes its work, and Today no longer lists it.
    const expiresAt = String(await db.prepare('SELECT starts_at FROM tasks WHERE id = ?').bind(proposal).first('starts_at'))
    await expireDueTasks(db, 'law', expiresAt)
    assert.equal((await today('law', 'today')).cards.find(item => item.id === `task:${proposal}`), undefined)

    const consultation = await openUpcomingConversation('law', adminToken, 'consultation', '1 upcoming consultation', `booking:${evaId}`, 'sam', String(eva.body.conversation_id))
    assert.equal(consultation.conversation.booking_id, evaId)
    const job = await openUpcomingConversation('inn', miaToken, 'clean', '1 upcoming cleaning job', `task:${clean}`, 'mia', cleanConversation)
    assert.equal(job.conversation.kind, 'team')
    assert.deepEqual(Object.values(job.job_actions ?? {}), [clean])

    // Noah arrives today owing his stay: once what he paid elsewhere is recorded, nothing is left for today.
    const arrives = localDateAt(new Date(), ZONE)
    const noah = await createStay(db, env, manager, { product_id: home.id, idempotency_key: 'noah', check_in_date: arrives, check_out_date: addLocalDays(arrives, 1), adults: 1, guest_name: 'Noah Kim', guest_email: 'noah@proof.example', total_minor: 15_000 })
    await events.drain(env, 'stay.changed')
    const owing = async () => (await today('inn', 'today')).cards.find(item => item.id === `unpaid:${noah.id}`)
    const owed = await owing()
    assert.deepEqual([owed?.headline, owed?.guest, owed?.action.title], ['Noah’s stay balance is unpaid', { image_url: null, initial: 'N' }, 'Set up payments'])
    const paymentList = await openFromCount('inn', token!, 'today', 'payment', '1 payment to collect', `unpaid:${noah.id}`)
    const fullPayments = paymentList.filtered.at(-1)?.action
    assert.ok(fullPayments?.kind === 'route')
    assert.equal(fullPayments.to, '/dashboard/inn/payments/unpaid')
    const payments = resolveDashboardRoute(fullPayments.to)
    assert.ok(payments?.id === 'organization-unpaid')
    const paymentsDocument = catalogScreenDocumentSchema.parse(await read(payments.documentPath, token!))
    assert.ok(paymentsDocument.rows.some(row => row.id === noah.id))
    assert.deepEqual(await dot('inn'), on)
    await recordStayPayment(db, env, manager, noah.id, { amount_minor: 15_000, method: 'cash', paid_on: arrives, idempotency_key: 'noah-cash' })
    assert.equal(await owing(), undefined)
    assert.deepEqual(await dot('inn'), off)

    // Mia is the cottage's host, so its clean is hers with nothing to accept, and the owner reads that she has it.
    assert.deepEqual(await card('inn', clean, miaToken, 'upcoming'), ['Clean up after Diana’s group of 2', 'Seaview Cottage', 'Open the job', undefined])
    assert.deepEqual(await card('inn', clean, token!, 'upcoming'), ['Clean up after Diana’s group of 2', 'Seaview Cottage', 'Mia has it', undefined])

    // MCP answers the same clean with the fields its schema declares, and none of how a card draws it.
    const membership = await resolveOrganizationMembership(env, { organizationId: 'inn', userId: OWNER })
    const answer = async (range: 'today' | 'upcoming') => ((await handleTaskTools({ toolName: 'list_tasks', args: { range },
      organization: { env, db, membership: membership!, organizationId: 'inn', userId: OWNER, role: 'owner', isPlatformAdmin: false, scopes: [] } })) as { sections: Array<{ tasks: Array<Record<string, unknown>> }> })
      .sections.flatMap(section => section.tasks).find(item => item.id === clean)
    const answered = await answer('upcoming')
    const declared = (TASK_TOOLS.find(tool => tool.name === 'complete_task')!.outputSchema as unknown as { properties: { task: { properties: Record<string, unknown> } } }).properties.task.properties
    assert.deepEqual([answered?.title, answered?.outcome, Object.keys(answered!).filter(key => !(key in declared))], ['Clean up after Diana’s group of 2', null, []])

    // Mia closes it in the dashboard; an assistant can then say who did and what they wrote.
    const done = await app.request(Object.assign(new Request(`https://proof.example/api/organizations/inn/tasks/${clean}/complete`, { method: 'POST', body: JSON.stringify({ note: 'Left the spare key inside.' }),
      headers: { authorization: `Bearer ${miaToken}`, origin: 'https://proof.example', 'content-type': 'application/json' } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(done.status, 200, await done.clone().text())
    const closedAt = await db.prepare('SELECT closed_at FROM tasks WHERE id = ?').bind(clean).first('closed_at')
    assert.deepEqual((await answer('today'))?.outcome, { note: 'Left the spare key inside.', photos: [], closed_at: closedAt, closed_by: 'Mia Torres' })
  } finally { await runtime.dispose() }
})

// D1 refuses a statement whose expressions nest past 100. Every screen's first paint carries the shell's reads, so one at the limit takes down the
// whole dashboard the next time anything wraps it.
test('every read of the dashboard first paint and Messages still runs inside 20 more levels of expression', { timeout: 180_000 }, async (t) => {
  const { runtime, db, env, app, cookie } = await boot()
  t.after(() => runtime.dispose())
  const sent = new Map<string, unknown[]>()
  const prepared = new WeakMap<D1PreparedStatement, D1PreparedStatement>()
  const binding = (client: D1Database): D1Database => new Proxy(client, { get(target, key) {
    if (key === 'withSession') return (...args: Parameters<D1Database['withSession']>) => binding(target.withSession(...args) as unknown as D1Database)
    if (key === 'batch') return (statements: D1PreparedStatement[]) => target.batch(statements.map(statement => prepared.get(statement) ?? statement))
    if (key === 'prepare') return (query: string) => {
      if (!sent.has(query)) sent.set(query, [])
      const own = target.prepare(query)
      const statement = new Proxy(own, { get(_, name) {
        if (name === 'bind') return (...params: unknown[]) => {
          sent.set(query, params)
          return own.bind(...params)
        }
        const value = Reflect.get(own, name)
        return typeof value === 'function' ? value.bind(own) : value
      } })
      prepared.set(statement, own)
      return statement
    }
    const value = Reflect.get(target, key)
    return typeof value === 'function' ? value.bind(target) : value
  } })
  env.DB = binding(db)
  // Request resolution reads the Expo manifest. This SQL check does not serve its browser assets.
  await useStorage('assets:expo-web').setItem('page.json', {
    html: '<script src="/_expo/static/js/web/entry-0.js" defer></script>',
    fonts: '',
    font_preloads: [],
    layouts: [],
    routes: {},
    screens: {},
  })
  // A page's reads start where its request is resolved (server/middleware), before its handler.
  app.get('/dashboard/**', async event => await resolveRequestTenant(event, event.url.pathname) ?? await readDashboardAnswer(event))
  app.get('/api/messages', messagesRoute)
  const screens = (Object.keys(ORGS) as Org[]).flatMap(org => ['', '?range=upcoming', '/calendar', '/messages', '/messages?unread=1'].map(path => `/dashboard/${org}${path}`)
    .concat(`/api/messages?org=${org}&organization_id=${org}`))
  for (const path of ['/dashboard/account', '/dashboard/account/messages', ...screens]) {
    const response = await app.request(Object.assign(new Request(`https://proof.example${path}`, { headers: { cookie, host: 'proof.example', origin: 'https://proof.example' } }),
      { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const body = await response.text()
    assert.equal(response.status, 200, `${path}: ${body}`)
    if (path.startsWith('/dashboard/')) assert.ok('paint' in JSON.parse(body), `${path}: ${body}`)
  }
  const reads = [...sent].filter(([query]) => /^\s*(SELECT|WITH)\b/i.test(query))
  assert.ok(reads.some(([query]) => /has_unread/.test(query)), 'the shell read the unread dot')
  const refused: string[] = []
  for (const [query, params] of reads) {
    await db.prepare(`SELECT 1 WHERE ${'NOT '.repeat(20)}EXISTS (SELECT 1 FROM (${query}))`).bind(...params).all()
      .catch((error: Error) => refused.push(`${error.message}: ${query.replace(/\s+/g, ' ').slice(0, 300)}`))
  }
  assert.deepEqual(refused, [])
})

test('the dot is on exactly when the member has a task due today or earlier', { timeout: 180_000 }, async () => {
  const { runtime, db, env, events, app, cookie } = await boot()
  try {
    const manager: StayAccess = { organizationId: 'inn', actorId: OWNER, manage: true }
    const day = localDateAt(new Date(), ZONE)
    const noon = (offset: number) => localDateTimeToInstant(addLocalDays(day, offset), '12:00', ZONE)
    for (const [id, role] of [['mia', 'cleaner'], ['hana', 'host']]) {
      await db.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)').bind(id, id, `${id}@proof.example`).run()
      await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, 'inn', ?, ?, 0)").bind(`inn-${id}`, id, role).run()
    }
    // One read of Today at `now`: its work cards, after checking its dot. Every card here is a task unless `dot` says otherwise.
    // A suggestion the member may turn down is never work.
    const today = async (userId: string, now = new Date(), dot?: boolean) => {
      const plan = prepareToday({ slug: 'inn', userId, range: 'today', now, document: true })
      const { cards, document } = await plan.read(await db.batch(plan.queries.map(query => db.prepare(query.query).bind(...query.params ?? []))))
      const work = cards.filter(card => !card.dismiss)
      assert.equal(document?.has_today_work, dot ?? work.length > 0, JSON.stringify(cards.map(card => card.id)))
      return work.map(card => card.id)
    }
    const suggestions = async (userId: string) => {
      const plan = prepareToday({ slug: 'inn', userId, range: 'today', now: new Date(), document: true })
      const { cards } = await plan.read(await db.batch(plan.queries.map(query => db.prepare(query.query).bind(...query.params ?? []))))
      return cards.filter(card => card.dismiss).map(card => card.id)
    }
    const home = await createProduct(db, { env, organizationId: 'inn', actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Seaview Cottage', variants: [{ name: 'Night', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'inn-site', check_in_time: null, check_out_time: null, max_guests: 6, min_nights: 1, assigned_member_id: 'inn-mia' },
    } })

    // A home with no checkout time: its clean is on the checkout day, not the evening before that day begins in UTC.
    const stay = await createStay(db, env, manager, { product_id: home.id, idempotency_key: 'diana', check_in_date: addLocalDays(day, 4), check_out_date: addLocalDays(day, 6), adults: 2, guest_name: 'Diana Lee', total_minor: 0 })
    await events.drain(env, 'stay.changed')
    const clean = `task:${await db.prepare("SELECT id FROM tasks WHERE kind = 'turnover' AND subject_id = ?").bind(stay.id).first('id')}`
    assert.deepEqual(await today('mia', noon(5)), [])
    assert.deepEqual(await today('mia', noon(6)), [clean])
    // The guest staying the night before is a reservation the day lists, and its heading counts it.
    const midstay = prepareToday({ slug: 'inn', userId: OWNER, range: 'today', now: noon(5), document: true })
    const { title, cards: staying, document } = await midstay.read(await db.batch(midstay.queries.map(query => db.prepare(query.query).bind(...query.params ?? []))))
    assert.deepEqual([title, staying.map(card => card.id)], ['You have 1 reservation', [`staying:${stay.id}`]])
    const { screen } = todayScreenResponseSchema.parse(document)
    const openStay = screen.layout.body.children?.filter(node => node.role === 'list').flatMap(node => node.children ?? [])
      ?.find(node => node.id === `today-item:staying:${stay.id}`)?.action
    assert.ok(openStay?.kind === 'route')
    const conversationPath = `/dashboard/inn/messages/${stay.conversation_id}`
    assert.equal(openStay.to, `${conversationPath}/reservation/${stay.id}?pane=beside&back=%2Fdashboard%2Finn`)
    const conversation = resolveDashboardLevels(openStay.to).find(level => level.id === CONVERSATION_LEVEL_ID)
    assert.deepEqual([conversation?.path, conversation?.over], [conversationPath, '/dashboard/inn'])
    // The host sees the guest leave, which is information; the clean is Mia's task, so the host has no dot.
    assert.deepEqual(await today(OWNER, noon(6), false), [`departure:${stay.id}`])
    // At 18:00 in Los Angeles, UTC is already on the next date and Today still shows the all-day departure.
    assert.deepEqual(await today(OWNER, localDateTimeToInstant(addLocalDays(day, 6), '18:00', ZONE), false), [`departure:${stay.id}`])

    // A deposit is work until it is received.
    await setBookingDeposit(db, env, manager, stay.id, { deposit_minor: 20_000 })
    assert.deepEqual(await today(OWNER), [`unpaid:${stay.id}`])
    await recordDepositEntry(db, env, manager, stay.id, { kind: 'received', amount_minor: 20_000, method: 'cash', paid_on: day, idempotency_key: 'diana-deposit' })
    assert.deepEqual(await today(OWNER), [])

    // A request is work for whoever may answer it, until its dates have passed.
    await addHomePhotos(db, 'inn', home.id)
    await writeMemberScheduling({ env, userId: OWNER, organizationId: 'inn' }, 'inn-mia', { updated_at: null, public_name: 'Mia', public_approved: true })
    assert.deepEqual(await suggestions(OWNER), [])
    await setProductPublication(db, { env, organizationId: 'inn', productId: home.id, published: true, actor: { actorId: OWNER } })
    // Publishing offers management, and nobody else, to announce it.
    assert.deepEqual([await suggestions(OWNER), await suggestions('hana'), await suggestions('mia')], [['catalog.announce:inn'], [], []])
    // Its post editor goes back to the Today it was opened from.
    const offering = prepareToday({ slug: 'inn', userId: OWNER, range: 'today', now: new Date(), document: true })
    const offered = todayScreenResponseSchema.parse((await offering.read(await db.batch(offering.queries.map(query => db.prepare(query.query).bind(...query.params ?? []))))).document)
    const announceCard = offered.screen.layout.body.children?.flatMap(node => node.children ?? []).find(node => node.id === 'today-item:catalog.announce:inn')
    const write = announceCard?.action ?? announceCard?.children?.[0]?.action
    assert.ok(write?.kind === 'route')
    assert.equal(write.to, '/dashboard/inn/website/posts/new?announce=1&back=%2Fdashboard%2Finn')
    // The editor, and the list of posts beside it on a wide screen.
    assert.deepEqual(resolveDashboardLevels(write.to).slice(-2).map(level => level.over), ['/dashboard/inn', '/dashboard/inn'])
    // MCP and the released apps read the same suggestion, with the business bound as a parameter.
    const listed = await listOpportunities(db, { ...(await resolveOrganizationMembership(env, { organizationId: 'inn', userId: OWNER }))!, env })
    assert.equal(listed.opportunities[0]?.id, 'catalog.announce:inn')
    const listing = await readPublicStayHome(db, 'inn', home.id)
    const quote = await quoteStay(db, 'inn', listing, { check_in_date: addLocalDays(day, 10), check_out_date: addLocalDays(day, 12), adults: 2 })
    const request = await createStayRequest(db, env, { organizationId: 'inn', buyerUserId: 'hana', key: 'ana', fingerprint: 'ana', home: listing, quote, policy: stayCheckoutPolicy(listing.guestTerms, quote),
      guest: { name: 'Ana Ruiz', email: 'ana@proof.example', phone: null, notes: null }, locale: 'en', ipHash: 'proof', websiteSource: 'Direct' })
    const requests = prepareToday({ slug: 'inn', userId: OWNER, range: 'today', now: new Date(), document: true })
    const requestAgenda = todayScreenResponseSchema.parse((await requests.read(await db.batch(requests.queries.map(query => db.prepare(query.query).bind(...query.params ?? []))))).document)
    const requestLink = requestAgenda.screen.layout.body.children?.find(node => node.id === 'today-title')?.children?.find(node => node.accessibility_label === '1 request')?.action
    assert.ok(requestLink?.kind === 'route')
    assert.equal(requestLink.to, `/dashboard/inn/calendar?view=list&date=${day}&status=pending&back=%2Fdashboard%2Finn`)
    const requestCalendar = resolveDashboardRoute(requestLink.to)
    assert.ok(requestCalendar)
    assert.equal(requestCalendar.over, '/dashboard/inn')
    const calendarResponse = await app.request(Object.assign(new Request(`https://proof.example${requestCalendar.documentPath}`, { headers: { cookie } }), {
      runtime: { name: 'cloudflare', cloudflare: { env } },
    }))
    assert.equal(calendarResponse.status, 200, await calendarResponse.clone().text())
    const calendar = await calendarResponse.json()
    assert.deepEqual(calendar.rows.map((row: { to: string }) => row.to.split('?')[0]), [`/dashboard/inn/calendar/reservation/${request.id}`])
    const owner = await resolveOrganizationMembership(env, { organizationId: 'inn', userId: OWNER })
    const grant = (access: 'calendar_and_messaging' | 'operations') => setListingAccess(db, env, { ...owner!, env }, { listingId: home.id, memberId: 'inn-hana', access })
    await grant('calendar_and_messaging')
    assert.deepEqual([await today(OWNER), await today('hana')], [[`booking:${request.id}`], []])
    await grant('operations')
    assert.deepEqual(await today('hana'), [`booking:${request.id}`])
    // 5:30 PM in Los Angeles the evening before checkout is already the checkout's date in UTC.
    assert.deepEqual(await today(OWNER, localDateTimeToInstant(addLocalDays(day, 11), '17:30', ZONE)), [`booking:${request.id}`])
    assert.deepEqual([await today(OWNER, noon(13)), await today('hana', noon(13))], [[], []])
  } finally { await runtime.dispose() }
})

test('a task due on a date is due at the end of that date where the task is, whatever clock the person adding it is on', { timeout: 180_000 }, async () => {
  const { runtime, db, env, app, token } = await boot()
  try {
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, opening_hours, created_at, updated_at)
      SELECT 'inn-east', organization_id, 'east', 'East site', status, 'Asia/Bangkok', opening_hours, created_at, updated_at FROM business_locations WHERE id = 'inn-site'`).run()
    const request = async (path: string, device: string, body?: Record<string, unknown>) => {
      const response = await app.request(Object.assign(new Request(`https://proof.example${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, origin: 'https://proof.example', 'content-type': 'application/json', 'x-blawby-timezone': device } }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.ok(response.ok, await response.clone().text())
      return response.json()
    }
    const dotAt = async (now: number) => {
      const plan = prepareToday({ slug: 'inn', userId: OWNER, range: 'today', now: new Date(now), document: true })
      return (await plan.read(await db.batch(plan.queries.map(query => db.prepare(query.query).bind(...query.params ?? []))))).document?.has_today_work
    }
    for (const [device, zone, place] of [['Asia/Taipei', ZONE, {}], ['America/New_York', 'Asia/Bangkok', { location_id: 'inn-east' }]] as const) {
      const day = localDateAt(new Date(), zone)
      const starts = localDateTimeToInstant(day, '00:00', zone, 'compatible').getTime(), ends = localDateTimeToInstant(addLocalDays(day, 1), '00:00', zone, 'compatible').getTime()
      const { task } = await request('/api/organizations/inn/tasks', device, { title: 'Order more candles', due_at: day, ...place, idempotency_key: `candles-${zone}` }) as { task: { id: string } }
      assert.equal(await db.prepare('SELECT due_at FROM tasks WHERE id = ?').bind(task.id).first('due_at'), new Date(ends - 1).toISOString())
      assert.deepEqual([await dotAt(starts - 1), await dotAt(starts), await dotAt(ends - 1)], [false, true, true])
      const { cards } = await request('/api/dashboard/today?org=inn&range=today', device) as Today
      assert.equal(cards.find(card => card.id === `task:${task.id}`)?.when, 'Due today')

      // The time it was done is the task's own clock, named to a reader on another.
      await request(`/api/organizations/inn/tasks/${task.id}/complete`, device, {})
      const page = async (reader: string) => catalogScreenDocumentSchema.parse(await request(`/api/dashboard/catalog?${new URLSearchParams({ org: 'inn', document: 'true', view: 'tasks', leaf: 'task', task_id: task.id })}`, reader)).rows.find(row => row.id === 'summary')?.summary
      assert.match(String(await page(device)), zone === ZONE ? /Done at \d+:\d\d\s[AP]M PT$/ : /Done at \d+:\d\d\s[AP]M Thailand Time$/)
      assert.match(String(await page(zone)), /Done at \d+:\d\d\s[AP]M$/)

      // Beside its own day, a task done on a later day says the day it was done.
      const { task: late } = await request('/api/organizations/inn/tasks', device, { title: 'Return the keys', due_at: addLocalDays(day, -1), ...place, idempotency_key: `keys-${zone}` }) as { task: { id: string } }
      await request(`/api/organizations/inn/tasks/${late.id}/complete`, device, {})
      const finished = formatTimestamp(new Date().toISOString(), 'en', zone, { weekday: 'short', month: 'short', day: 'numeric' })
      const lateSummary = catalogScreenDocumentSchema.parse(await request(`/api/dashboard/catalog?${new URLSearchParams({ org: 'inn', document: 'true', view: 'tasks', leaf: 'task', task_id: late.id })}`, zone)).rows.find(row => row.id === 'summary')?.summary
      assert.equal(String(lateSummary).split('\n').at(-1), `Done ${finished}`)
    }
  } finally { await runtime.dispose() }
})

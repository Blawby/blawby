import assert from 'node:assert/strict'
import test from 'node:test'
import { captureEvents } from './support/events.ts'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import { createProduct } from '../../server/utils/product-management.ts'
import { getStay, readStayHome, setStayUnit, updateStay, type StayAccess } from '../../server/domain/stays.ts'
import { listSeasonalRules, saveSeasonalRule } from '../../server/domain/seasonal-rules.ts'
import { importStayMigration, previewStayMigration } from '../../server/domain/stay-migration.ts'
import { advanceHostawayScreen } from '../../server/utils/hostaway-screen.ts'
import { STAY_CALENDAR_DAYS } from '../../shared/bookings.ts'
import { addLocalDays } from '../../utils/timezone.ts'
import previewRoute from '../../server/api/dashboard/stays/migration/preview.post.ts'
import { applySchema } from './support/schema.ts'

const ORG = 'migration-org'
const OWNER = 'migration-owner'
const NOW = '2026-11-05T12:00:00.000Z'
const access: StayAccess = { organizationId: ORG, actorId: OWNER, manage: true }
const credentials = { account_id: '12345', client_secret: 'proof-secret' }

/** Hostaway's public API as one account answers it: one listing, its calendar and the reservations that have not ended. */
function hostaway(context: { mock: { method: typeof import('node:test').mock.method } }) {
  // Every day through March: two seasons of one name, a three-night one whose last date the host put back to the listing's minimum, two manual blocks, a host's 1-night window, and a 1-night minimum Hostaway set itself in the gap between two stays.
  const special: Record<string, Record<string, unknown>> = { '2027-02-10': { minimumStay: 7 }, '2026-11-20': { status: 'blocked' }, '2026-11-21': { status: 'blocked' }, '2027-02-01': { minimumStay: 1 }, '2027-02-02': { minimumStay: 1 }, '2026-12-25': { minimumStay: 1 }, '2027-01-20': { minimumStay: 5 }, '2027-01-21': { minimumStay: 5 }, '2027-01-22': { minimumStay: 21 } }
  const calendar: Array<Record<string, unknown>> = []
  for (let at = Date.parse('2026-11-05'); at < Date.parse('2027-03-01'); at += 86_400_000) {
    const date = new Date(at).toISOString().slice(0, 10)
    const reserved = (date >= '2026-12-01' && date < '2026-12-24') || (date >= '2026-12-27' && date < '2026-12-30')
    // Hostaway closes everything past its booking window; that run is not a block.
    calendar.push({ date, status: reserved ? 'reserved' : date >= '2027-02-20' ? 'blocked' : 'available', minimumStay: 21, ...special[date] })
  }
  const reservation = (id: number, channelName: string, status: string, arrivalDate: string, departureDate: string, code: string | null) => ({ id, listingMapId: 101, channelName, status, arrivalDate, departureDate,
    guestName: 'Dylan from 1A', guestEmail: null, phone: null, adults: 1, children: 0, infants: 0, numberOfGuests: 1, totalPrice: 3700, currency: 'USD', confirmationCode: code, channelReservationId: code, hostNote: null })
  const reservations = [reservation(1, 'direct', 'new', '2026-12-01', '2026-12-24', null), reservation(2, 'airbnbOfficial', 'modified', '2026-12-27', '2026-12-30', 'HMTESTAIRBNB'),
    reservation(3, 'direct', 'ownerStay', '2027-01-10', '2027-01-12', null), reservation(4, 'airbnbOfficial', 'inquiry', '2027-02-01', '2027-02-03', null)]
  const answers: Record<string, unknown> = {
    '/v1/listings?limit=100&offset=0': [{ id: 101, name: 'Garden studio', internalListingName: 'Unit 1', minNights: 21, weeklyDiscount: 0.85, monthlyDiscount: 0.5, airbnbListingUrl: null }],
    '/v1/reservations?limit=100&offset=0&departureStartDate=2026-11-05': reservations,
    '/v1/seasonalRules?limit=100&offset=0': [{ id: 7, title: 'Winter break', closedForCheckin: "['Sunday']", closedForCheckout: '[]', minNightsUnspecified: 5, maxNightsUnspecified: 14, pricingRules: '[{"price":1}]' },
      { id: 8, title: 'Winter break', closedForCheckin: '[]', closedForCheckout: '[]', minNightsUnspecified: 7, maxNightsUnspecified: null, pricingRules: null }],
  }
  const original = globalThis.fetch
  return context.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.host !== 'api.hostaway.com') return original(input, init)
    if (url.pathname === '/v1/accessTokens') {
      const body = new URLSearchParams(String(init?.body))
      return body.get('client_secret') === credentials.client_secret ? Response.json({ token_type: 'Bearer', access_token: 'proof-token' }) : new Response(null, { status: 401 })
    }
    if (new Headers(init?.headers).get('authorization') !== 'Bearer proof-token') return new Response(null, { status: 403 })
    if (url.pathname === '/v1/listings/101/calendar') return Response.json({ status: 'success', result: calendar })
    if (url.pathname === '/v1/seasonalRules/intervals') return Response.json({ status: 'success', result: [{ from: '2027-01-20', to: '2027-01-22', seasonalRule: { id: 7 } }, { from: '2027-02-10', to: '2027-02-10', seasonalRule: { id: 8 } }] })
    const key = url.pathname + url.search
    return key in answers ? Response.json({ status: 'success', result: answers[key] }) : new Response(null, { status: 404 })
  })
}

async function boot() {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'stay-migration-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { constructor(ctx) { this.ctx = ctx } async fetch(request) { if (new URL(request.url).pathname === "/fail") { await this.ctx.storage.put("fail", request.method === "PUT"); return new Response(null, { status: 204 }) } if (await this.ctx.storage.get("fail")) return new Response("Publication refused", { status: 503 }); return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'stay-migration-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: captureEvents().binding, BETTER_AUTH_SECRET: 'migration-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_migration_no_provider_requests', EMAIL_DELIVERY_MODE: 'log_only' } as CloudflareEnv
    await applySchema(db)
    await db.prepare("INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone) VALUES (?, 'Migration Org', 'migration-org', 'migration-org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', ?, 'America/Denver')").bind(ORG, NOW).run()
    for (const [id, role] of [[OWNER, 'owner'], ['migration-member', 'member']] as const) {
      await db.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)').bind(id, id, `${id}@example.test`).run()
      await db.prepare('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, 0)').bind(`m-${id}`, ORG, id, role).run()
    }
    await db.prepare("INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at) VALUES ('cabin', ?, 'cabin', 'Cabin', 'active', 'America/Denver', ?, ?)").bind(ORG, NOW, NOW).run()
    const home = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: { kind: 'stay', name: '0C', variants: [{ name: '0C', prices: [{ unit_amount: 15_000, currency: 'USD' }] }], stay: { location_id: 'cabin', check_in_time: '16:00', check_out_time: '11:00', max_guests: 4, min_nights: 2, assigned_member_id: `m-${OWNER}` } } })
    return { runtime, db, env, home }
  } catch (error) { await runtime.dispose(); throw error }
}

test('a Hostaway listing moves its rules, dated minimums, blocks and stays onto its home, once', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  hostaway(context)
  const { runtime, db, env, home } = await boot()
  try {
    const unmatched = await previewStayMigration(db, env, access, credentials)
    assert.equal(unmatched.listings[0]!.product_id, null)
    assert.equal(unmatched.remaining, 0)
    const body = { ...credentials, homes: { '101': home.id }, gap_nights: { '101': 14 } }
    // The host's own season of that name is another season.
    const { seasonal_rule: own } = await saveSeasonalRule(db, env, access, { name: 'Winter break', price_change_percent: 50 })
    const planned = await previewStayMigration(db, env, access, body)
    assert.partialDeepStrictEqual(planned.listings[0], { product_id: home.id, rules: { min_nights: 21, gap_nights: 14, weekly_percent: 15, monthly_percent: 50, booking_lead_time: null },
      minimums: [{ from: '2027-01-22', to: '2027-01-23', min_stay_arrival: 21 }, { from: '2027-02-01', to: '2027-02-03', min_stay_arrival: 1 }], seasons: [{ source_id: '7', name: 'Winter break', from: '2027-01-20', to: '2027-01-22' }, { source_id: '8', name: 'Winter break', from: '2027-02-10', to: '2027-02-11' }], blocks: [{ from: '2026-11-20', to: '2026-11-22' }, { from: '2027-01-10', to: '2027-01-12' }] })
    assert.deepEqual(planned.listings[0]!.stays.map(stay => [stay.source_id, stay.state, stay.channel]), [['1', 'ready', 'direct'], ['2', 'ready', 'airbnb']])
    assert.deepEqual(planned.seasonal_rules, [{ source_id: '7', name: 'Winter break', saved: false, partial: true }, { source_id: '8', name: 'Winter break', saved: false, partial: false }])
    assert.equal(planned.remaining, 11)

    let moved = await importStayMigration(db, env, access, body)
    if (moved.remaining) moved = await importStayMigration(db, env, access, body)
    assert.equal(moved.remaining, 0)
    const seasons = (await listSeasonalRules(db, access)).sort((a, b) => (a.min_nights ?? 0) - (b.min_nights ?? 0))
    assert.deepEqual(seasons.map(season => [season.name, season.price_change_percent, season.min_nights, season.dates.map(run => run.from)]),
      [['Winter break', 50, null, []], ['Winter break', null, 5, ['2027-01-20']], ['Winter break', null, 7, ['2027-02-10']]])
    assert.equal(seasons[0]!.id, own.id)
    assert.partialDeepStrictEqual(seasons[1], { name: 'Winter break', min_nights: 5, max_nights: 14, restricted_checkin_weekdays: [0], price_change_percent: null, dates: [{ product_id: home.id, from: '2027-01-20', to: '2027-01-22' }] })
    const saved = await readStayHome(db, access, home.id)
    assert.equal(saved.min_nights, 21)
    assert.deepEqual(saved.calendar_rules, { max_days_notice: -1, pricing_rules: [{ rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 7, price_change: 15 }, { rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 28, price_change: 50 }], gap_nights: 14 })
    assert.deepEqual((await db.prepare("SELECT date, closed, min_stay_arrival FROM product_nights WHERE product_id = ? ORDER BY date").bind(home.id).all()).results, [
      { date: '2026-11-20', closed: 1, min_stay_arrival: null }, { date: '2026-11-21', closed: 1, min_stay_arrival: null },
      { date: '2027-01-10', closed: 1, min_stay_arrival: null }, { date: '2027-01-11', closed: 1, min_stay_arrival: null },
      { date: '2027-01-20', closed: 0, min_stay_arrival: 5 }, { date: '2027-01-21', closed: 0, min_stay_arrival: 5 }, { date: '2027-01-22', closed: 0, min_stay_arrival: 21 },
      { date: '2027-02-01', closed: 0, min_stay_arrival: 1 }, { date: '2027-02-02', closed: 0, min_stay_arrival: 1 }, { date: '2027-02-10', closed: 0, min_stay_arrival: 7 }])
    assert.deepEqual((await db.prepare("SELECT idempotency_key, channel, channel_booking_id, total_minor FROM bookings WHERE product_id = ? ORDER BY idempotency_key").bind(home.id).all()).results, [
      { idempotency_key: 'hostaway:1', channel: 'direct', channel_booking_id: null, total_minor: 370_000 },
      { idempotency_key: 'hostaway:2', channel: 'airbnb', channel_booking_id: 'HMTESTAIRBNB', total_minor: 370_000 }])

    // Moving again writes nothing and keeps what the host has since changed.
    const direct = moved.listings[0]!.stays.find(stay => stay.source_id === '1')!
    const stay = await getStay(db, access, direct.booking_id!)
    await updateStay(db, env, access, stay.id, { version: stay.version, guest_name: 'Corrected by host' }, 'en')
    moved = await importStayMigration(db, env, access, body)
    assert.equal(moved.remaining, 0)
    assert.equal((await listSeasonalRules(db, access)).length, 3)
    assert.deepEqual(moved.listings[0]!.stays.map(stay => stay.state), ['existing', 'existing'])
    assert.equal((await getStay(db, access, stay.id)).guest_name, 'Corrected by host')
    await assert.rejects(previewStayMigration(db, env, access, { ...credentials, client_secret: 'wrong' }), (error: { data?: { code?: string } }) => error.data?.code === 'HOSTAWAY_CREDENTIALS_REFUSED')
  } finally { await runtime.dispose() }
})

test('a reviewed Hostaway export moves a stay and a closure without provider credentials', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { runtime, db, env, home } = await boot()
  try {
    const file = { csv: 'Reservation ID,Listing ID,Guest Name,Arrival Date,Departure Date,Channel,Status,Total Price,Currency,Adults\n1,101,Dylan from 1A,2026-12-01,2026-12-24,direct,new,3700,USD,1', paused: true }
    const upload = await advanceHostawayScreen(db, env, access, 'en', { ...file, step: 'upload' })
    assert.equal(upload.next, 'columns')
    const columns = Object.fromEntries(upload.steps.find(step => step.id === 'columns')!.controls!
      .filter(field => field.key.startsWith('columns.')).map(field => [field.key.split('.')[1], field.value]))
    const matching = { ...file, columns, date_format: 'iso', decimal_format: 'dot' }
    const selection = await advanceHostawayScreen(db, env, access, 'en', { ...matching, step: 'columns' })
    assert.equal(selection.next, 'homes')
    const move = { ...matching, listing_0: home.id, checked_blocks: true, blocks: [{ product_id: home.id, from: '2026-12-26', to: '2026-12-27' }] }
    const review = await advanceHostawayScreen(db, env, access, 'en', { ...move, step: 'homes' })
    assert.equal(review.next, 'review')
    assert.equal((await db.prepare("SELECT count(*) AS count FROM bookings WHERE organization_id = ?").bind(ORG).first())?.count, 0)
    const fingerprint = review.steps.find(step => step.id === 'review')?.base?.fingerprint
    const result = await advanceHostawayScreen(db, env, access, 'en', { ...move, fingerprint, step: 'review' })
    assert.equal(result.next, 'verify')
    const verifyStep = result.steps.find(step => step.id === 'verify')!
    assert.equal(verifyStep.back_label, undefined)
    const row = await db.prepare('SELECT id FROM bookings WHERE idempotency_key = ?').bind('hostaway:1').first<{ id: string }>()
    assert.ok(row)
    const saved = await getStay(db, access, row.id)
    assert.deepEqual([saved.product_id, saved.check_in_date, saved.check_out_date, saved.total_minor], [home.id, '2026-12-01', '2026-12-24', 370_000])
    assert.equal((await readStayHome(db, access, home.id)).min_nights, 2)
    assert.deepEqual((await db.prepare('SELECT date, closed FROM product_nights WHERE product_id = ?').bind(home.id).all()).results, [{ date: '2026-12-26', closed: 1 }])
    await db.batch([
      db.prepare(`INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
        VALUES (?, ?, 'channex', 'property', 'room', 'rate', 'complete', 1)`).bind(ORG, home.id),
      db.prepare(`INSERT INTO product_airbnb_listings (organization_id, product_id, listing_id, channel_id, import_stage, enabled)
        VALUES (?, ?, 'listing', 'channel', 'complete', 1)`).bind(ORG, home.id),
      db.prepare(`INSERT INTO channex_connections (id, organization_id, status, channel_id, connected_at)
        VALUES ('connection', ?, 'connected', 'channel', ?)`).bind(ORG, NOW),
    ])
    const fetch = globalThis.fetch
    context.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.hostname !== 'channex.test') return fetch(input, init)
      assert.equal(url.pathname, '/api/v1/channels/channel/action/get_listing_calendar')
      const from = url.searchParams.get('date_from')!
      return Response.json({ data: { calendar: {
        listing_id: 'listing', start_date: from, end_date: url.searchParams.get('date_to'),
        days: Array.from({ length: STAY_CALENDAR_DAYS }, (_, offset) => {
          const date = addLocalDays(from, offset)
          const occupied = (date >= '2026-12-01' && date < '2026-12-24') || date === '2026-12-26'
          return { date, availability: occupied ? 'unavailable' : 'available', daily_price: 150, min_nights: 2, max_nights: 700, closed_to_arrival: false, closed_to_departure: false }
        }),
      } } })
    })
    const handover = await advanceHostawayScreen(db, { ...env, CHANNEX_BASE_URL: 'https://channex.test/api/v1', CHANNEX_API_KEY: 'fixture-key' }, access, 'en',
      { ...move, ...verifyStep.base, step: 'verify' })
    assert.equal(handover.next, 'handover')
    const completed = handover.steps.find(step => step.id === handover.next)!
    assert.equal(completed.rows?.[0]?.summary, 'Occupied dates are protected')
    assert.equal(completed.back_label, undefined)
  } finally { await runtime.dispose() }
})

test('an export holding one night twice on homes that share a unit flags every row that holds it', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const { runtime, db, env, home } = await boot()
  try {
    const other = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: { kind: 'stay', name: '0D', variants: [{ name: '0D', prices: [{ unit_amount: 15_000, currency: 'USD' }] }], stay: { location_id: 'cabin', check_in_time: '16:00', check_out_time: '11:00', max_guests: 4, min_nights: 2, assigned_member_id: `m-${OWNER}` } } })
    await setStayUnit(db, env, access, other.id, home.id)
    // A overlaps B on one listing; C, on the other listing of the same unit, overlaps B only.
    const file = { csv: ['Reservation ID,Listing ID,Guest Name,Arrival Date,Departure Date,Channel,Status,Total Price,Currency,Adults',
      '1,101,Guest A,2026-12-01,2026-12-05,direct,new,600,USD,1', '2,101,Guest B,2026-12-04,2026-12-08,direct,new,600,USD,1', '3,102,Guest C,2026-12-07,2026-12-10,direct,new,450,USD,1'].join('\n'), paused: true }
    const upload = await advanceHostawayScreen(db, env, access, 'en', { ...file, step: 'upload' })
    const columns = Object.fromEntries(upload.steps.find(step => step.id === 'columns')!.controls!
      .filter(field => field.key.startsWith('columns.')).map(field => [field.key.split('.')[1], field.value]))
    const matching = { ...file, columns, date_format: 'iso', decimal_format: 'dot' }
    const listings = (await advanceHostawayScreen(db, env, access, 'en', { ...matching, step: 'columns' })).steps.find(step => step.id === 'homes')!.controls!
      .filter(field => /^listing_\d+$/.test(field.key)).map(field => field.key)
    assert.equal(listings.length, 2)
    const review = await advanceHostawayScreen(db, env, access, 'en', { ...matching, listing_0: home.id, listing_1: other.id, checked_blocks: true, step: 'homes' })
    const summaries = Object.fromEntries(review.steps.find(step => step.id === 'review')!.rows!.filter(row => !row.heading).map(row => [row.id, row.summary]))
    const ready = (await advanceHostawayScreen(db, env, access, 'en', { ...matching, csv: file.csv.split('\n').slice(0, 2).join('\n'), listing_0: home.id, checked_blocks: true, step: 'homes' }))
      .steps.find(step => step.id === 'review')!.rows!.find(row => row.id === '1')!.summary
    assert.equal(new Set(Object.values(summaries)).size, 1, JSON.stringify(summaries))
    assert.notEqual(summaries['3'], ready, 'C needs attention though the row it overlaps was already flagged')
    assert.equal(review.steps.find(step => step.id === 'review')!.next_label, undefined)
  } finally { await runtime.dispose() }
})

test('the migration route reads Hostaway only for an owner of the selected organization', { timeout: 120_000 }, async context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) })
  const fetches = hostaway(context)
  const hostawayReads = () => fetches.mock.calls.filter(call => String(call.arguments[0] instanceof Request ? call.arguments[0].url : call.arguments[0]).startsWith('https://api.hostaway.com/')).length
  const { runtime, db, env, home } = await boot()
  try {
    const password = 'MigrationProof123!'
    for (const id of [OWNER, 'migration-member']) await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, 0, 0)").bind(`account-${id}`, id, id, await hashPassword(password)).run()
    const login = async (id: string) => {
      const response = await createAuth(env).api.signInEmail({ body: { email: `${id}@example.test`, password }, asResponse: true })
      assert.equal(response.status, 200)
      return response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
    }
    const app = new H3()
    app.post('/api/dashboard/stays/migration/preview', previewRoute)
    const request = (cookie: string, org = 'migration-org', body: unknown = credentials) => app.request(Object.assign(new Request(`https://proof.example/api/dashboard/stays/migration/preview?org=${org}`, { method: 'POST', headers: { cookie, origin: 'https://proof.example', 'content-type': 'application/json' }, body: JSON.stringify(body) }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal((await request('')).status, 401)
    assert.equal((await request(await login('migration-member'))).status, 403)
    const owner = await login(OWNER)
    assert.equal((await request(owner, 'another-business')).status, 404)
    const invalid = await request(owner, 'migration-org', { step: 'upload', paused: true, csv: 'missing-data' })
    assert.equal(invalid.status, 422)
    assert.partialDeepStrictEqual(await invalid.json(), { message: 'Choose a readable CSV file under 1 MB.', data: { code: 'HOSTAWAY_EXPORT_INVALID' } })
    assert.equal(hostawayReads(), 0)
    const file = { csv: 'Reservation ID,Listing ID,Guest Name,Arrival Date,Departure Date,Channel,Status,Total Price,Currency,Adults\n1,101,Dylan from 1A,2026-12-01,2026-12-24,direct,new,3700,USD,1', paused: true }
    const upload = await (await request(owner, 'migration-org', { ...file, step: 'upload' })).json() as Awaited<ReturnType<typeof advanceHostawayScreen>>
    const columns = Object.fromEntries(upload.steps.find(step => step.id === 'columns')!.controls!
      .filter(field => field.key.startsWith('columns.')).map(field => [field.key.split('.')[1], field.value]))
    const response = await request(owner, 'migration-org', { ...file, columns, date_format: 'iso', decimal_format: 'dot', listing_0: home.id, checked_blocks: true, ...credentials, step: 'homes' })
    assert.equal(response.status, 200, await response.clone().text())
    const reviewed = await response.json() as Awaited<ReturnType<typeof advanceHostawayScreen>>
    assert.equal(reviewed.next, 'review')
    assert.equal(reviewed.steps.find(step => step.id === 'homes')!.controls!.filter(field => /^listing_\d+$/.test(field.key)).length, 1)
    assert.equal(reviewed.steps.find(step => step.id === 'review')!.rows!.filter(row => row.heading).length, 2)
    assert.ok(hostawayReads() > 0)
  } finally { await runtime.dispose() }
})

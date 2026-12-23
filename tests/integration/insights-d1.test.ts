import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3Event } from 'h3'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import insightsIndexRoute from '../../server/api/dashboard/insights/index.get.ts'
import { prepareDashboardMenu } from '../../server/utils/dashboard-menu.ts'
import insightsRoute from '../../server/api/dashboard/insights/[section]/[page].get.ts'
import { getRequestDataMetrics } from '../../server/utils/request-metrics.ts'
import { bindDatabaseEvents, executeBatch, type DbClient } from '../../server/db/index.ts'
import { recordTenantPageview } from '../../server/utils/pageview-tracking.ts'
import { createProductBooking } from '../../server/domain/product-bookings.ts'
import { recordOrganizationConversionEvent } from '../../server/utils/organization-conversions.ts'
import { executeGuestThreadOperation } from '../../server/domain/guest-threads/operations.ts'
import { listBookableSessions } from '../../server/utils/availability.ts'
import { createStay, setStayNights, setStayUnit } from '../../server/domain/stays.ts'
import { createProduct, setProductPublication } from '../../server/utils/product-management.ts'
import { prepareInsightsIndex, prepareInsightsOverview, readInsightsPage, type InsightsReader } from '../../server/domain/insights.ts'
import { handleAnalyticsTools } from '../../server/utils/mcp-tools/analytics.ts'
import { addLocalDays, localDateAt, localDateTimeToInstant, localNow } from '../../utils/timezone.ts'
import { createTables } from './support/table-product.ts'
import { buyStay } from './support/stay-checkout.ts'
import { captureEvents } from './support/events.ts'
import { addHomePhotos } from './support/home-photos.ts'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import { insightsIndexSchema, insightsPageSchema, type InsightsPage } from '../../shared/insights.ts'
import { applySchema } from './support/schema.ts'

// The index and overview as the dashboard reads them, scoped to the reader's organization instead of the session's.
const scope = (id: string | null) => id === null ? { sql: 'NULL', params: [] } : { sql: '?', params: [id] }
async function insightsIndex(db: DbClient, reader: InsightsReader) {
  const plan = prepareInsightsIndex(scope(reader.organizationId))
  return plan.read(reader, await executeBatch(db, plan.queries))
}
async function insightsOverview(db: DbClient, reader: InsightsReader, days: string, opportunities: boolean) {
  const plan = prepareInsightsOverview(db, days, { organization: scope(reader.organizationId), analyticsOrganization: scope(reader.analytics ? reader.organizationId : null),
    opportunitiesOrganization: scope(opportunities ? reader.organizationId : null), reviewScope: reader.analytics ? null : { sql: '0', params: [] } })
  return plan.read(reader, opportunities, opportunities, await executeBatch(db, plan.queries))
}


const TZ = 'Asia/Bangkok'

async function openDb(name: string) {
  const runtime = new Miniflare({ workers: [{ config: {
    name, compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: name, exportName: 'Hub' } },
  } }] })
  const db = await runtime.getD1Database('DB')
  await applySchema(db)
  const queue = captureEvents()
  const env = { ...await runtime.getBindings<CloudflareEnv>(), DB: db, EVENTS: queue.binding, BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://insights.example', STRIPE_SECRET_KEY: 'sk_test_no_provider_requests',
    NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://insights.example', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-reply-proof', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } as CloudflareEnv
  bindDatabaseEvents(db, env)
  return { runtime, db, env }
}

const metrics = (page: InsightsPage) => Object.fromEntries(page.metrics.map(metric => [metric.key, metric.display]))
const rows = (page: InsightsPage) => page.list?.kind === 'rows' ? page.list.rows.map(row => [row.label, ...row.cells]) : []
const point = (page: InsightsPage, key: string, date: string) => page.series.charts[key]!.points[page.series.dates.findIndex(day => day.date === date)]!.value

test('Insights reads a restaurant from visit to payment: sources, bookings, value and conversion', { timeout: 120_000 }, async (t) => {
  const { runtime, db, env } = await openDb('insights-tables')
  try {
    const now = new Date().toISOString()
    const open = JSON.stringify({ periods: [{ open: { day: 0, hour: 0, minute: 0 } }] })
    await db.batch([
      db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, timezone, analytics_data_start_at)
        VALUES ('org-tables', 'Tables', 'tables', 'tables', '{}', 'tenant-theme-v1', 'THB', 'active', 'active', 'flat', 'restaurant', ?, '2000-01-01T00:00:00.000Z')`).bind(TZ),
      db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('tables-en', 'org-tables', 'en', 1, 'published')"),
      db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('tables-owner', 'Owner', 'owner@tables.example', 1, 0, 0)"),
      db.prepare(`INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ('m-tables-owner', 'org-tables', 'tables-owner', 'owner', 0)`),
      ...['loc-beach', 'loc-town'].map(id => db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, opening_hours, created_at, updated_at) VALUES (?, 'org-tables', ?, ?, 'active', ?, ?, ?, ?)`)
        .bind(id, id, id === 'loc-beach' ? 'Beach' : 'Town', TZ, open, now, now)),
    ])
    // Keep publication's first seating ahead of the write, including runs crossing a half-hour.
    const seatingTime = `${String((Number(localNow(TZ).time.slice(0, 2)) + 2) % 24).padStart(2, '0')}:00`
    const tables = Object.fromEntries(await Promise.all(['loc-beach', 'loc-town'].map(async locationId => [locationId, await createTables(db, env, {
      organizationId: 'org-tables', locationId, actorId: 'tables-owner', memberId: 'm-tables-owner', name: `Tables ${locationId}`, durationMinutes: 120, seats: 10, open: seatingTime, lastSeating: seatingTime, currency: 'THB' })])))
    const today = localDateAt(new Date(), TZ)
    const dinnerDate = addLocalDays(today, 2)
    const seating = async (locationId: string) => {
      const at = localDateTimeToInstant(dinnerDate, seatingTime, TZ, 'reject').toISOString()
      const [found] = await listBookableSessions(db, { env, organizationId: 'org-tables', productId: tables[locationId]!.id, fromInstant: at, toInstant: new Date(Date.parse(at) + 60_000).toISOString() })
      assert.equal(found?.starts_at, at)
      return found!.id
    }
    // Two visitors: one from a Google ad who opens the beach's tables, one typing the address who opens the town's.
    const visitor = (n: number) => ({ session: `3333333${n}-3333-4333-8333-333333333333`, visitor: `4444444${n}-4444-4444-8444-444444444444` })
    const arrivals = [{ ...visitor(1), locationId: 'loc-beach', attribution: { gclid: 'ad-click' } }, { ...visitor(2), locationId: 'loc-town', attribution: {} }]
    for (const [index, arrival] of arrivals.entries()) {
      const base = { organizationId: 'org-tables', timezone: TZ, locale: 'en', referrerHost: null, internalHosts: ['tables.example'], userAgent: 'Desktop', ipHash: 'h',
        sessionId: arrival.session, visitorId: arrival.visitor, country: 'th', region: null, city: null, locationId: arrival.locationId, pageId: null, recipe: null, now }
      await recordTenantPageview(db, { ...base, eventId: `pv-home-${index}`, pagePath: '/', attribution: arrival.attribution, pageType: 'home' })
      await recordTenantPageview(db, { ...base, eventId: `pv-tables-${index}`, pagePath: `/reservations/${arrival.locationId}`, attribution: {}, pageType: 'product', productId: tables[arrival.locationId]!.id })
    }
    const [ad, direct] = arrivals.map(arrival => ({ headers: new Headers({ cookie: `kc_session_id=${arrival.session}; kc_visitor_id=${arrival.visitor}`, 'user-agent': 'Desktop' }) }))
    // Each visitor books a table on the site; the owner adds a third by hand.
    const guestEvent = (origin: { headers: Headers }) => new H3Event(Object.assign(new Request('https://tables.example/api/products', { headers: origin.headers }), { runtime: { cloudflare: { env } } }))
    const book = async (origin: { headers: Headers } | null, locationId: string, email: string, key: string) => {
      const result = await createProductBooking(origin ? guestEvent(origin) : new H3Event(Object.assign(new Request('https://tables.example/api/mcp'), { runtime: { cloudflare: { env } } })), {
        organizationId: 'org-tables', slug: tables[locationId]!.slug, financialWritesAllowed: false,
        ...(origin ? {} : { operator: { userId: 'tables-owner', idempotencyKey: key, source: 'operator', externalReference: null, guestAcknowledgement: false } }),
        body: { guest_name: 'Guest', guest_email: email, guest_phone: '+66812345678', product_session_id: await seating(locationId), party_size: key === 'town' ? 4 : 2, ...(origin ? { idempotency_key: key } : {}) } })
      assert.equal(result.status, 201, JSON.stringify(result.body))
      return { requestId: String(result.body.conversation_id), bookingId: String(result.body.booking_id) }
    }
    const beach = await book(ad, 'loc-beach', 'beach@tables.example', 'beach')
    const town = await book(direct, 'loc-town', 'town@tables.example', 'town')
    const entered = await book(null, 'loc-beach', 'entered@tables.example', 'entered')
    // The booking keeps how its guest arrived, read back from the row; one the owner added has none.
    assert.deepEqual((await db.prepare('SELECT id, website_source FROM bookings ORDER BY id').all<{ id: string; website_source: string | null }>()).results
      .map(row => [row.id, row.website_source]).sort(), [[beach.bookingId, 'Google Ads'], [town.bookingId, 'Direct'], [entered.bookingId, null]].sort())
    const cancelled = await executeGuestThreadOperation(db, { threadId: town.requestId, organizationId: 'org-tables', action: 'cancel', actorUserId: 'tables-owner', idempotencyKey: 'cancel-town', env, financialWritesAllowed: false })
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled))
    for (const [paymentId, bookingId, collected, refunded] of [['pay-entered', entered.bookingId, 160500, 0], ['pay-beach', beach.bookingId, 53500, 3500]] as const) {
      await db.prepare(`INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, location_id, currency, amount, captured_amount, refunded_amount, price_snapshot_json, created_at, updated_at)
        VALUES (?, 'org-tables', 'acct_tables', 0, 'booking', ?, 'loc-beach', 'THB', ?, ?, ?, '{}', ?, ?)`).bind(paymentId, bookingId, collected, collected, refunded, now, now).run()
    }

    const reader: InsightsReader = { locale: 'en', organizationId: 'org-tables', slug: 'tables', timezone: TZ, defaultCurrency: 'THB', userId: 'tables-owner', analytics: true }
    const range = { start_date: addLocalDays(today, -1), end_date: addLocalDays(today, 3) }
    const read = (page: string, query: Record<string, string> = {}) => readInsightsPage(db as never, reader, page, { ...range, ...query }, env)
    const index = await insightsIndex(db, reader)
    // A restaurant's pages, in its words: no homes, Reservations, Returning diners.
    assert.deepEqual(index.sections.map(section => [section.title, section.pages.map(page => page.title)]), [['Quality', ['Overall quality']],
      ['Reservations & rates', ['Reservations', 'Cancellation rate', 'Party size', 'Average value', 'Income by channel']],
      ['Conversion', ['Reservation conversion', 'Reservation lead time', 'Returning diners', 'Page views', 'Top pages', 'Sources']], ['Marketing', ['Instagram', 'Google Ads', 'YouTube']]])

    for (const length of ['7', '30', '365']) {
      const overview = await insightsOverview(db, reader, length, true)
      assert.equal((Date.parse(overview.range.end_date) - Date.parse(overview.range.start_date)) / 86_400_000 + 1, Number(length))
      assert.deepEqual(overview.summary.map(metric => [metric.page, metric.key]), [['rates/bookings', 'confirmed'], ['rates/average-value', 'income'], ['quality/overall-rating', 'five_star']])
      assert.deepEqual(overview.sections.map(section => section.title), ['Quality', 'Reservations & rates', 'Conversion'])
      assert.equal(overview.sections[1]!.metrics[0]!.label, 'Reservations')
      assert.equal(overview.sections[2]!.metrics.at(-1)!.label, 'Returning diners')
      const shown = [...overview.summary, ...overview.sections.flatMap(section => section.metrics)], amounts = ['income', 'average_value']
      // An amount on the overview is short, in the currency's symbol. These tables are booked for the coming days, so nothing is counted yet.
      assert.deepEqual(shown.filter(metric => amounts.includes(metric.key)).map(metric => metric.display), ['฿0', '—'])
      for (const metric of shown.filter(metric => !amounts.includes(metric.key))) {
        const detail = await readInsightsPage(db as never, reader, metric.page, overview.range, env)
        assert.equal(metric.display, detail.metrics.find(value => value.key === metric.key)!.display)
      }
    }
    const staffOverview = await insightsOverview(db, { ...reader, analytics: false }, '7', false)
    assert.deepEqual(staffOverview.sections.map(section => section.id), ['quality'])
    assert.deepEqual(staffOverview.opportunities, [])
    await assert.rejects(insightsOverview(db, reader, '8', false), (error: { statusCode?: number; data?: { code?: string; field?: string } }) => error.statusCode === 400 && error.data?.code === 'INVALID_FILTER' && error.data?.field === 'days')

    const bookings = await read('rates/bookings')
    assert.equal(bookings.title, 'Reservations')
    assert.deepEqual(metrics(bookings), { confirmed: '2', requested: '3', confirmed_share: '66.7%' })
    assert.deepEqual([point(bookings, 'confirmed', dinnerDate), point(bookings, 'requested', dinnerDate), point(bookings, 'requested', range.start_date)], [2, 3, 0])
    assert.deepEqual(rows(bookings).sort(), [[`Tables loc-beach`, '2', '2'], [`Tables loc-town`, '0', '1']])
    // One kind is booked, so the chip offers the two locations only.
    assert.deepEqual(bookings.filters.offering, { label: 'All offerings', choices: [{ param: 'location_id', legend: 'Location', selected: 'all',
      options: [{ value: 'all', label: 'All locations' }, { value: 'loc-beach', label: 'Beach' }, { value: 'loc-town', label: 'Town' }] }] })
    const atTown = await read('rates/bookings', { location_id: 'loc-town' })
    assert.deepEqual(metrics(atTown), { confirmed: '0', requested: '1', confirmed_share: '0%' })
    assert.equal(atTown.filters.offering?.label, 'All offerings · Town')

    assert.deepEqual(metrics(await read('rates/cancellation-rate')), { cancellation_rate: '33.3%', cancelled: '1', bookings: '3' })
    assert.deepEqual(metrics(await read('rates/party-size')), { average_party: '2', largest_party: '2' })
    assert.deepEqual(metrics(await read('rates/average-value')), { average_value: 'THB\u00a01,052.50', income: 'THB\u00a02,105.00' })
    const income = await read('rates/income-by-channel')
    assert.deepEqual(metrics(income), { income: 'THB\u00a02,105.00', direct: 'THB\u00a02,105.00', refunded: 'THB\u00a035.00' })
    assert.deepEqual(rows(income), [['Direct', 'THB\u00a02,105.00']])

    // The ad visitor calls the beach twice and follows a dish's order link once: each click's own write counts it.
    const click = (id: string, eventName: 'phone_click' | 'product_order_external_click') => recordOrganizationConversionEvent(db, ad, {
      organizationId: 'org-tables', eventName, stage: 'external_handoff', surface: 'website', id, timezone: TZ,
      ...(eventName === 'product_order_external_click' ? { entityType: 'product', entityId: tables['loc-beach']!.id } : {}) })
    await click('55555551-5555-4555-8555-555555555555', 'phone_click')
    await click('55555552-5555-4555-8555-555555555555', 'phone_click')
    await click('55555553-5555-4555-8555-555555555555', 'product_order_external_click')
    const conversion = await read('conversion/booking-conversion')
    assert.deepEqual(metrics(conversion), { conversion: '100%', views: '2', bookings: '2', clicked_to_call: '2', clicked_to_order: '1' })
    assert.deepEqual(conversion.metrics.slice(3).map(metric => metric.label), ['Clicked to call', 'Clicked to order'])
    assert.equal(point(conversion, 'clicked_to_call', today), 2)
    assert.equal(point(conversion, 'conversion', range.start_date), null)
    assert.equal(point(conversion, 'bookings', range.start_date), 0)
    assert.equal(point(atTown, 'confirmed_share', dinnerDate), 0)
    assert.equal(point(atTown, 'confirmed_share', range.start_date), null)
    // A restaurant's site has no click to book; clicks are not about one kind, so a kind's page has none.
    assert.deepEqual(metrics(await read('conversion/booking-conversion', { kind: 'table' })), { conversion: '100%', views: '2', bookings: '2' })
    assert.equal(conversion.metrics[1]!.label, 'Table page views')
    const lead = await read('conversion/lead-time')
    assert.equal(lead.subtitle, 'Website bookings')
    assert.deepEqual(metrics(lead), { average_lead: '2 days', within_3_days: '100%' })
    const returning = await read('conversion/returning')
    assert.equal(returning.title, 'Returning diners')
    assert.deepEqual(metrics(returning), { returning_share: '0%', returning: '0' })

    const views = await read('conversion/page-views')
    assert.deepEqual(metrics(views), { page_views: '4', change: '—' })
    assert.equal(point(views, 'page_views', today), 4)
    const top = await read('conversion/top-pages')
    assert.deepEqual(metrics(top), { page_views: '4', pages_viewed: '3', most_viewed: '/' })
    assert.deepEqual(rows(top), [['/', '2'], ['/reservations/loc-beach', '1'], ['/reservations/loc-town', '1']])
    // Four weeks from Monday, January 1, 2024: a page viewed on two days of one week is one page viewed that week.
    await db.batch(['2024-01-01', '2024-01-02'].map(date => db.prepare(`INSERT INTO analytics_summaries (id, organization_id, kind, date, key, payload_json)
      VALUES (?, 'org-tables', 'page_day', ?, '/', '{"page_views":1}')`).bind(`home-${date}`, date)))
    const weekly = await read('conversion/top-pages', { start_date: '2024-01-01', end_date: '2024-01-28' })
    assert.deepEqual(['page_views', 'pages_viewed'].map(key => weekly.series.charts[key]!.points.map(item => item.value)), [[2, 0, 0, 0], [1, 0, 0, 0]])
    const sources = await read('conversion/sources')
    assert.deepEqual(metrics(sources), { visits: '2', website_bookings: '2', search_bookings: '0' })
    // A booking someone added is not a website visitor's: Sources lists only where visitors came from.
    assert.deepEqual(rows(sources), [['Google Ads', '1', '1'], ['Direct', '1', '1']])

    // A page reads only the filters it has; a kind it does not describe is refused.
    await assert.rejects(read('conversion/page-views', { kind: 'table' }), (error: { statusCode?: number }) => error.statusCode === 400)
    await assert.rejects(read('rates/occupancy-rate', { kind: 'table' }), (error: { statusCode?: number }) => error.statusCode === 400)
    await assert.rejects(read('conversion/booking-conversion', { location_id: 'loc-beach' }), (error: { statusCode?: number }) => error.statusCode === 400)
    // Marketing comes through the same read: without the Growth plan it says so and where to fix it.
    const instagram = await read('marketing/instagram')
    assert.deepEqual([instagram.note, instagram.action, instagram.metrics, instagram.list], ['Instagram insights require the Growth plan.', { label: 'Instagram settings', to: '/dashboard/tables/integrations/instagram' }, [], null])
    const youtube = await read('marketing/youtube')
    assert.deepEqual([youtube.note, youtube.action, youtube.metrics, youtube.list], ['YouTube requires the Growth plan.', { label: 'YouTube settings', to: '/dashboard/tables/integrations/youtube' }, [], null])

    // MCP reads the same page.
    const tool = await handleAnalyticsTools({ toolName: 'get_organization_analytics', args: { page: 'conversion/sources', ...range }, organization: { db, organizationId: 'org-tables', env } } as never)
    assert.deepEqual(tool, sources)

    await t.test('Empty totals plot zero beside the previous period', async () => {
      const earlier = addLocalDays(today, -1)
      await db.batch([
        db.prepare("UPDATE analytics_summaries SET payload_json = json_set(payload_json, '$.page_views', 10004) WHERE organization_id = 'org-tables' AND kind = 'organization_day' AND date = ?").bind(today),
        db.prepare("INSERT INTO analytics_summaries (id, organization_id, kind, date, key, payload_json) SELECT id || '-prior', organization_id, kind, ?, key, json_set(payload_json, '$.page_views', 10000) FROM analytics_summaries WHERE organization_id = 'org-tables' AND kind = 'organization_day' AND date = ?").bind(earlier, today),
      ])
      const chart = async (date: string) => (await read('conversion/page-views', { start_date: date, end_date: date })).series.charts.page_views!
      assert.equal((await chart(today)).change_sentence, '“Page views” stayed the same compared to the previous 1 day.')
      const empty = await chart(addLocalDays(today, 1))
      assert.deepEqual(empty.points.map(point => point.value), [0])
      assert.deepEqual(empty.previous_points?.map(point => point.value), [10004])
      assert.equal(empty.change_sentence, undefined)
    })

    await t.test('Quality reads scored categories through the dashboard route in one D1 batch', async () => {
      const password = 'InsightsFixture123!'
      await db.batch([
        db.prepare(`INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt)
          VALUES ('a-tables-owner', 'tables-owner', 'credential', 'tables-owner', ?, 0, 0)`).bind(await hashPassword(password)),
        ...[
          ['beach-earlier', 'loc-beach', addLocalDays(today, -1), 'The meal was excellent.', 2],
          ['beach-later', 'loc-beach', today, 'The meal could improve.', 5],
          ['beach-prior', 'loc-beach', addLocalDays(today, -2), null, 4],
          ['town-historical', 'loc-town', addLocalDays(today, -400), null, 3],
        ].map(([id, location, day, text, rating]) => db.prepare(`INSERT INTO reviews (id, organization_id, product_id, location_id, rating, status, original_review_date, content, author_name)
          VALUES (?, 'org-tables', ?, ?, ?, 'approved', ?, ?, 'Guest')`).bind(id, tables[String(location)]!.id, location, rating, day, text)),
        db.prepare(`INSERT INTO review_category_ratings (review_id, category, rating) VALUES
          ('beach-earlier', 'food', 5), ('beach-later', 'food', 2), ('beach-later', 'service', 4),
          ('beach-prior', 'food', 4), ('town-historical', 'atmosphere', 3)`),
      ])

      const signed = await createAuth(env).api.signInEmail({ body: { email: 'owner@tables.example', password }, asResponse: true })
      assert.equal(signed.status, 200)
      const token = signed.headers.get('set-auth-token')
      assert.ok(token)
      const app = new H3()
      app.get('/api/dashboard/insights', insightsIndexRoute)
      app.get('/api/dashboard/insights/:section/:page', async (event) => {
        const response = await insightsRoute(event)
        const { batchRoundTrips, singleStatementRoundTrips } = getRequestDataMetrics(event)
        assert.deepEqual([batchRoundTrips, singleStatementRoundTrips], [1, 0])
        return response
      })
      const filters = new URLSearchParams({ org: 'tables', kind: 'table', location_id: 'loc-beach', start_date: addLocalDays(today, -1), end_date: today })
      const request = (page: string) => app.request(Object.assign(new Request(`https://insights.example/api/dashboard/insights${page ? `/${page}` : ''}?${filters}`, {
        headers: { authorization: `Bearer ${token}` },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      const page = async (id: string) => {
        const response = await request(id)
        assert.equal(response.status, 200, await response.clone().text())
        return insightsPageSchema.parse(await response.json())
      }
      const overall = await page('quality/overall-rating')
      assert.deepEqual(overall.category_averages, [
        { page: 'quality/food', key: 'food', label: 'Food', display: '3.5' },
        { page: 'quality/service', key: 'service', label: 'Service', display: '4.0' },
      ])
      const food = await page('quality/food')
      assert.deepEqual(metrics(food), { five_star: '50%', food: '3.5', ratings: '2' })
      assert.deepEqual(food.metrics.map(metric => metric.key), ['five_star', 'food', 'ratings'])
      assert.equal(food.series.empty, undefined)
      assert.equal(food.series.charts.food?.change_sentence, '“Food” went down 12.5% compared to the previous 2 days.')
      assert.deepEqual(food.series.charts.food?.previous_points?.map(point => point.value), [null, 4])
      assert.equal(food.series.charts.five_star?.change_sentence, '“5-star food ratings” went up 50.0 points compared to the previous 2 days.')
      assert.deepEqual(food.series.charts.five_star?.previous_points?.map(point => point.value), [null, 0])
      assert.deepEqual(food.series.charts.food?.points.map(point => point.value), [5, 2])
      assert.equal(food.list?.kind, 'reviews')
      assert.deepEqual(food.list.reviews.map(({ id, rating, category_rating, content }) => [id, rating, category_rating, content]), [
        ['beach-later', 5, '2', 'The meal could improve.'], ['beach-earlier', 2, '5', 'The meal was excellent.'],
      ])
      assert.equal(food.list.reviews[0]?.author, 'Guest')
      assert.equal(overall.list?.kind, 'reviews')
      assert.equal(food.list.reviews[0]?.author, overall.list.reviews.find(review => review.id === 'beach-later')?.author)

      const empty = await page('quality/atmosphere')
      assert.deepEqual(metrics(empty), { five_star: '—', atmosphere: '—', ratings: '—' })
      assert.deepEqual(empty.series.charts.atmosphere?.points.map(point => point.value), [null, null])
      assert.equal(empty.series.charts.atmosphere?.change_sentence, undefined)
      assert.equal(empty.series.empty, 'Ratings for this period will show here once a review comes in.')
      assert.equal(empty.list?.kind, 'reviews')
      assert.deepEqual([empty.list.reviews, empty.list.homes, empty.list.empty], [[], undefined, 'No Atmosphere ratings in this period.'])
      assert.ok(empty.filters.offering?.choices.some(choice => choice.param === 'location_id' && choice.selected === 'loc-beach'))
      assert.equal(empty.filters.range.end_date, today)

      const missing = await request('quality/cleanliness')
      assert.equal(missing.status, 404)
      assert.equal((await missing.json() as { message: string }).message, 'Insights page not found')

      const rates = await page('rates/bookings')
      const indexResponse = await request('')
      assert.equal(indexResponse.status, 200)
      const index = insightsIndexSchema.parse(await indexResponse.json())
      assert.deepEqual(index.sections.find(section => section.id === 'quality')?.category_pages, [
        { id: 'quality/food', title: 'Food' },
        { id: 'quality/service', title: 'Service' },
        { id: 'quality/atmosphere', title: 'Atmosphere' },
      ])
      assert.deepEqual(rates.index, index)
      assert.deepEqual(overall.index, index)
      assert.deepEqual(empty.index, index)
      assert.equal(prepareDashboardMenu(false, 'en', new Date('2026-06-15T00:00:00.000Z')).queries.length, 11)

      await db.prepare("UPDATE organization SET vertical = 'agency' WHERE id = 'org-tables'").run()
      const agencyIndex = await request('')
      assert.equal(agencyIndex.status, 200)
      assert.deepEqual(insightsIndexSchema.parse(await agencyIndex.json()).sections, [
        { id: 'conversion', title: 'Conversion', pages: [
          { id: 'conversion/page-views', title: 'Page views' },
          { id: 'conversion/top-pages', title: 'Top pages' },
        ] },
      ])
    })
  } finally { await runtime.dispose() }
})

test('Insights reads a home: occupancy, length of stay and nightly rate, and who added each stay', { timeout: 120_000 }, async () => {
  const { runtime, db, env } = await openDb('insights-stays')
  try {
    for (const statement of [
      `INSERT INTO organization (id, name, slug, subdomain, default_currency, timezone, vertical, theme_id, analytics_data_start_at) VALUES ('org-stays', 'Retreat', 'retreat', 'retreat', 'USD', '${TZ}', 'lodging', 'tenant-theme-v1', '2000-01-01T00:00:00.000Z')`,
      "INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('stays-en', 'org-stays', 'en', 1, 'published')",
      "INSERT INTO user (id, name, email) VALUES ('stays-owner', 'Owner', 'owner@stays.example')",
      "INSERT INTO member (id, organizationId, userId, role) VALUES ('m-stays-owner', 'org-stays', 'stays-owner', 'owner')",
      `INSERT INTO member_scheduling (member_id, organization_id, timezone, weekly_json, time_off_json, public_name, public_bio, public_approved, updated_at, updated_by)
        VALUES ('m-stays-owner', 'org-stays', '${TZ}', '[]', '[]', 'Owner', NULL, 1, '2026-10-15T00:00:00.000Z', 'stays-owner')`,
      `INSERT INTO business_locations (id, organization_id, slug, title, timezone, status) VALUES ('loc-stays', 'org-stays', 'retreat', 'Retreat', '${TZ}', 'active')`,
    ]) await db.prepare(statement).run()
    const access = { organizationId: 'org-stays', actorId: 'stays-owner', manage: true }
    const home = await createProduct(db, { env, organizationId: 'org-stays', actor: { actorId: 'stays-owner' }, publication: { published: false }, product: {
      kind: 'stay', name: 'Cabin', variants: [{ name: 'Cabin', prices: [{ unit_amount: 15000, currency: 'USD' }] }],
      stay: { location_id: 'loc-stays', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 2, assigned_member_id: 'm-stays-owner' },
    } })
    await addHomePhotos(db, 'org-stays', home.id)
    await setProductPublication(db, { env, organizationId: 'org-stays', productId: home.id, published: true, actor: { actorId: 'stays-owner' } })
    const today = localDateAt(new Date(), TZ)
    // The host adds a three-night stay; a guest buys two nights on the site; the host closes two more.
    await createStay(db, env, access, { product_id: home.id, idempotency_key: 'host-stay', check_in_date: addLocalDays(today, 5), check_out_date: addLocalDays(today, 8),
      adults: 2, guest_name: 'Bo', guest_email: 'bo@stays.example', total_minor: 36000 })
    const signed = await createAuth(env).api.signInAnonymous({ headers: new Headers(), returnHeaders: true })
    const bought = await buyStay(db, env, { id: 'bought', organizationId: 'org-stays', productId: home.id, locationId: 'loc-stays', timezone: TZ,
      checkIn: addLocalDays(today, 10), checkOut: addLocalDays(today, 12), adults: 2, nightlyMinor: 12000, currency: 'USD', buyerUserId: signed.response!.user.id,
      guest: { name: 'Ana', email: 'ana@stays.example', phone: null, notes: null } })
    await setStayNights(db, env, access, { product_id: home.id, from: addLocalDays(today, 15), to: addLocalDays(today, 17), closed: true })
    // A checkout guest with no analytics session has no recorded source, and neither has the host's stay.
    assert.deepEqual((await db.prepare('SELECT id, website_source FROM bookings').all<{ id: string; website_source: string | null }>()).results.map(row => [row.id === bought.id, row.website_source]).sort(),
      [[false, null], [true, null]])

    const reader: InsightsReader = { locale: 'en', organizationId: 'org-stays', slug: 'retreat', timezone: TZ, defaultCurrency: 'USD', userId: 'stays-owner', analytics: true }
    const read = (page: string) => readInsightsPage(db as never, reader, page, { start_date: today, end_date: addLocalDays(today, 19) }, env)
    const overview = await insightsOverview(db, reader, '30', true)
    assert.equal((Date.parse(overview.range.end_date) - Date.parse(overview.range.start_date)) / 86_400_000 + 1, 30)
    assert.deepEqual(overview.summary.map(metric => [metric.page, metric.key]), [['rates/occupancy-rate', 'nights_booked'], ['rates/nightly-rate', 'income'], ['quality/overall-rating', 'five_star']])
    assert.equal(overview.sections[1]!.title, 'Occupancy & rates')
    assert.deepEqual(overview.sections[1]!.metrics.map(metric => metric.page), ['rates/occupancy-rate', 'rates/cancellation-rate', 'rates/length-of-stay', 'rates/nightly-rate'])
    for (const metric of overview.summary.filter(metric => metric.key !== 'income')) {
      const detail = await readInsightsPage(db as never, reader, metric.page, overview.range, env)
      assert.equal(metric.display, detail.metrics.find(value => value.key === metric.key)!.display)
    }
    // A home has no earlier rate to change from before the day it was added.
    const added = await read('rates/occupancy-rate')
    assert.equal(added.list?.kind, 'rows')
    assert.deepEqual([metrics(added).occupancy, added.list.rows[0]!.change, added.series.charts.occupancy!.previous_points, added.series.charts.occupancy!.change_sentence], ['27.8%', '—', undefined, undefined])
    await db.prepare("UPDATE products SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").bind(home.id).run()
    const occupancy = await read('rates/occupancy-rate')
    assert.equal((await insightsIndex(db, reader)).sections[1]!.title, 'Occupancy & rates')
    // 20 nights, 2 closed: 5 of 18 open nights booked and 13 open nights unbooked.
    assert.deepEqual(metrics(occupancy), { occupancy: '27.8%', nights_booked: '5 nights', nights_blocked: '2 nights', nights_unbooked: '13 nights' })
    const chart = occupancy.series.charts.occupancy!
    assert.deepEqual(chart.points.map(point => point.value), [0, 0, 0, 0, 0, 100, 100, 100, 0, 0, 100, 100, 0, 0, 0, null, null, 0, 0, 0])
    assert.deepEqual(chart.previous_points?.map(point => point.value), Array(20).fill(0))
    assert.equal(chart.change_sentence, '“Occupancy rate” went up 27.8 points compared to the previous 20 days.')
    assert.deepEqual([chart.points[15], chart.points[5]], [{ value: null, display: 'No Occupancy rate' }, { value: 100, display: '100% Occupancy rate' }])
    assert.deepEqual(chart.axis.map(tick => tick.label), ['0.0%', '25%', '50%', '75%', '100.0%'])
    assert.deepEqual(rows(occupancy), [['Cabin', '27.8%', '5 nights']])
    assert.equal(occupancy.list?.kind, 'rows')
    assert.deepEqual([occupancy.list.heading, occupancy.list.change_label, occupancy.list.rate_label, occupancy.list.rows[0]!.change], ['Home', 'Change', 'Rate', '+27.8 points'])
    assert.match(occupancy.list.rows[0]!.image_url!, /-photo-0\.jpg$/)
    assert.deepEqual(metrics(await read('rates/length-of-stay')), { average_nights: '2.5 nights', longest: '3 nights' })
    assert.deepEqual(metrics(await read('rates/nightly-rate')), { nightly_rate: '$120.00', income: '$600.00' })
    assert.equal(occupancy.series.empty, undefined)
    const quiet = async (page: string) => (await readInsightsPage(db as never, reader, page, { start_date: addLocalDays(today, 30), end_date: addLocalDays(today, 32) }, env)).series
    const unbooked = await quiet('rates/occupancy-rate')
    assert.equal(unbooked.empty, 'Occupancy rate for this period will show here once a night is booked.')
    assert.deepEqual(unbooked.charts.occupancy!.axis.map(tick => tick.label), ['0.0%', '25%', '50%', '75%', '100.0%'])
    assert.equal((await quiet('rates/length-of-stay')).empty, 'Length of stay for this period will show here once a booking is made.')
    const sources = await read('conversion/sources')
    assert.equal(sources.series.empty, 'Sources for this period will show here once someone visits your website.')
    // Sources are where website visitors came from: neither booking was made on a recorded visit, and the host's is not a source.
    assert.deepEqual([rows(sources), metrics(sources)], [[], { visits: '0', website_bookings: '0', search_bookings: '0' }])
    assert.deepEqual(sources.series.charts.visits?.points.map(point => point.value), Array(20).fill(0))
    assert.deepEqual(sources.series.charts.visits?.previous_points?.map(point => point.value), Array(20).fill(0))
    assert.equal(sources.series.charts.visits?.change_sentence, undefined)
    // A month is drawn by the week, cut to its own days: the weeks hold the same nights as the headline number.
    const month = await readInsightsPage(db as never, reader, 'rates/occupancy-rate', { start_date: addLocalDays(today, -10), end_date: addLocalDays(today, 19) }, env)
    assert.equal(month.series.dates[0]!.date, addLocalDays(today, -10))
    assert.deepEqual(month.series.dates.slice(1).map(({ date }) => new Date(`${date}T00:00:00Z`).getUTCDay()), Array(month.series.dates.length - 1).fill(1))
    assert.equal(metrics(month).nights_booked, '5 nights')
    assert.equal(month.series.charts.nights_booked!.points.reduce((sum, point) => sum + point.value!, 0), 5)
    assert.equal(month.series.charts.nights_booked!.previous_points!.length, month.series.dates.length)
    assert.equal((await read('conversion/returning')).title, 'Returning guests')
    // A home's site lists a phone but has no consultation button or order link: only calls are counted beside its bookings,
    // and a booking with no recorded visit is not counted as the website's.
    assert.deepEqual(metrics(await read('conversion/booking-conversion')), { conversion: '—', views: '0', bookings: '0', clicked_to_call: '0' })
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, timezone, status) VALUES ('loc-peer', 'org-stays', 'peer', 'Other location', '${TZ}', 'active')`).run()
    const sibling = await createProduct(db, { env, organizationId: 'org-stays', actor: { actorId: 'stays-owner' }, product: {
      kind: 'stay', name: 'Other home', stay: { location_id: 'loc-peer', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'm-stays-owner' },
    } })
    await setStayUnit(db, env, access, sibling.id, home.id)
    assert.deepEqual(metrics(await read('rates/occupancy-rate')), { occupancy: '27.8%', nights_booked: '5 nights', nights_blocked: '2 nights', nights_unbooked: '13 nights' })
    assert.deepEqual(metrics(await readInsightsPage(db as never, reader, 'rates/occupancy-rate', { start_date: today, end_date: addLocalDays(today, 19), product_id: JSON.stringify([sibling.id]) }, env)), { occupancy: '27.8%', nights_booked: '5 nights', nights_blocked: '2 nights', nights_unbooked: '13 nights' })
    for (const location_id of ['loc-stays', 'loc-peer']) assert.deepEqual(metrics(await readInsightsPage(db as never, reader, 'rates/occupancy-rate', { start_date: today, end_date: addLocalDays(today, 19), location_id }, env)), { occupancy: '27.8%', nights_booked: '5 nights', nights_blocked: '2 nights', nights_unbooked: '13 nights' })
    await createStay(db, env, access, { product_id: sibling.id, overbooking: true, idempotency_key: 'unit-overlap', check_in_date: addLocalDays(today, 5), check_out_date: addLocalDays(today, 8), adults: 1, guest_name: 'Other guest', total_minor: 30000 })
    assert.deepEqual(metrics(await read('rates/occupancy-rate')), { occupancy: '27.8%', nights_booked: '5 nights', nights_blocked: '2 nights', nights_unbooked: '13 nights' })
    await setStayUnit(db, env, access, home.id, null)
    assert.deepEqual(metrics(await read('rates/occupancy-rate')), { occupancy: '21.1%', nights_booked: '8 nights', nights_blocked: '2 nights', nights_unbooked: '30 nights' })
    // A home in no unit counts every closed night as blocked, whatever closed it: an imported reservation-busy night too.
    await db.prepare("INSERT INTO product_nights (organization_id, product_id, date, closed, closed_for_reservation, source, updated_at, updated_by) VALUES ('org-stays', ?, ?, 1, 1, 'import', ?, 'stays-owner')")
      .bind(sibling.id, addLocalDays(today, 18), new Date().toISOString()).run()
    assert.deepEqual(metrics(await read('rates/occupancy-rate')), { occupancy: '21.6%', nights_booked: '8 nights', nights_blocked: '3 nights', nights_unbooked: '29 nights' })
    // An amount on the overview is short: a two-night stay sold for $1,300.00 last week.
    await createStay(db, env, access, { product_id: home.id, idempotency_key: 'last-week', check_in_date: addLocalDays(today, -7), check_out_date: addLocalDays(today, -5),
      adults: 2, guest_name: 'Cy', guest_email: 'cy@stays.example', total_minor: 130000 })
    const sold = await insightsOverview(db, reader, '30', true)
    assert.deepEqual([...sold.summary, ...sold.sections[1]!.metrics].filter(metric => metric.page === 'rates/nightly-rate').map(metric => [metric.key, metric.display]), [['income', '$1,300'], ['nightly_rate', '$650']])
    // The headline numbers of a business that books homes and experiences leave neither out, and each names its kind.
    const tour = await createProduct(db, { env, organizationId: 'org-stays', actor: { actorId: 'stays-owner' }, product: { kind: 'experience', name: 'Bay tour' } })
    await db.prepare("INSERT INTO product_booking_configs (product_id, organization_id, unit, duration_minutes, default_capacity, scheduling_mode, created_by, updated_by) VALUES (?, 'org-stays', 'slot', 60, 4, 'business', 'stays-owner', 'stays-owner')").bind(tour.id).run()
    assert.deepEqual((await insightsOverview(db, reader, '30', true)).summary.map(metric => [metric.page, metric.key, metric.label]), [
      ['rates/occupancy-rate', 'nights_booked', 'Nights booked'], ['rates/bookings', 'confirmed', 'Experience bookings'],
      ['rates/nightly-rate', 'income', 'Stay booking value'], ['rates/average-value', 'income', 'Experience booking income']])
  } finally { await runtime.dispose() }
})

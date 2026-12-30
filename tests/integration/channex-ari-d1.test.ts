import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import { Miniflare } from 'miniflare'
import { recordChannelWebhook } from '../../server/integrations/channex/channel-observations.ts'
import { ChannexConnection } from '../../server/integrations/channex/channel-connection.ts'
import { bindDatabaseEvents } from '../../server/db/index.ts'
import { setProductBookingConfig } from '../../server/utils/availability.ts'
import { updateLocation } from '../../server/utils/location-management.ts'
import { createProduct, deleteProduct, getProduct, updateProduct } from '../../server/utils/product-management.ts'
import { localDateAt, localDateTimeToInstant } from '../../utils/timezone.ts'
import { readPublicStayHome, createStayRequest, stayCheckoutPolicy, prepareStayHomeCores, prepareStayCalendar, moveStay, pushNights, stayMoveOptionsQuery, publicStayCalendarRead, readStayCalendar, setStayUnit, applyChannelBooking, getStay, cancelStay, createStay, deliverPendingChannelNights, quoteStay, readHomeCalendar, readStayHome, releaseStayNights, setStayNights, setStayNightsAtHomes, updateStay, updateStayHome, verifyStayCalendarsOccupancy, type StayAccess } from '../../server/domain/stays.ts'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import { handleProductsTools } from '../../server/utils/mcp-tools/products.ts'
import type { McpOrganizationContext } from '../../server/utils/mcp-auth.ts'
import { resolveOrganizationMembership, withViewer, membershipByIdQuery } from '../../server/utils/member-access.ts'
import { captureEvents } from './support/events.ts'
import { applySchema } from './support/schema.ts'

// A connected home's night changes reach Channex: closed nights, prices and
// stay rules as restrictions, booked nights as availability, each
// night carrying only what differs from what Channex last confirmed, and
// contiguous nights with the same change as one date range. What Channex took
// is recorded on each night; a partial rejection reads needs_review with the
// reason. A call Channex never confirmed (a 429, a 5xx, an unreadable answer)
// leaves its nights pending with Channex's answer, and the deadline sends
// them. Past nights are not sent.

const ORG = 'org'
const OWNER = 'owner-user'
const TZ = 'America/Denver'
const AIRBNB_AVAILABILITY = { booking_lead_time: 24, max_days_notice: 90, allow_rtb_beyond_max_days_notice: false, default_max_nights: 700, allow_rtb_above_max_nights: false, turnover_days: 1, day_of_week_check_in: [true, true, true, true, true, false, false], day_of_week_check_out: [false, true, true, true, true, true, true] }
const channexEnv = { CHANNEX_BASE_URL: 'https://channex.test/api/v1', CHANNEX_API_KEY: 'k', BETTER_AUTH_SECRET: 'stay-billing-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_no_provider_requests' }
const manager: StayAccess = { organizationId: ORG, actorId: OWNER, manage: true }

// The whole file runs at one instant, mid-day in the homes' timezone, so the nights seeded, the nights in
// reach and the next night's roll are the same calendar for the fixture and the code under test.
const NOW = Date.parse('2026-12-10T19:00:00.000Z')
mock.timers.enable({ apis: ['Date'], now: NOW })

/** When a home's calendar next gains a night: the daily wake's deadline once nothing waits on Channex. */
function nextRoll(zone = TZ): number {
  const tomorrow = new Date(Date.parse(`${localDateAt(new Date(), zone)}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  return localDateTimeToInstant(tomorrow, '00:00', zone, 'compatible').getTime()
}

const sentToChannex = async (db: { prepare: (query: string) => { bind: (...values: unknown[]) => { first: () => Promise<Record<string, unknown> | null> } } }, productId: string, date: string) =>
  JSON.parse(String((await db.prepare("SELECT sent_json FROM channel_night_pushes WHERE product_id = ? AND provider = 'channex' AND date = ?").bind(productId, date).first())!.sent_json)) as Record<string, unknown>

function day(offset: number): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  return new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)
}

type Value = Record<string, unknown> & { date_from: string; date_to: string }

/** Each night a call's date ranges cover, with the values sent for it. */
function byNight(values: readonly Value[]): Map<string, Record<string, unknown>> {
  const nights = new Map<string, Record<string, unknown>>()
  for (const { date_from: from, date_to: to, property_id: _property, rate_plan_id: _rate, room_type_id: _room, days, ...change } of values) {
    for (let date = from; date <= to; date = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
      const weekday = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' }).format(new Date(date)).slice(0, 2).toLowerCase()
      if (Array.isArray(days) && !days.includes(weekday)) continue
      nights.set(date, { ...nights.get(date), ...change })
    }
  }
  return nights
}

class FakeChannex {
  writes: Array<{ method: string; path: string }> = []
  airbnbUnavailable = new Set<string>()
  airbnbCalendar = new Map<string, { daily_price?: number; min_nights?: number; max_nights?: number; availability_type?: string; availability_sub_type?: string }>()
  calendarReads: string[] = []
  calendarFailure = false
  sent: Array<{ path: string; values: Value[] }> = []
  inventory = new Map<string, Record<string, unknown>>()
  deferInventory = false
  pendingInventory: Array<() => void> = []
  minimums = new Map(['1', '2', '3'].map(id => [`listing-${id}`, 2]))
  channelSettings: Record<string, unknown> = { min_stay_type: 'Arrival', token_invalid: false }
  missingMapping: string | null = null
  channelActive = true
  ratePlanReads: string[] = []
  properties = new Map(['1', '2', '3'].map(id => [`prop-${id}`, { settings: { min_stay_type: 'arrival' } }]))
  ratePlans = new Map<string, Record<string, unknown>>(['1', '2', '3'].map(id => [`rate-${id}`, { min_stay_arrival: 2, options: [{ occupancy: 4, is_primary: true, rate: id === '1' ? '150.00' : id === '2' ? '0.00' : '90.00' }] }]))
  ratePlanAnswer?: (method: 'GET' | 'PUT') => Response | undefined
  answer: Partial<Record<'/restrictions' | '/availability', () => Response>> = {}
  /** Runs while a call is in flight, before Channex answers it. */
  during?: () => Promise<unknown>

  /** Booking settings Channex sends to the mapped Airbnb listing. */
  settings: Array<{ path: string; body: unknown }> = []
  /** Each Airbnb listing's pricing and availability settings, as Channex holds them, and every write to them. */
  listingSettings = new Map<string, Record<string, unknown>>()
  listingWrites: Array<{ path: string; body: Record<string, unknown> }> = []
  /** The listings whose whole calendar Channex was asked to send to Airbnb. */
  /** The listings Airbnb reports as unlisted. */
  unlisted = new Set<string>()
  settingsAnswer?: () => Response
  bookingCategory = 'everyone'

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const path = url.pathname.replace('/api/v1', '') as '/restrictions' | '/availability'
    if (init.method && init.method !== 'GET') this.writes.push({ method: init.method, path })
    if ((init.method ?? 'GET') === 'GET' && String(path) === '/channels/chan-1/action/get_listing_calendar') {
      this.calendarReads.push(url.searchParams.get('listing_id')!)
      if (this.calendarFailure) return Response.json({ errors: { detail: 'Calendar unavailable' } }, { status: 502 })
      const from = url.searchParams.get('date_from')!
      return Response.json({ data: { calendar: { listing_id: url.searchParams.get('listing_id'), start_date: from, end_date: url.searchParams.get('date_to'), days: Array.from({ length: 500 }, (_, offset) => {
        const date = new Date(Date.parse(`${from}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10)
        return { date, availability: this.airbnbUnavailable.has(date) ? 'unavailable' : 'available', daily_price: 150, min_nights: 2, max_nights: 700, closed_to_arrival: false, closed_to_departure: false, ...this.airbnbCalendar.get(date) }
      }) } } })
    }
    if ((init.method ?? 'GET') === 'GET' && ['/channels', '/channels/chan-1'].includes(path)) {
      const channel = { id: 'chan-1', type: 'channel', attributes: { channel: 'AirBNB', is_active: this.channelActive,
        properties: ['prop-1', 'prop-2', 'prop-3'], settings: this.channelSettings,
        rate_plans: ['1', '2', '3'].filter(listing => listing !== this.missingMapping).map(listing => ({ id: `map-${listing}`, rate_plan_id: `rate-${listing}`, settings: { listing_id: `listing-${listing}` } })) } }
      return Response.json(path === '/channels' as string ? { data: [channel], meta: { total: 1 } } : { data: channel })
    }
    if ((init.method ?? 'GET') === 'GET' && /^\/properties\/prop-\d$/.test(path)) {
      const id = path.split('/').at(-1)!
      return Response.json({ data: { id, type: 'property', attributes: this.properties.get(id) } })
    }
    if (/^\/rate_plans\/rate-\d$/.test(path)) {
      const id = path.split('/').at(-1)!
      const plan = this.ratePlans.get(id)!
      const response = this.ratePlanAnswer?.(init.method === 'PUT' ? 'PUT' : 'GET')
      if (response) return response
      if (init.method === 'PUT') {
        Object.assign(plan, (JSON.parse(init.body as string) as { rate_plan: { min_stay_arrival: number } }).rate_plan)
      } else this.ratePlanReads.push(id)
      return Response.json({ data: { id, type: 'rate_plan', attributes: plan } })
    }
    // Airbnb's own instant-booking setting, guest controls and guest expectations, which every booking-settings update restates.
    if ((init.method ?? 'GET') === 'GET' && (path as string) === '/channels/chan-1/action/listing_details') {
      return Response.json({ data: { listing: { id: url.searchParams.get('listing_id'), has_availability: !this.unlisted.has(url.searchParams.get('listing_id')!), synchronization_category: 'sync_all', images: null, rooms: [], descriptions: null, pricing_settings: { default_daily_price: 150, listing_currency: 'USD', standard_fees: [], weekly_price_factor: 0, monthly_price_factor: 0 }, availability_rules: { ...AIRBNB_AVAILABILITY, default_min_nights: this.minimums.get(url.searchParams.get('listing_id')!) }, booking_settings: { instant_booking_allowed_category: this.bookingCategory, instant_book_welcome_message: null, check_in_time_start: '16', check_in_time_end: '21', check_out_time: 10, cancellation_policy_settings: { cancellation_policy_category: 'flexible', lts_cancellation_policy_id: 'CANCEL_LONG_TERM_FAIR', non_refundable_price_factor: null }, listing_expectations_for_guests: [{ type: 'requires_stairs', added_details: null }], guest_controls: { allows_children_as_host: true, allows_infants_as_host: true, allows_pets_as_host: false, allows_events_as_host: false, allows_smoking_as_host: false, children_not_allowed_details: null, pet_capacity: null } } } } })
    }
    if (init.method === 'PUT' && (path as string) === '/channels/chan-1/execute/publish') return Response.json({ data: { published: true } })
    if (init.method === 'PUT' && (path as string) === '/channels/chan-1/execute/update_booking_setting') {
      const body = JSON.parse(init.body as string)
      this.settings.push({ path, body })
      const response = this.settingsAnswer ? this.settingsAnswer() : Response.json({ data: {} })
      return response
    }
    const listingSetting = /^\/channels\/chan-1\/mappings\/map-\d\/(pricing_settings|availability_settings)$/.exec(path)
    if (listingSetting) {
      const kind = listingSetting[1]!
      const current = this.listingSettings.get(path) ?? (kind === 'pricing_settings'
        ? { currency: 'USD', default_daily_price: 150, guests_included: 1, price_per_extra_person: 0, standard_fees: [{ fee_type: 'PASS_THROUGH_CLEANING_FEE', amount: 50 }], default_pricing_rules: [{ rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 7, price_change: 10 }] }
        : { booking_lead_time: 168, max_days_notice: -1, turnover_days: 0, default_max_nights: 730, seasonal_min_nights: [] })
      if (init.method === 'PUT') {
        const body = JSON.parse(init.body as string) as Record<string, Record<string, unknown>>
        this.listingWrites.push({ path, body })
        this.listingSettings.set(path, body[kind]!)
      }
      return Response.json({ data: { id: 'settings', type: kind, attributes: this.listingSettings.get(path) ?? current } })
    }
    if ((init.method ?? 'GET') === 'GET' && (path === '/availability' || path === '/restrictions')) {
      const property = url.searchParams.get('filter[property_id]')!
      const inventoryId = property.replace('prop-', path === '/availability' ? 'room-' : 'rate-')
      return Response.json({ data: { [inventoryId]: this.inventory.get(inventoryId) ?? {} } })
    }
    assert.equal(init.method, 'POST')
    assert.ok(path === '/restrictions' || path === '/availability', `unexpected ${path}`)
    const { values } = JSON.parse(init.body as string) as { values: Value[] }
    this.sent.push({ path, values })
    await this.during?.()
    const answer = this.answer[path]
    if (answer) return answer()
    const apply = () => {
      for (const value of values) {
        const id = String(value.room_type_id ?? value.rate_plan_id)
        const inventory = this.inventory.get(id) ?? {}
        for (const [date, fields] of byNight([value])) {
          if (path === '/availability') inventory[date] = fields.availability
          else {
            const { stop_sell, ...rest } = fields
            inventory[date] = { ...inventory[date] as object, ...rest, ...(stop_sell === undefined ? {} : { stop_sell_manual: stop_sell }) }
          }
        }
        this.inventory.set(id, inventory)
      }
    }
    if (this.deferInventory) this.pendingInventory.push(apply)
    else apply()
    return Response.json({ data: [{ id: `task-${this.sent.length}`, type: 'task' }], meta: { message: 'Success', warnings: [] } })

  }

  take() {
    const sent = this.sent
    this.sent = []
    return sent
  }
}

async function boot(airbnbConnected = true) {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'channex-ari-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: `
      export class Hub {
        constructor(ctx) { this.ctx = ctx }
        async fetch(request) {
          const path = new URL(request.url).pathname
          if (path === '/wake') {
            const wake = await request.json()
            await this.ctx.storage.put(wake.kind, wake.due_at)
          }
          if (path === '/ari-deadline') return Response.json(await this.ctx.storage.get('channex_ari') ?? null)
          return new Response(null, { status: 204 })
        }
      }
      export default { fetch() { return new Response('ok') } }
    ` } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'channex-ari-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const queue = captureEvents()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), ...channexEnv, DB: db, EVENTS: queue.binding,
      NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-ari-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } as CloudflareEnv
    bindDatabaseEvents(db, env)
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Org', 'org', 'org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', '2026-10-15T00:00:00.000Z', ?)`).bind(ORG, TZ).run()
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Owner', 'o@example.test', 1, 0, 0)").bind(OWNER).run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-owner', ?, ?, 'owner', 0)").bind(ORG, OWNER).run()
    // A connected host is on a paid plan: three homes are past what Basic includes. No Stripe customer is attached, so nothing is reported.
    await db.prepare("INSERT INTO subscription (id, plan, referenceId, status, seats, periodEnd) VALUES ('sub-org', 'growth', ?, 'active', 1, ?)").bind(ORG, Math.floor(Date.now() / 1000) + 86_400).run()
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
      VALUES ('site', ?, 'site', 'Site', 'active', ?, '2026-10-15T00:00:00.000Z', '2026-10-15T00:00:00.000Z')`).bind(ORG, TZ).run()
    const home = async (name: string, price: number | null) => (await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name, ...(price === null ? {} : { variants: [{ name, prices: [{ unit_amount: price, currency: 'USD' }] }] }),
      stay: { location_id: 'site', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 2, assigned_member_id: 'm-owner' },
    } })).id
    const connected = await home('Cabin', 150_00)
    const unpriced = await home('Loft', null)
    const local = await home('Barn', 90_00)
    for (const [productId, listing, enabled] of [[connected, '1', 1], [unpriced, '2', 1], [local, '3', 0]] as const) {
      await db.prepare(`INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
        VALUES (?, ?, 'channex', ?, ?, ?, 'complete', ?)`).bind(ORG, productId, `prop-${listing}`, `room-${listing}`, `rate-${listing}`, enabled).run()
      await db.prepare(`INSERT INTO product_airbnb_listings (organization_id, product_id, listing_id, channel_id, import_stage, enabled)
        VALUES (?, ?, ?, 'chan-1', 'complete', ?)`).bind(ORG, productId, `listing-${listing}`, enabled).run()
      // A home that syncs had its calendar ahead sent when it was imported: every night within reach has its
      // delivery row. What Channex confirmed for each is left empty, so the scenarios send each night whole.
      if (enabled) await db.prepare(`INSERT INTO channel_night_pushes (organization_id, product_id, provider, date, state)
        SELECT ?, ?, 'channex', value, 'pushed' FROM json_each(?)`).bind(ORG, productId, JSON.stringify(Array.from({ length: 501 }, (_, offset) => day(offset)))).run()
    }
    if (airbnbConnected) await db.prepare("INSERT INTO channex_connections (id,organization_id,status,channel_id,connected_at) VALUES ('account-1', ?, 'connected','chan-1', ?)").bind(ORG, new Date().toISOString()).run()
    return { runtime, db, env, queue, connected, unpriced, local }
  } catch (error) {
    await runtime.dispose()
    throw error
  }
}

test('daily Channex pull imports corroborated night changes once and preserves host closures', async () => {
  const { runtime, db, env, connected, unpriced } = await boot()
  const provider = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = provider.fetch as typeof fetch
  try {
    const [changed, closed, unconfirmed, to] = [day(10), day(11), day(12), day(13)]
    const tomorrow = day(1)
    const calendar = async () => (await readHomeCalendar(db, manager, { productId: connected, from: changed, to })).nights
      .map(({ price_minor, min_stay_arrival, closed, available, channel }) => [price_minor, min_stay_arrival, closed, available, channel?.state])
    const inbound = async () => (await db.prepare(
      "SELECT kind, status FROM channel_sync_log WHERE organization_id = ? AND product_id = ? AND direction = 'inbound' ORDER BY rowid",
    ).bind(ORG, connected).all()).results
    await db.prepare("UPDATE product_airbnb_listings SET enabled = 0 WHERE organization_id = ? AND product_id = ?").bind(ORG, unpriced).run()

    // The two open nights have a confirmed prior push and no local overrides.
    const sent = { availability: 1, rate: '150.00', min_stay_arrival: 2, max_stay: 0, closed_to_arrival: false, closed_to_departure: false, stop_sell: false }
    const sentAt = new Date(NOW - 60_000).toISOString()
    await db.prepare("UPDATE channel_night_pushes SET sent_json = ?, updated_at = ? WHERE organization_id = ? AND product_id = ? AND date IN (?, ?)")
      .bind(JSON.stringify(sent), sentAt, ORG, connected, changed, unconfirmed).run()
    const { availability, stop_sell, ...restrictions } = sent
    const dates = Array.from({ length: 501 }, (_, offset) => day(offset))
    provider.inventory.set('room-1', Object.fromEntries(dates.map(date => [date, availability])))
    provider.inventory.set('rate-1', Object.fromEntries(dates.map(date => [
      date, { ...restrictions, max_stay: [changed, closed, unconfirmed].includes(date) ? 0 : 700, stop_sell_manual: stop_sell },
    ])))
    await setStayNights(db, env, manager, { product_id: connected, from: closed, to: unconfirmed, closed: true })
    provider.take()
    for (const date of [changed, closed, unconfirmed]) provider.airbnbCalendar.set(date, { max_nights: 0 })
    provider.airbnbUnavailable.add(closed)
    provider.airbnbCalendar.set(closed, { max_nights: 0, availability_type: 'busy', availability_sub_type: 'host_busy' })
    const before = [[150_00, 2, false, true, 'pushed'], [150_00, 2, true, false, 'pushed'], [150_00, 2, false, true, 'pushed']]
    assert.deepEqual(await calendar(), before)

    await deliverPendingChannelNights({ ...env, CHANNEX_RECONCILE_ORGANIZATION_ID: 'another-org' }, ORG, Date.now())
    assert.deepEqual(provider.calendarReads, [])
    assert.deepEqual(await inbound(), [])

    const optedIn = { ...env, CHANNEX_RECONCILE_ORGANIZATION_ID: ORG }
    await deliverPendingChannelNights(optedIn, ORG, Date.now())
    assert.deepEqual(provider.calendarReads, ['listing-1'])
    assert.deepEqual(await inbound(), [{ kind: 'restrictions', status: 'applied' }])
    assert.deepEqual(await calendar(), before)

    provider.airbnbUnavailable.delete(closed)
    provider.airbnbCalendar.set(closed, { max_nights: 0 })
    provider.airbnbUnavailable.add(changed)
    provider.airbnbCalendar.set(changed, { daily_price: 187.5, min_nights: 4, max_nights: 0, availability_type: 'busy', availability_sub_type: 'host_busy' })
    provider.airbnbCalendar.set(unconfirmed, { daily_price: 210, min_nights: 5, max_nights: 0 })
    const providerRates = provider.inventory.get('rate-1')!
    providerRates[changed] = { ...restrictions, rate: '187.50', min_stay_arrival: 4, stop_sell_manual: true }
    providerRates[closed] = { ...restrictions, stop_sell_manual: false }

    mock.timers.setTime(localDateTimeToInstant(tomorrow, '02:29', TZ, 'compatible').getTime())
    await deliverPendingChannelNights(optedIn, ORG, Date.now())
    assert.deepEqual(provider.calendarReads, ['listing-1'])
    assert.deepEqual(await calendar(), before)

    mock.timers.setTime(localDateTimeToInstant(tomorrow, '02:30', TZ, 'compatible').getTime())
    await deliverPendingChannelNights(optedIn, ORG, Date.now())
    const after = [[187_50, 4, true, false, 'pushed'], before[1], before[2]]
    assert.deepEqual(await calendar(), after)
    assert.deepEqual(provider.calendarReads, ['listing-1', 'listing-1'])
    assert.deepEqual(provider.take(), [])

    const confirmed = await db.prepare("SELECT sent_json FROM channel_night_pushes WHERE organization_id = ? AND product_id = ? AND date = ?")
      .bind(ORG, connected, changed).first<{ sent_json: string }>()
    assert.ok(confirmed)
    assert.deepEqual(JSON.parse(confirmed.sent_json), { ...sent, rate: '187.50', min_stay_arrival: 4, stop_sell: true })

    const applied = await inbound()
    await deliverPendingChannelNights(optedIn, ORG, Date.now())
    assert.deepEqual(await inbound(), applied)
    assert.deepEqual(await calendar(), after)
    assert.deepEqual(provider.calendarReads, ['listing-1', 'listing-1'])
    assert.deepEqual(provider.take(), [])
  } finally {
    mock.timers.setTime(NOW)
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('explicit reopening repairs a remote stop-sell and later nights wait for rollover', async () => {
  const { runtime, db, env, connected } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const open = { product_id: connected, from: day(2), to: day(3), closed: false }
    await setStayNights(db, env, manager, open)
    channex.take()
    const remote = channex.inventory.get('rate-1')![day(2)] as { stop_sell_manual: boolean }
    remote.stop_sell_manual = true
    await setStayNights(db, env, manager, open)
    assert.deepEqual(channex.take(), [{ path: '/restrictions', values: [
      { property_id: 'prop-1', rate_plan_id: 'rate-1', date_from: day(2), date_to: day(2), stop_sell: false },
    ] }])
    assert.equal((channex.inventory.get('rate-1')![day(2)] as { stop_sell_manual: boolean }).stop_sell_manual, false)

    const future = { product_id: connected, from: day(501), to: day(503), closed: true }
    await setStayNights(db, env, manager, future)
    const calendar = await readHomeCalendar(db, manager, { productId: connected, from: future.from, to: future.to })
    assert.deepEqual(calendar.nights.map(n => [n.closed, n.channel]), [[true, null], [true, null]])
    assert.deepEqual(channex.take(), [])
    mock.timers.setTime(localDateTimeToInstant(day(2), '03:00', TZ, 'compatible').getTime())
    await deliverPendingChannelNights(env, ORG, Date.now())
    const inventory = channex.inventory.get('rate-1')!
    assert.equal((inventory[future.from] as { stop_sell_manual: boolean }).stop_sell_manual, true)
    assert.equal(inventory[day(500)], undefined)
  } finally {
    mock.timers.setTime(NOW)
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('night changes on a connected home reach Channex, and what it took is on each night', async () => {
  const { runtime, db, env, queue, connected, unpriced, local } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const states = async (productId: string, from: string, to: string) => (await readHomeCalendar(db, manager, { productId, from, to })).nights.map(night => night.channel)
    const log = async () => (await db.prepare("SELECT kind, external_id, status, detail, task_id FROM channel_sync_log WHERE direction = 'outbound' ORDER BY created_at, rowid").all()).results
    const deliver = () => deliverPendingChannelNights(env, ORG, Date.now())
    const retryAtDeadline = async () => {
      const due = await deliver()
      assert(due !== null && due > Date.now())
      assert.deepEqual(channex.take(), [], 'an early wake respects the provider retry deadline')
      mock.timers.setTime(due)
      try {
        assert.equal(await deliver(), nextRoll())
      } finally {
        mock.timers.setTime(NOW)
      }
      // The following scenarios start in a separate provider rate window.
      await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE direction = 'outbound'").run()
    }

    // Yesterday through two days ahead: closed and priced; yesterday is not sent. A closed
    // night is stop sell on the rate plan with the unit still in inventory.
    const closed = await setStayNights(db, env, manager, { product_id: connected, from: day(-1), to: day(3), closed: true, price_minor: 175_50, min_stay_arrival: 3 })
    assert.deepEqual(closed.channel_push, { state: 'pushed', detail: null })
    const restriction = { property_id: 'prop-1', rate_plan_id: 'rate-1', rate: '175.50', min_stay_arrival: 3, max_stay: 0, closed_to_arrival: false, closed_to_departure: false, stop_sell: true }
    assert.deepEqual(channex.take(), [
      { path: '/restrictions', values: [{ ...restriction, date_from: day(0), date_to: day(2) }] },
      { path: '/availability', values: [{ property_id: 'prop-1', room_type_id: 'room-1', date_from: day(0), date_to: day(2), availability: 1 }] },
    ])
    assert.deepEqual(await states(connected, day(-1), day(3)), [null, ...Array(3).fill({ state: 'pushed', detail: null })])
    // Each call keeps the task Channex created for it, which Channex's certification asks for.
    assert.deepEqual((await log()).map(row => [(row as { status: string }).status, (row as { task_id: string | null }).task_id]), [['pushed', 'task-1'], ['pushed', 'task-2']])
    // Opening a night Channex has is one restrictions update, stop sell alone; closing it again the same.
    await setStayNights(db, env, manager, { product_id: connected, from: day(1), to: day(2), closed: false })
    assert.deepEqual(channex.take(), [{ path: '/restrictions', values: [{ property_id: 'prop-1', rate_plan_id: 'rate-1', date_from: day(1), date_to: day(1), stop_sell: false }] }])
    await setStayNights(db, env, manager, { product_id: connected, from: day(1), to: day(2), closed: true })
    assert.deepEqual(channex.take(), [{ path: '/restrictions', values: [{ property_id: 'prop-1', rate_plan_id: 'rate-1', date_from: day(1), date_to: day(1), stop_sell: true }] }])
    // Changing the arrival minimum sends only Airbnb's arrival rule.
    await setStayNights(db, env, manager, { product_id: connected, from: day(2), to: day(3), min_stay_arrival: 4 })
    assert.deepEqual(channex.take(), [{ path: '/restrictions', values: [{ property_id: 'prop-1', rate_plan_id: 'rate-1', date_from: day(2), date_to: day(2), min_stay_arrival: 4 }] }])
    // A minute has passed since those calls, as far as Channex's limit is concerned.
    await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE direction = 'outbound'").run()

    // A host stay holds its nights; cancelling it releases them. The home's own minimum applies where no night sets one.
    const stay = await createStay(db, env, manager, { product_id: connected, idempotency_key: 'k1', check_in_date: day(10), check_out_date: day(12), adults: 2, guest_name: 'Ana', guest_email: 'ana@example.test', total_minor: 300_00 })
    assert.deepEqual(channex.take(), [])
    await queue.runNext(env, 'stay.changed')
    assert.deepEqual(await states(connected, day(10), day(12)), Array(2).fill({ state: 'pushed', detail: null }))
    // A booked night is unavailable, not stop-sold: stop sell is the host closing a night.
    const held = channex.take()
    assert.deepEqual(held[0]!.values.map(value => [value.date_from, value.date_to, value.rate, value.min_stay_arrival, value.stop_sell]), [[day(10), day(11), '150.00', 2, false]])
    assert.deepEqual(held[1]!.values, [{ property_id: 'prop-1', room_type_id: 'room-1', date_from: day(10), date_to: day(11), availability: 0 }])
    const cancelled = await cancelStay(db, env, manager, stay.id, { version: stay.version })
    assert.equal(cancelled.status, 'cancelled')
    assert.deepEqual(channex.take(), [])
    await queue.runNext(env, 'stay.changed')
    // Only what changed goes: releasing a booking changes availability alone, in one call.
    assert.deepEqual(channex.take(), [
      { path: '/availability', values: [{ property_id: 'prop-1', room_type_id: 'room-1', date_from: day(10), date_to: day(11), availability: 1 }] },
    ])
    const cancelledRow = await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(stay.id).first()
    const cancellationEvents = await db.prepare("SELECT * FROM activity_entries WHERE organization_id = ? AND event_name = 'stay.cancelled' AND json_extract(payload_json, '$.entityId') = ? ORDER BY id").bind(ORG, stay.id).all()
    assert.equal(cancellationEvents.results.length, 1)
    const cancellationNights = await db.prepare('SELECT * FROM stay_nights WHERE organization_id = ? AND product_id = ? AND date >= ? AND date < ? ORDER BY date').bind(ORG, connected, day(10), day(12)).all()
    const cancellationLog = await log()
    await assert.rejects(cancelStay(db, env, manager, stay.id, { version: stay.version }), (error: { status?: number; data?: Record<string, unknown> }) => {
      assert.equal(error.status, 409)
      assert.partialDeepStrictEqual(error.data, { code: 'STAY_VERSION_CONFLICT', field: 'version' })
      return true
    })
    assert.deepEqual(channex.take(), [])
    assert.deepEqual(await log(), cancellationLog)
    assert.deepEqual(await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(stay.id).first(), cancelledRow)
    assert.deepEqual((await db.prepare('SELECT * FROM stay_nights WHERE organization_id = ? AND product_id = ? AND date >= ? AND date < ? ORDER BY date').bind(ORG, connected, day(10), day(12)).all()).results, cancellationNights.results)
    // A replay repairs completion; Channex already confirmed these nights, so nothing is sent again.
    const replayedCancellation = await cancelStay(db, env, manager, stay.id, { version: cancelled.version })
    assert.equal(replayedCancellation.version, cancelled.version)
    await queue.drain(env, 'stay.changed')
    assert.deepEqual(channex.take(), [])
    assert.deepEqual(await db.prepare('SELECT * FROM bookings WHERE id = ?').bind(stay.id).first(), cancelledRow)
    assert.deepEqual((await db.prepare("SELECT * FROM activity_entries WHERE organization_id = ? AND event_name = 'stay.cancelled' AND json_extract(payload_json, '$.entityId') = ? ORDER BY id").bind(ORG, stay.id).all()).results, cancellationEvents.results)
    assert.deepEqual((await readHomeCalendar(db, manager, { productId: connected, from: day(10), to: day(12) })).nights.map(night => [night.date, night.booking_id, night.available, night.channel]),
      [10, 11].map(offset => [day(offset), null, true, { state: 'pushed', detail: null }]))

    // Both edits stay saved when Channex partially rejects one home's update.
    const warnings = [{ property_id: 'prop-1', rate_plan_id: 'rate-1', date_from: day(20), date_to: day(20), rate: '0.01', warning: { rate: ['must be greater than 0'] } }]
    channex.answer['/restrictions'] = () => new Response(JSON.stringify({ data: [], meta: { message: 'Success', warnings } }), { status: 200 })
    let rejected: Record<string, unknown> | undefined
    const window = { from: day(20), to: day(21) }
    await assert.rejects(setStayNightsAtHomes(db, env, manager, [connected, local].map(product_id => ({ product_id, ...window, price_minor: 1 }))),
      (error: { status?: number; message?: string; data?: Record<string, unknown> }) => {
        assert.equal(error.status, 503)
        assert.partialDeepStrictEqual(error.data, { code: 'CHANNEL_PUSH_FAILED', field: 'channel_push', committed: true, product_id: connected, channel_push: { state: 'needs_review' } })
        assert.deepEqual(error.data?.ranges, [window])
        assert.match(error.message!, /rejected part of the restrictions update/)
        assert.match(String(error.data?.reason), /must be greater than 0/)
        rejected = error.data
        return true
      })
    const rejectedCalendar = await readHomeCalendar(db, manager, { productId: connected, ...window })
    assert.deepEqual(rejectedCalendar.nights.map(night => [night.date, night.price_minor, night.closed]), [[day(20), 1, false]])
    assert.deepEqual(channex.take().map(request => request.path), ['/restrictions', '/availability'])
    assert.deepEqual(rejectedCalendar.nights.map(night => night.channel), [rejected!.channel_push])
    const localCalendar = await readHomeCalendar(db, manager, { productId: local, ...window })
    assert.deepEqual(localCalendar.nights.map(night => [night.date, night.price_minor, night.channel]), [[day(20), 1, null]])

    // A write Channex never confirmed stays pending with Channex's answer; the
    // deadline sends only the part Channex has not confirmed.
    channex.answer['/restrictions'] = undefined
    channex.answer['/availability'] = () => new Response('upstream', { status: 503 })
    const unconfirmed = await setStayNights(db, env, manager, { product_id: connected, from: day(30), to: day(31), closed: true })
    assert.equal(unconfirmed.channel_push?.state, 'pending')
    assert.match(String(unconfirmed.channel_push?.detail), /^Channex did not confirm the availability update for .*: Channex/)
    assert.deepEqual(channex.take().map(request => request.path), ['/restrictions', '/availability'])
    assert.deepEqual((await states(connected, day(30), day(31)))[0], unconfirmed.channel_push)
    // A rejection that created no task, and a call Channex never confirmed, keep none.
    assert.deepEqual((await log()).slice(-4).map(row => [(row as { kind: string }).kind, (row as { status: string }).status, (row as { task_id: string | null }).task_id !== null]),
      [['restrictions', 'needs_review', false], ['availability', 'pushed', true], ['restrictions', 'pushed', true], ['availability', 'failed', false]])
    channex.answer['/availability'] = undefined
    await retryAtDeadline()
    assert.deepEqual(channex.take(), [{ path: '/availability', values: [{ property_id: 'prop-1', room_type_id: 'room-1', date_from: day(30), date_to: day(30), availability: 1 }] }])
    assert.deepEqual((await states(connected, day(30), day(31)))[0], { state: 'pushed', detail: null })

    // A broken provider body is unconfirmed too: Channex may have applied the
    // POST before its body failed, so it is sent again rather than assumed.
    const interruptedReason = 'The Channex response body was interrupted.'
    channex.answer['/restrictions'] = () => new Response(new ReadableStream({
      start(controller) { controller.error(new Error(interruptedReason)) },
    }), { status: 200 })
    const interrupted = await setStayNights(db, env, manager, { product_id: connected, from: day(35), to: day(36), closed: true })
    assert.equal(interrupted.channel_push?.state, 'pending')
    assert.match(String(interrupted.channel_push?.detail), new RegExp(`^Channex did not confirm the restrictions update for .*${day(35)}: Channex could not be reached for POST /restrictions: ${interruptedReason}`))
    assert.deepEqual(interrupted.nights.map(night => [night.date, night.closed, night.available]), [[day(35), true, false]])
    assert.deepEqual(channex.take().map(request => request.path), ['/restrictions', '/availability'])
    // Editing the price of an already pending night retains the delivery and sends the latest price.
    channex.answer['/restrictions'] = undefined
    const revised = await setStayNightsAtHomes(db, env, manager, [{ product_id: connected, from: day(35), to: day(36), price_minor: 187_00 }])
    assert.equal(revised[0]!.channel_push?.state, 'pending')
    await retryAtDeadline()
    assert.deepEqual(channex.take().map(request => request.values.map(value => [value.date_from, value.date_to])), [[[day(35), day(35)]]])
    assert.equal((await sentToChannex(db, connected, day(35))).rate, '187.00')
    assert.deepEqual(await states(connected, day(35), day(36)), [{ state: 'pushed', detail: null }])

    // A new base price on a connected home reaches every night ahead that has no price of its own.
    // A minute has passed since the calls above, as far as Channex's limit is concerned.
    await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE direction = 'outbound'").run()
    const repriced = await updateStayHome(env, db, manager, connected, { base_price_minor: 160_00 })
    assert.deepEqual([repriced.home.base_price_minor, repriced.channel_push], [160_00, { state: 'pushed', detail: null }])
    assert.deepEqual(channex.ratePlans.get('rate-1')!.options, [{ occupancy: 4, is_primary: true, rate: '160.00' }])
    const ahead = channex.take()
    assert.deepEqual(ahead.map(request => request.path), ['/restrictions', '/availability'])
    const sentByDate = byNight(ahead[0]!.values)
    // Nights with their own price that Channex already has are not sent; a night it has
    // other values for gets only its new rate; a night it never had gets everything.
    assert.equal(sentByDate.has(day(0)), false)
    assert.deepEqual(sentByDate.get(day(10)), { rate: '160.00' })
    assert.deepEqual(sentByDate.get(day(499)), { rate: '160.00', min_stay_arrival: 2, max_stay: 0, closed_to_arrival: false, closed_to_departure: false, stop_sell: false })
    // The nights Channex never had go as one range, not one value per night.
    assert(ahead[0]!.values.some(value => value.date_from === day(36) && value.date_to === day(499)))
    const availableByDate = byNight(ahead[1]!.values)
    assert.equal(availableByDate.has(day(10)) || availableByDate.has(day(0)), false)
    assert.equal(ahead[1]!.values.at(-1)!.date_to, day(499))
    // A rename changes nothing the channel is told.
    assert.equal((await updateStayHome(env, db, manager, connected, { name: 'Cabin by the cliff' })).channel_push, null)
    assert.deepEqual(channex.take(), [])

    // A connected home with no nightly price still sends its availability and rules; the missing price needs review.
    channex.answer['/availability'] = undefined
    const noPriceOutcome = { state: 'needs_review', detail: `${day(5)} has no nightly price; Channex needs one for every night` }
    await assert.rejects(setStayNights(db, env, manager, { product_id: unpriced, from: day(5), to: day(6), closed: true }),
      (error: { status?: number; data?: Record<string, unknown> }) => {
        assert.equal(error.status, 503)
        assert.partialDeepStrictEqual(error.data, { code: 'CHANNEL_PUSH_FAILED', field: 'channel_push', committed: true, product_id: unpriced, reason: noPriceOutcome.detail, channel_push: noPriceOutcome })
        assert.deepEqual(error.data?.ranges, [{ from: day(5), to: day(6) }])
        return true
      })
    const noPrice = await readHomeCalendar(db, manager, { productId: unpriced, from: day(5), to: day(6) })
    assert.deepEqual(noPrice.nights.map(night => [night.date, night.closed, night.price_minor, night.channel]), [[day(5), true, null, noPriceOutcome]])
    assert.deepEqual(channex.take(), [
      { path: '/restrictions', values: [{ property_id: 'prop-2', rate_plan_id: 'rate-2', date_from: day(5), date_to: day(5), min_stay_arrival: 2, max_stay: 0, closed_to_arrival: false, closed_to_departure: false, stop_sell: true }] },
      { path: '/availability', values: [{ property_id: 'prop-2', room_type_id: 'room-2', date_from: day(5), date_to: day(5), availability: 1 }] },
    ])
    // A past stay can reach the queue after the home connects. It has no inventory to send.
    assert.equal(await pushNights(db, {}, manager, connected, [[day(-4), day(-2)]]), null)
    // Without the Channex configuration a connected home's upcoming nights are not changed at all.
    await assert.rejects(setStayNights(db, {}, manager, { product_id: connected, from: day(40), to: day(41), closed: true }),
      (error: { status?: number; message?: string; data?: Record<string, unknown> }) => {
        assert.equal(error.status, 503)
        assert.match(error.message!, /CHANNEX_BASE_URL and CHANNEX_API_KEY are required/)
        assert.partialDeepStrictEqual(error.data, { code: 'CHANNEL_CONFIGURATION_REQUIRED', field: 'CHANNEX_BASE_URL' })
        assert.equal(Object.hasOwn(error.data ?? {}, 'committed'), false)
        return true
      })
    assert.equal((await readHomeCalendar(db, manager, { productId: connected, from: day(40), to: day(41) })).nights[0]!.closed, false)
    // A home whose channel is disconnected sends nothing, and says it is disconnected.
    assert.deepEqual((await readStayHome(db, manager, connected)).channel, { provider: 'channex', status: 'connected' })
    const offline = await setStayNights(db, env, manager, { product_id: local, from: day(5), to: day(6), closed: true })
    assert.deepEqual((await readStayHome(db, manager, local)).channel, { provider: 'channex', status: 'disconnected' })
    assert.equal(offline.channel_push, null)
    assert.deepEqual(offline.nights.map(night => night.channel), [null])
    assert.deepEqual(channex.take(), [])

    const datePolicy = await setStayNights(db, env, manager, { product_id: connected, from: day(45), to: day(47), cancellation_policy: 'firm' })
    assert.equal(datePolicy.channel_push, null)
    assert.deepEqual(datePolicy.airbnb_unsynced.map(entry => [entry.field, entry.context.dates, entry.context.cancellation_policy]), [
      ['date_cancellation_policy', [day(45), day(46)], 'firm'],
    ])
    assert.deepEqual(channex.take(), [])
    assert.deepEqual((await readHomeCalendar(db, manager, { productId: connected, from: day(45), to: day(47) })).nights.map(night => night.cancellation_policy), ['firm', 'firm'])

    const policyDates = { product_id: connected, from: day(44), to: day(47) }
    assert.deepEqual((await readHomeCalendar(db, manager, { productId: connected, from: day(45), to: day(47) })).nights.map(night => night.source), [null, null])
    const cleared = await setStayNights(db, env, manager, { ...policyDates, cancellation_policy: null })
    assert.deepEqual(cleared.airbnb_unsynced.map(entry => entry.context.dates), [[day(45), day(46)]])
    assert.deepEqual((await setStayNights(db, env, manager, { ...policyDates, cancellation_policy: null })).airbnb_unsynced, [])
    assert.equal(await db.prepare('SELECT count(*) AS count FROM product_nights WHERE product_id = ? AND date >= ? AND date < ?').bind(connected, day(45), day(47)).first('count'), 0)
    await setStayNights(db, env, manager, { ...policyDates, from: day(45), cancellation_policy: 'moderate' })
    const reset = await setStayNights(db, env, manager, { ...policyDates, reset: true })
    assert.deepEqual(reset.airbnb_unsynced.map(entry => entry.context), [
      { listing_url: 'https://www.airbnb.com/multicalendar/listing-1', dates: [day(45), day(46)], cancellation_policy: null },
    ])
    assert.deepEqual((await setStayNights(db, env, manager, { ...policyDates, reset: true })).airbnb_unsynced, [])
    channex.take()


    // A refused event send still leaves the committed inventory in the delivery outbox.
    await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE direction = 'outbound'").run()
    const original = await createStay(db, env, manager, { product_id: connected, idempotency_key: 'edit-without-event',
      check_in_date: day(50), check_out_date: day(52), adults: 2, guest_name: 'Dana', guest_email: 'dana@example.test', total_minor: 300_00 })
    await queue.drain(env, 'stay.changed')
    channex.take()
    const after = Date.now()
    await assert.rejects(updateStay(db, { ...env, EVENTS: { async send() { throw new Error('Event send refused') } } }, manager, original.id,
      { version: original.version, check_in_date: day(53), check_out_date: day(55) }, 'en'), /Event send refused/)
    const changes = await readHomeCalendar(db, manager, { productId: connected, from: day(50), to: day(55) })
    assert.deepEqual(changes.nights.filter(night => night.channel?.state === 'pending').map(night => [night.date, night.booking_id]),
      [[day(50), null], [day(51), null], [day(53), original.id], [day(54), original.id]])
    const namespace = env.GUEST_INBOX_HUBS!
    const wake = await namespace.get(namespace.idFromName(ORG)).fetch('https://guest-inbox.internal/ari-deadline')
    assert.ok(Number(await wake.json()) >= after)
    await deliverPendingChannelNights(env, ORG, Date.now())
    const availability = channex.take().flatMap(call => call.path === '/availability' ? call.values : [])
    assert.deepEqual(availability.map(value => [value.date_from, value.date_to, value.availability]),
      [[day(50), day(51), 1], [day(53), day(54), 0]])
    // Rollover sends only missing nights, without rewriting host settings, and reads no listing status: that arrives by webhook or the host's own action.
    await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE direction = 'outbound'").run()
    channex.take()
    channex.listingWrites = []
    // Channex no longer maps the second listing; rollover still delivers the first home's new night.
    channex.missingMapping = '2'
    mock.timers.setTime(localDateTimeToInstant(day(2), '12:00', TZ, 'compatible').getTime())
    try {
      await deliver()
    } finally {
      mock.timers.setTime(NOW)
    }
    assert.deepEqual(channex.take().map(request => [request.path, request.values.filter(value => value.property_id === 'prop-1').map(value => [value.date_from, value.date_to])]).filter(([, nights]) => nights!.length),
      [['/restrictions', [[day(501), day(501)]]], ['/availability', [[day(501), day(501)]]]])
    assert.deepEqual(channex.listingWrites, [])
    // Nothing marks the unmapped home's nights for its mapping: they keep what delivery recorded (day 5 its missing price, day 501 likewise).
    // Delivery naming the missing mapping on a priced home is asserted further down.
    assert.deepEqual([(await states(unpriced, day(5), day(6)))[0], (await states(unpriced, day(501), day(502)))[0]], [
      { state: 'needs_review', detail: noPriceOutcome.detail },
      { state: 'needs_review', detail: `${day(501)} has no nightly price; Channex needs one for every night` },
    ])

    // Thursday’s nightly closure and Sunday’s standing rule both reach the same rate plan.
    const thursday = day(70)
    const sunday = day(73)
    const saturday = day(72)
    await setStayNights(db, env, manager, { product_id: connected, from: thursday, to: day(71), closed_to_arrival: true })
    assert.deepEqual(byNight(channex.take()[0]!.values).get(thursday), { closed_to_arrival: true })
    const bookingSettings = { organizationId: ORG, productId: connected, actorId: OWNER, env }
    await setProductBookingConfig(db, { ...bookingSettings, patch: { restricted_checkin_weekdays: [0, 4], restricted_checkout_weekdays: [6] } })
    const changedWeekdays = channex.take()
    assert.deepEqual(changedWeekdays.map(call => call.path), ['/restrictions'])
    const rulesByDate = byNight(changedWeekdays[0]!.values)
    assert.equal(rulesByDate.has(thursday), false, 'Channex already has Thursday closed from its nightly flag')
    assert.deepEqual(rulesByDate.get(sunday), { closed_to_arrival: true })
    assert.deepEqual(rulesByDate.get(saturday), { closed_to_departure: true })
    assert.deepEqual(rulesByDate.get(day(497)), { closed_to_arrival: true }, 'the standing rule reaches the far end of the calendar')

    assert.ok(changedWeekdays[0]!.values.some(value => Array.isArray(value.days) && value.days.includes('su') && value.closed_to_arrival === true))
    const futureSunday = day(507)
    channex.missingMapping = null
    mock.timers.setTime(localDateTimeToInstant(day(9), '12:00', TZ, 'compatible').getTime())
    try {
      await deliver()
      const rolled = byNight(channex.take().filter(call => call.path === '/restrictions').flatMap(call => call.values.filter(value => value.property_id === 'prop-1')))
      assert.equal(rolled.get(futureSunday)?.closed_to_arrival, true, 'a Sunday that entered the daily roll inherits the standing rule')
    } finally {
      mock.timers.setTime(NOW)
    }

    await setProductBookingConfig(db, { ...bookingSettings, patch: { restricted_checkin_weekdays: [], restricted_checkout_weekdays: [] } })
    const clearedWeekdays = byNight(channex.take()[0]!.values)
    assert.equal(clearedWeekdays.has(thursday), false, 'the nightly closure survives clearing its weekday')
    assert.deepEqual(clearedWeekdays.get(sunday), { closed_to_arrival: false })
    assert.deepEqual(clearedWeekdays.get(saturday), { closed_to_departure: false })

    // A successful submission at the provider's calendar edge is not proof the rate landed.
    await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE direction = 'outbound'").run()
    const edgeDate = day(493)
    channex.deferInventory = true
    const saved = await setStayNights(db, env, manager, { product_id: connected, from: edgeDate, to: day(494), price_minor: 166_00 })
    assert.equal(saved.channel_push?.state, 'pending')
    assert.equal((await sentToChannex(db, connected, edgeDate)).rate, '160.00')
    assert.equal(channex.take().length, 1)
    channex.deferInventory = false
    const retryAt = await deliver()
    assert.equal(retryAt, NOW + 60_000)
    assert.deepEqual(channex.take(), [], 'a provider that has not applied the first write is given time to finish it')
    for (const apply of channex.pendingInventory.splice(0)) apply()
    mock.timers.setTime(retryAt!)
    try {
      await deliver()
      assert.equal((await sentToChannex(db, connected, edgeDate)).rate, '166.00')
      assert.deepEqual(await states(connected, edgeDate, day(494)), [{ state: 'pushed', detail: null }])
      assert.deepEqual(channex.take(), [], 'provider read-back confirms the first write without resubmitting it')
    } finally {
      mock.timers.setTime(NOW)
    }


    // Even an early read-back can be stale: Channex may reset the new inventory day after its date changes.
    const tomorrow = day(1), newest = day(500), end = day(501)
    mock.timers.setTime(localDateTimeToInstant(tomorrow, '01:59', TZ, 'compatible').getTime())
    try {
      const change = await setStayNights(db, env, manager, { product_id: connected, from: newest, to: end, price_minor: 177_00 })
      assert.equal(change.channel_push?.state, 'pending')
      assert.equal(channex.inventory.get('rate-1')?.[newest] && (channex.inventory.get('rate-1')![newest] as { rate: string }).rate, '177.00')
      const afterRollover = localDateTimeToInstant(tomorrow, '02:02', TZ, 'compatible').getTime()
      mock.timers.setTime(localDateTimeToInstant(tomorrow, '02:01', TZ, 'compatible').getTime())
      assert.equal(await deliver(), afterRollover)
      assert.equal((await states(connected, newest, end))[0]?.state, 'pending')
      mock.timers.setTime(afterRollover)
      await deliver()
      assert.deepEqual(await states(connected, newest, end), [{ state: 'pushed', detail: null }])
      assert.equal((await sentToChannex(db, connected, newest)).rate, '177.00')
    } finally {
      mock.timers.setTime(NOW)
    }

  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('the booking status is what Channex said: its webhooks and its answer to the host listing the home', async () => {
  const { runtime, db, env, connected } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  const channelState = async () => (await readStayHome(db, manager, connected)).listing_status.channels.find(row => row.channel === 'airbnb')
  const unlisted = { channel: 'airbnb', status: 'unlisted' }
  try {
    // Nothing Channex has said yet: the dot is red, and the day's delivery reads no listing status.
    await deliverPendingChannelNights(env, ORG, Date.now())
    assert.deepEqual(await channelState(), unlisted)
    // Channex reports the channel active and mapped (activate_channel's documented payload); Airbnb has not yet said the listing takes bookings.
    const activated = { title: 'Airbnb', channel_id: 'chan-1', ota_name: 'Airbnb' }
    assert.deepEqual(await recordChannelWebhook(env, 'prop-1', activated), { status: 'recorded' })
    assert.deepEqual(await channelState(), unlisted)
    // The host lists it on Airbnb: Airbnb's answer is stored, and the dot is green on every read.
    await db.prepare("UPDATE subscription SET plan = 'business' WHERE id = 'sub-org'").run()
    assert.deepEqual(await new ChannexConnection(db, env, ORG, OWNER).publishListing('listing-1'), { listing_id: 'listing-1', listed: true })
    assert.deepEqual(await channelState(), { channel: 'airbnb', status: 'listed' })
    assert.deepEqual((await getProduct(db, ORG, connected)).stay.listing_status.channels.find(row => row.channel === 'airbnb'), await channelState())
    // A new local day changes nothing: no status depends on the time.
    mock.timers.setTime(nextRoll() + 60_000)
    assert.deepEqual(await channelState(), { channel: 'airbnb', status: 'listed' })
    // Channex deactivates the channel: the event's own channel, read again, is inactive, and the dot is red.
    channex.channelActive = false
    assert.deepEqual(await recordChannelWebhook(env, 'prop-1', { ...activated }), { status: 'recorded' })
    assert.deepEqual(await channelState(), unlisted)
    assert.equal(await db.prepare('SELECT has_availability FROM product_airbnb_listings WHERE organization_id = ? AND listing_id = ?').bind(ORG, 'listing-1').first('has_availability'), 1,
      'the listing keeps what Airbnb last said of it; the inactive channel makes the dot red')
    channex.channelActive = true
    // An event that names no channel can never succeed, so it answers 400, which Channex does not retry.
    await assert.rejects(recordChannelWebhook(env, 'prop-1', {}), (error: { statusCode?: number }) => error.statusCode === 400)
  } finally {
    mock.timers.setTime(NOW)
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('catalog and dated rules persist channel work and recover the planned minimum after a failure', async () => {
  const { runtime, db, env, queue, connected, unpriced, local } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    // An Airbnb setting the channel cannot take refuses the whole edit before anything changes.
    const beforeRefusal = await getProduct(db, ORG, connected)
    await assert.rejects(updateProduct(db, { env, organizationId: ORG, productId: connected, actor: { actorId: OWNER },
      patch: { name: 'Must remain Cabin', stay: { check_in_time: '16:30' } } }), { status: 422, data: { code: 'AIRBNB_UNSUPPORTED_VALUE', field: 'check_in_time' } })
    assert.deepEqual(await getProduct(db, ORG, connected), beforeRefusal)
    assert.deepEqual(channex.take(), [])
    assert.deepEqual(channex.settings, [])

    const before = await getProduct(db, ORG, connected)
    const variant = before.variants[0]!
    const price = variant.prices[0]!
    const patch = { variants: [{ id: variant.id, prices: [{ id: price.id, unit_amount: 170_00 }] }] }
    const unavailable = { ...env, CHANNEX_BASE_URL: undefined, CHANNEX_API_KEY: undefined }
    await assert.rejects(updateProduct(db, { env: unavailable, organizationId: ORG, productId: connected, actor: { actorId: OWNER }, patch }),
      (error: { status?: number; data?: Record<string, unknown> }) => error.status === 503 && error.data?.code === 'CHANNEL_CONFIGURATION_REQUIRED' && error.data.field === 'CHANNEX_BASE_URL' && !Object.hasOwn(error.data, 'committed'))
    assert.equal((await getProduct(db, ORG, connected)).variants[0]!.prices[0]!.unit_amount, 150_00)
    assert.deepEqual(channex.take(), [])

    // An explicit absent-price edit has no pricing SQL, but must still preflight
    // before any accompanying name or location timezone is changed.
    await assert.rejects(updateStayHome(unavailable, db, manager, unpriced, { name: 'Must remain Loft', timezone: 'UTC', base_price_minor: null }),
      (error: { status?: number; data?: Record<string, unknown> }) => error.status === 503 && error.data?.code === 'CHANNEL_CONFIGURATION_REQUIRED' && !Object.hasOwn(error.data, 'committed'))
    assert.equal((await getProduct(db, ORG, unpriced)).name, 'Loft')
    assert.equal((await readHomeCalendar(db, manager, { productId: unpriced, from: day(0), to: day(1) })).home.timezone, TZ)
    assert.deepEqual(channex.take(), [])

    const update = { env, organizationId: ORG, productId: connected, actor: { actorId: OWNER }, patch, idempotencyKey: 'catalog-price' }
    const saved = await updateProduct(db, update)
    assert.deepEqual(saved.channel_push, { state: 'pushed', detail: null })
    const published = channex.take()
    // 500 nights Channex never had, all alike: one range per call.
    assert.deepEqual(published.map(request => [request.path, request.values.length]), [['/restrictions', 1], ['/availability', 1]])
    assert.deepEqual([published[0]!.values[0]!.date_from, published[0]!.values[0]!.date_to], [day(0), day(499)])
    assert(published[0]!.values.every(value => value.rate === '170.00' && value.min_stay_arrival === 2))
    assert.equal(Object.hasOwn(await getProduct(db, ORG, connected), 'channel_push'), false, 'a completion receipt is not a stored Product field')

    // A recognized write replay repairs completion without editing the product again.
    const replay = await updateProduct(db, update)
    assert.equal(replay.updated_at, saved.updated_at)
    assert.equal(replay.variants[0]!.prices[0]!.id, price.id)
    assert.deepEqual(replay.channel_push, { state: 'pushed', detail: null })
    // Channex confirmed every night already, so the replay sends nothing.
    assert.deepEqual(channex.take(), [])

    const minimumSaved = await updateProduct(db, { env, organizationId: ORG, productId: connected, actor: { actorId: OWNER }, idempotencyKey: 'catalog-minimum', patch: {
      stay: { min_nights: 3 }, variants: [{ id: variant.id, prices: [{ id: price.id, unit_amount: 180_00 }] }],
    } })
    assert.deepEqual(minimumSaved.channel_push, { state: 'pushed', detail: null })
    const minimum = channex.take()
    assert.deepEqual(minimum.map(request => [request.path, request.values.length]), [['/restrictions', 1]])
    // A home default affects arrival only; an absent through rule stays absent.
    assert.deepEqual(minimum[0]!.values, [{ property_id: 'prop-1', rate_plan_id: 'rate-1', date_from: day(0), date_to: day(499), rate: '180.00', min_stay_arrival: 3 }])

    const calendar = await readHomeCalendar(db, manager, { productId: connected, from: day(0), to: day(1) })
    assert.deepEqual(calendar.nights[0]!.channel, { state: 'pushed', detail: null })

    // A rate-plan error before the dated send leaves the saved default queued.
    channex.ratePlanAnswer = method => method === 'PUT' ? Response.json({ errors: { detail: 'Rate plan unavailable' } }, { status: 503 }) : undefined
    await assert.rejects(updateStayHome(env, db, manager, connected, { min_nights: 21 }),
      (error: { status?: number; data?: Record<string, unknown> }) => error.status === 503 && error.data?.code === 'CHANNEL_PUSH_FAILED' && error.data.committed === true)
    assert.equal((await getProduct(db, ORG, connected)).stay!.min_nights, 21)
    assert.equal(channex.ratePlans.get('rate-1')!.min_stay_arrival, 3)
    assert.deepEqual(channex.take(), [])
    const pendingDefault = await readHomeCalendar(db, manager, { productId: connected, from: day(0), to: day(1) })
    assert.deepEqual([pendingDefault.nights[0]!.min_stay_arrival, pendingDefault.nights[0]!.channel?.state], [21, 'pending'])
    assert.match(pendingDefault.nights[0]!.channel!.detail!, /Rate plan unavailable/)
    assert((await deliverPendingChannelNights(env, ORG, Date.now()))! > Date.now(), 'a transient failure still has a recovery deadline')

    // A booking still closes its mapped room while the rate plan cannot be read.
    channex.ratePlanAnswer = method => method === 'GET' ? Response.json({ errors: { detail: 'Rate plan read unavailable' } }, { status: 503 }) : undefined
    const booked = await createStay(db, env, manager, { product_id: connected, idempotency_key: 'stay-during-rate-outage', check_in_date: day(10), check_out_date: day(12), adults: 2, guest_name: 'Ana', guest_email: 'ana@example.test', total_minor: 360_00 })
    await assert.rejects(queue.runNext(env, 'stay.changed'), /Rate plan read unavailable/)
    assert.deepEqual(channex.take(), [{ path: '/availability', values: [
      { property_id: 'prop-1', room_type_id: 'room-1', date_from: day(10), date_to: day(11), availability: 0 },
    ] }])
    const held = await readHomeCalendar(db, manager, { productId: connected, from: day(10), to: day(12) })
    assert.deepEqual(held.nights.map(night => [night.booking_id, night.available, night.channel?.state]), Array(2).fill([booked.id, false, 'pending']))
    assert.deepEqual(await db.prepare(`SELECT json_extract(sent_json, '$.availability') AS availability,
      json_extract(sent_json, '$.min_stay_arrival') AS min_stay_arrival FROM channel_night_pushes WHERE product_id = ? AND date = ?`).bind(connected, day(10)).first(),
    { availability: 0, min_stay_arrival: 3 })

    channex.ratePlanAnswer = undefined
    assert.equal(await deliverPendingChannelNights(env, ORG, Date.now()), nextRoll())
    assert.equal(channex.ratePlans.get('rate-1')!.min_stay_arrival, 21)
    const recovered = channex.take()
    assert.deepEqual(recovered, [{ path: '/restrictions', values: [
      { property_id: 'prop-1', rate_plan_id: 'rate-1', date_from: day(0), date_to: day(499), min_stay_arrival: 21 },
    ] }])
    await queue.drain(env, 'stay.changed')
    assert.deepEqual(channex.take(), [], 'booking redelivery keeps the confirmed room occupancy')

    // An event failure before the provider call cannot leave the date saved without work.
    bindDatabaseEvents(db, { EVENTS: { send: async () => { throw new Error('Wake unavailable') } } })
    try {
      await assert.rejects(setStayNights(db, env, manager, { product_id: connected, from: day(1), to: day(2), min_stay_arrival: 30 }),
        /Set stay nights committed, but its events could not be published/)
    } finally { bindDatabaseEvents(db, env) }
    const pending = await readHomeCalendar(db, manager, { productId: connected, from: day(0), to: day(2) })
    assert.deepEqual(pending.nights.map(night => [night.min_stay_arrival, night.channel?.state]), [[21, 'pushed'], [30, 'pending']])
    assert.deepEqual(channex.take(), [])

    assert.equal(await deliverPendingChannelNights(env, ORG, Date.now()), nextRoll())
    assert.equal(channex.ratePlans.get('rate-1')!.min_stay_arrival, 21)
    assert.deepEqual(channex.take(), [{ path: '/restrictions', values: [
      { property_id: 'prop-1', rate_plan_id: 'rate-1', date_from: day(1), date_to: day(1), min_stay_arrival: 30 },
    ] }])
    const delivered = await readHomeCalendar(db, manager, { productId: connected, from: day(0), to: day(2) })
    assert.deepEqual(delivered.nights.map(night => [night.min_stay_arrival, night.channel?.state]), [[21, 'pushed'], [30, 'pushed']])

    // A home whose nights change is preflighted before any of the edit is saved.
    await assert.rejects(updateProduct(db, { env: unavailable, organizationId: ORG, productId: connected, actor: { actorId: OWNER }, patch: { name: 'Must remain Cabin', stay: { min_nights: 4 } } }),
      (error: { status?: number; data?: Record<string, unknown> }) => error.status === 503 && error.data?.code === 'CHANNEL_CONFIGURATION_REQUIRED' && !Object.hasOwn(error.data, 'committed'))
    assert.deepEqual([(await getProduct(db, ORG, connected)).name, (await getProduct(db, ORG, connected)).stay!.min_nights], ['Cabin', 21])
    assert.deepEqual(channex.take(), [])

    // A warning that names no dates refuses every night of its call.
    channex.answer['/restrictions'] = () => Response.json({ data: [], meta: { message: 'Success', warnings: [{ rate: ['refused'] }] } })
    let refused: Record<string, unknown> | undefined
    await assert.rejects(updateProduct(db, { env, organizationId: ORG, productId: connected, actor: { actorId: OWNER }, patch: { stay: { min_nights: 4 } } }),
      (error: { status?: number; message?: string; data?: Record<string, unknown> }) => {
        assert.equal(error.status, 503)
        assert.partialDeepStrictEqual(error.data, { code: 'CHANNEL_PUSH_FAILED', field: 'channel_push', committed: true, product_id: connected, channel_push: { state: 'needs_review' } })
        assert.equal(typeof error.data?.updated_at, 'string')
        assert.match(error.message!, /Channex rejected part of the restrictions update/)
        assert.match(String(error.data?.reason), /Channex rejected part of the restrictions update/)
        refused = error.data
        return true
      })
    const refusedProduct = await getProduct(db, ORG, connected)
    assert.equal(refusedProduct.stay!.min_nights, 4)
    assert.equal(refusedProduct.updated_at, refused!.updated_at)
    const refusedCalendar = await readHomeCalendar(db, manager, { productId: connected, from: day(0), to: day(1) })
    assert.deepEqual(refusedCalendar.nights.map(night => night.channel), [refused!.channel_push])
    assert.deepEqual(channex.take().map(request => request.path), ['/restrictions'])

    // The native home's combined timezone and base-price edit completes once, after the timezone lands.
    channex.answer['/restrictions'] = undefined
    const changed = await updateStayHome(env, db, manager, connected, { timezone: 'Pacific/Kiritimati', base_price_minor: 190_00 })
    assert.deepEqual(changed.channel_push, { state: 'pushed', detail: null })
    const once = channex.take()
    const newToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    assert.equal(once[0]!.path, '/restrictions')
    const repricedNights = byNight(once[0]!.values)
    assert.equal(repricedNights.size, 500)
    assert.equal(once[0]!.values[0]!.date_from, newToday)
    assert([...repricedNights.values()].every(value => value.rate === '190.00'))
    // Availability goes only for the nights the new timezone brought within reach, which Channex never had:
    // as many as Kiritimati's date is ahead of the home's old one.
    const gained = Math.round((Date.parse(`${newToday}T00:00:00Z`) - Date.parse(`${day(0)}T00:00:00Z`)) / 86_400_000)
    assert.deepEqual(once.slice(1).map(request => [request.path, [...byNight(request.values).keys()]]),
      gained ? [['/availability', Array.from({ length: gained }, (_, offset) => day(500 + offset))]] : [])

    const barn = await getProduct(db, ORG, local)
    const disconnected = await updateProduct(db, { env, organizationId: ORG, productId: local, actor: { actorId: OWNER }, patch: {
      variants: [{ id: barn.variants[0]!.id, prices: [{ id: barn.variants[0]!.prices[0]!.id, unit_amount: 95_00 }] }],
    } })
    assert.equal(disconnected.channel_push, null)
    assert.deepEqual(channex.take(), [])

    // A saved change for a listing whose provider mapping is gone cannot block another home's dated rules.
    await updateStayHome(env, db, manager, unpriced, { base_price_minor: 125_00 })
    channex.take()
    const healthyNight = day(5)
    bindDatabaseEvents(db, { EVENTS: { send: async () => { throw new Error('Wake unavailable') } } })
    try {
      await assert.rejects(updateStayHome(env, db, manager, connected, { min_nights: 100 }), /Update product committed, but its events could not be published/)
      await assert.rejects(setStayNights(db, env, manager, { product_id: unpriced, from: healthyNight, to: day(6), min_stay_arrival: 30 }),
        /Set stay nights committed, but its events could not be published/)
    } finally { bindDatabaseEvents(db, env) }
    channex.missingMapping = '1'
    channex.ratePlanReads.length = 0
    assert.equal(await deliverPendingChannelNights(env, ORG, Date.now()), nextRoll('Pacific/Kiritimati'))
    assert.deepEqual(channex.ratePlanReads, [], 'ordinary dated delivery does not read defaults')
    const unavailableHome = await readHomeCalendar(db, manager, { productId: connected, from: newToday, to: day(6) })
    assert.deepEqual(unavailableHome.nights[0]!.channel,
      { state: 'needs_review', detail: 'Channex has no Airbnb mapping for this connected home' })
    assert.deepEqual(channex.take(), [{ path: '/restrictions', values: [
      { property_id: 'prop-2', rate_plan_id: 'rate-2', date_from: healthyNight, date_to: healthyNight, min_stay_arrival: 30 },
    ] }])
    const healthyHome = await readHomeCalendar(db, manager, { productId: unpriced, from: healthyNight, to: day(6) })
    assert.deepEqual([healthyHome.nights[0]!.min_stay_arrival, healthyHome.nights[0]!.channel?.state], [30, 'pushed'])
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('migration verification reads Airbnb availability and refuses missing channel or uncovered dates', { timeout: 120_000 }, async () => {
  const { runtime, db, env, connected, local } = await boot(false)
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const dates = [day(2), day(3)]
    const homes = await Promise.all([connected, local].map(id => readStayHome(db, manager, id)))
    const verifyConnected = async (dates: string[]) => (await verifyStayCalendarsOccupancy(db, env, manager, [{ home: homes[0]!, dates }]))[0]!
    assert.equal((await verifyConnected(dates)).state, 'not_connected')
    await db.prepare("INSERT INTO channex_connections (id,organization_id,status,channel_id,connected_at) VALUES ('account-1', ?, 'connected','chan-1', ?)").bind(ORG, new Date().toISOString()).run()
    await createStay(db, env, manager, { product_id: connected, idempotency_key: 'migration-verification-stay', check_in_date: day(2), check_out_date: day(4), guest_name: 'Imported guest', guest_email: 'imported-guest@example.test', adults: 1, total_minor: 30_000 })
    const mismatch = await verifyConnected(dates)
    assert.equal(mismatch.state, 'needs_attention')
    assert.deepEqual(mismatch.mismatches, dates)
    for (const date of dates) channex.airbnbUnavailable.add(date)
    const [protectedHome, pendingHome] = await verifyStayCalendarsOccupancy(db, env, manager, homes.map(home => ({ home, dates })))
    assert.deepEqual(protectedHome, { state: 'verified', checked_dates: dates, unverified_dates: [], mismatches: [], detail: null })
    assert.deepEqual(pendingHome, { state: 'needs_attention', checked_dates: [], unverified_dates: dates, mismatches: [], detail: 'Finish connecting this home before verifying Airbnb availability.' })
    const outside = await verifyConnected([...dates, day(500)])
    assert.equal(outside.state, 'needs_attention')
    assert.deepEqual(outside.unverified_dates, [day(500)])
    channex.calendarFailure = true
    await assert.rejects(verifyConnected(dates), /502/)
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('a gap between two bookings takes a short stay, here and on the channel, until it stops being a gap', async () => {
  const { runtime, db, env, queue, connected } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const minimums = async (from: string, to: string) => (await readHomeCalendar(db, manager, { productId: connected, from, to })).nights.map(night => night.min_stay_arrival)
    /** The minimum Channex was last sent for each night, across everything delivered since the last read. */
    const sentMinimums = async () => {
      await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE direction = 'outbound'").run()
      await deliverPendingChannelNights(env, ORG, Date.now())
      const sent = new Map<string, unknown>()
      for (const call of channex.take().filter(call => call.path === '/restrictions')) for (const [date, change] of byNight(call.values)) if ('min_stay_arrival' in change) sent.set(date, change.min_stay_arrival)
      await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE direction = 'outbound'").run()
      return sent
    }
    const stay = (key: string, from: number, to: number) => createStay(db, env, manager, { product_id: connected, idempotency_key: key, check_in_date: day(from), check_out_date: day(to), adults: 2, guest_name: 'Ana', guest_email: 'ana@example.test', total_minor: 300_00 })

    await updateStayHome(env, db, manager, connected, { min_nights: 7, calendar_rules: { gap_nights: 5 } })
    assert.deepEqual([...new Set((await sentMinimums()).values())], [7])
    // No booking yet: the free nights run past the home's reach, so none is a gap.
    assert.deepEqual(await minimums(day(8), day(16)), Array(8).fill(7))

    await stay('first', 10, 12)
    await queue.runNext(env, 'stay.changed')
    await sentMinimums()
    const second = await stay('second', 15, 17)
    await queue.runNext(env, 'stay.changed')
    // Three free nights between the two stays cannot hold seven: each takes a stay of any length. The ten before the first stay still need seven.
    assert.deepEqual(await minimums(day(9), day(18)), [7, 7, 7, 1, 1, 1, 7, 7, 7])
    const opened = await sentMinimums()
    assert.deepEqual([12, 13, 14].map(offset => opened.get(day(offset))), [1, 1, 1], 'the nights beside the booking were sent, though the booking did not hold them')
    const home = await readStayHome(db, manager, connected)
    await assert.rejects(quoteStay(db, ORG, home, { check_in_date: day(3), check_out_date: day(5), adults: 2 }), { data: { code: 'STAY_MIN_NIGHTS', field: 'check_out_date', min_nights: 7 } })
    assert.equal((await quoteStay(db, ORG, home, { check_in_date: day(12), check_out_date: day(14), adults: 2 })).nights, 2)

    // A minimum the host set on a night stays.
    await setStayNights(db, env, manager, { product_id: connected, from: day(13), to: day(14), min_stay_arrival: 3 })
    assert.deepEqual(await minimums(day(12), day(15)), [1, 3, 1])
    await sentMinimums()

    // Without the second stay the free nights run on: they need the home's minimum again, and the channel is told.
    await cancelStay(db, env, manager, second.id, { version: second.version })
    await queue.runNext(env, 'stay.changed')
    assert.deepEqual(await minimums(day(12), day(15)), [7, 3, 7])
    const closed = await sentMinimums()
    assert.deepEqual([12, 14].map(offset => closed.get(day(offset))), [7, 7])
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('window-only MCP and host edits change only the mapped Airbnb availability window', async () => {
  const { runtime, db, env, connected, local } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const rules = { max_days_notice: 90, booking_lead_time: 0, weekend_adjustment_percent: 20, standard_fees: { PASS_THROUGH_CLEANING_FEE: 50 },
      pricing_rules: [{ rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 7, price_change: 15 }] }
    await updateStayHome(env, db, manager, connected, { calendar_rules: rules })
    const before = await readStayHome(db, manager, connected)
    const mapping = '/channels/chan-1/mappings/map-1'
    const availabilityPath = `${mapping}/availability_settings`
    const pricingPath = `${mapping}/pricing_settings`
    const availability = { ...AIRBNB_AVAILABILITY, allow_rtb_below_booking_lead_time: true, default_min_nights: 4,
      seasonal_min_nights: [{ start_date: day(3), end_date: day(8), min_nights: 5 }] }
    // Airbnb holds different prices, fees and lead time from the home.
    const pricing = { ...channex.listingSettings.get(pricingPath), default_daily_price: 160, weekend_price: 210 }
    channex.listingSettings.set(availabilityPath, availability)
    channex.listingSettings.set(pricingPath, pricing)

    const organization = { env, db, userId: OWNER, isPlatformAdmin: false, scopes: ['organization:read', 'organization:write'], organizationId: ORG, organizationSlug: 'org', role: 'owner',
      membership: await resolveOrganizationMembership(env, { organizationId: ORG, userId: OWNER }) } as McpOrganizationContext
    const mcp = (product_id: string, idempotency_key: string, calendar_rules: Record<string, unknown>) =>
      handleProductsTools({ organization, toolName: 'update_product', args: { product_id, idempotency_key, stay: { calendar_rules } } })
    const legacy = { ...rules, max_days_notice: 45 }
    await updateStayHome(env, db, manager, local, { calendar_rules: legacy })
    await mcp(local, 'prepare', { turnover_days: 1, standard_fees: { PASS_THROUGH_SHORT_TERM_CLEANING_FEE: 25 } })
    assert.deepEqual((await readStayHome(db, manager, local)).calendar_rules,
      { ...legacy, turnover_days: 1, standard_fees: { ...legacy.standard_fees, PASS_THROUGH_SHORT_TERM_CLEANING_FEE: 25 } })
    await mcp(local, 'clear', { max_days_notice: null, standard_fees: { PASS_THROUGH_SHORT_TERM_CLEANING_FEE: null } })
    const { max_days_notice: _old, ...other } = legacy
    assert.deepEqual((await readStayHome(db, manager, local)).calendar_rules, { ...other, turnover_days: 1 })

    for (const [window, edit] of [
      [-1, () => mcp(connected, 'window', { ...rules, max_days_notice: -1 })],
      [120, () => mcp(connected, 'sparse-window', { max_days_notice: 120 })],
      [150, () => updateStayHome(env, db, manager, connected, { calendar_rules: { ...rules, max_days_notice: 150 } })],
    ] as const) {
      channex.writes = []
      channex.listingWrites = []
      await edit()
      const expected = { ...availability, max_days_notice: window }
      assert.deepEqual(channex.writes, [{ method: 'PUT', path: availabilityPath }])
      assert.deepEqual(channex.listingWrites, [{ path: availabilityPath, body: { availability_settings: expected } }])
      assert.deepEqual((await (await channex.fetch(`${env.CHANNEX_BASE_URL}${availabilityPath}`)).json()).data.attributes, expected)
      assert.deepEqual((await (await channex.fetch(`${env.CHANNEX_BASE_URL}${pricingPath}`)).json()).data.attributes, pricing)
      const saved = await readStayHome(db, manager, connected)
      assert.deepEqual(saved.calendar_rules, { ...before.calendar_rules, max_days_notice: window })
      assert.equal(saved.base_price_minor, before.base_price_minor)
    }
    channex.writes = []
    await updateStayHome(env, db, manager, connected, { calendar_rules: { ...rules, max_days_notice: 150 } })
    assert.deepEqual(channex.writes, [])
    // An advance-notice edit must not send the home's window or weekend price back to Airbnb.
    channex.listingSettings.set(availabilityPath, { ...availability, max_days_notice: 210 })
    channex.writes = []
    await mcp(connected, 'notice', { booking_lead_time: 12 })
    assert.deepEqual((await readStayHome(db, manager, connected)).calendar_rules, { ...rules, max_days_notice: 150, booking_lead_time: 12 })
    assert.deepEqual(channex.writes, [{ method: 'PUT', path: availabilityPath }])
    assert.deepEqual(channex.listingSettings.get(availabilityPath), { ...availability, max_days_notice: 210, booking_lead_time: 12 })
    assert.deepEqual(channex.listingSettings.get(pricingPath), pricing)
    await mcp(connected, 'notice', { booking_lead_time: 12 })
    assert.deepEqual(channex.writes, [{ method: 'PUT', path: availabilityPath }])
    await mcp(connected, 'same-day', { booking_lead_time: 0 })
    assert.deepEqual((await readStayHome(db, manager, connected)).calendar_rules, { ...rules, max_days_notice: 150 })
    channex.writes = []
    // Clearing the local override, including a repeated save, leaves the provider's settings in place.
    for (let save = 0; save < 2; save++) {
      await updateStayHome(env, db, manager, connected, { calendar_rules: { ...rules, max_days_notice: null } })
      assert.deepEqual(channex.writes, [])
    }
    const { max_days_notice: _window, ...remainingRules } = before.calendar_rules!
    assert.deepEqual((await readStayHome(db, manager, connected)).calendar_rules, remainingRules)

    // A mixed edit that committed before mapping failed must send the discount as well as the window on resubmission.
    const discounts = [{ rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 7, price_change: 20 }]
    const mixed = { calendar_rules: { ...rules, max_days_notice: 180, pricing_rules: discounts } }
    channex.missingMapping = '1'
    await assert.rejects(updateStayHome(env, db, manager, connected, mixed), (error: { status: number; data: unknown }) => {
      assert.equal(error.status, 503)
      assert.partialDeepStrictEqual(error.data, { code: 'CHANNEL_PUSH_FAILED', committed: true, product_id: connected })
      return true
    })
    assert.deepEqual((await readStayHome(db, manager, connected)).calendar_rules?.pricing_rules, discounts)
    channex.missingMapping = null
    await updateStayHome(env, db, manager, connected, mixed)
    assert.deepEqual(channex.listingSettings.get(pricingPath)?.default_pricing_rules, discounts)
    assert.equal(channex.listingSettings.get(availabilityPath)?.max_days_notice, 180)
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test("a home's discounts and Airbnb listing settings price direct stays and replace only those fields on its Airbnb listing", async () => {
  const { runtime, db, env, connected } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const pricing_rules = [{ rule_type: 'STAYED_AT_LEAST_X_DAYS', threshold_one: 7, price_change: 15 }, { rule_type: 'BOOKED_BEYOND_AT_LEAST_X_DAYS', threshold_one: 60, price_change: 20 }]
    await updateStayHome(env, db, manager, connected, { min_nights: 2, calendar_rules: { pricing_rules, booking_lead_time: 0 } })
    const writes = new Map(channex.listingWrites.map(write => [write.path.split('/').at(-1), write.body]))
    // Airbnb's fees stay; the discounts are replaced, and the listing's price is the home's.
    assert.deepEqual(writes.get('pricing_settings'), { pricing_settings: { currency: 'USD', default_daily_price: 150, weekend_price: 0, guests_included: 1, price_per_extra_person: 0,
      standard_fees: [{ fee_type: 'PASS_THROUGH_CLEANING_FEE', amount: 50 }], default_pricing_rules: pricing_rules } })
    // Advance notice changes; the window, preparation time and Airbnb's own minimums stay.
    assert.deepEqual(writes.get('availability_settings'), { availability_settings: { booking_lead_time: 0, max_days_notice: -1, turnover_days: 0, default_max_nights: 730, seasonal_min_nights: [] } })
    const home = await readStayHome(db, manager, connected)
    const base = (await quoteStay(db, ORG, home, { check_in_date: day(3), check_out_date: day(5), adults: 2 })).total_minor
    // Booked 70 days ahead the early-bird discount applies; a 7-night stay soon takes the weekly one.
    assert.equal((await quoteStay(db, ORG, home, { check_in_date: day(70), check_out_date: day(72), adults: 2 })).total_minor, Math.round(base * 0.8))
    assert.equal((await quoteStay(db, ORG, home, { check_in_date: day(3), check_out_date: day(10), adults: 2 })).total_minor, Math.round(base / 2 * 7 * 0.85))
    // Saving the same rules again sends nothing.
    channex.listingWrites = []
    await updateStayHome(env, db, manager, connected, { calendar_rules: { pricing_rules, booking_lead_time: 0 } })
    assert.deepEqual(channex.listingWrites, [])
    for (const [rule_type, threshold_one, message] of [
      ['BOOKED_BEYOND_AT_LEAST_X_DAYS', 0, 'For a home connected to Airbnb, choose between 1 and 24 months before arrival for an early bird discount.'],
      ['BOOKED_BEYOND_AT_LEAST_X_DAYS', 750, 'For a home connected to Airbnb, choose between 1 and 24 months before arrival for an early bird discount.'],
      ['BOOKED_WITHIN_AT_MOST_X_DAYS', 0, 'For a home connected to Airbnb, choose between 1 and 28 days before arrival for a last-minute discount.'],
    ] as const) {
      const rejectedRules = [pricing_rules[0]!, { rule_type, threshold_one, price_change: 20 }]
      await assert.rejects(updateStayHome(env, db, manager, connected, { calendar_rules: { pricing_rules: rejectedRules } }),
        { status: 422, message, data: { code: 'AIRBNB_UNSUPPORTED_VALUE', field: 'calendar_rules.pricing_rules' } })
      assert.deepEqual((await readStayHome(db, manager, connected)).calendar_rules?.pricing_rules, pricing_rules)
      assert.deepEqual(channex.listingWrites, [])
    }
    channex.settings = []
    channex.bookingCategory = 'well_reviewed_guests'
    const setBookingMode = (confirmation_mode: 'instant' | 'review') => updateProduct(db, {
      env, organizationId: ORG, productId: connected, actor: { actorId: OWNER }, patch: { stay: { confirmation_mode } },
    })
    const notice = [{ field: 'confirmation_mode', airbnb_url: 'https://www.airbnb.com/hosting/listings/editor/listing-1/details/instant-book',
      help_url: 'https://www.airbnb.com/help/article/484', locked: false }]
    const storedRules = [pricing_rules[0]!, { ...pricing_rules[1]!, threshold_one: 750 }]
    await db.prepare("UPDATE product_booking_configs SET calendar_rules = json_set(calendar_rules, '$.pricing_rules', json(?)) WHERE organization_id = ? AND product_id = ?")
      .bind(JSON.stringify(storedRules), ORG, connected).run()
    assert.deepEqual((await setBookingMode('review')).airbnb_unsynced, notice)
    await assert.rejects(updateStayHome(env, db, manager, connected, { calendar_rules: { max_days_notice: 0 } }),
      { status: 422, data: { code: 'AIRBNB_UNSUPPORTED_VALUE', field: 'calendar_rules.max_days_notice' } })
    const afterUnrelatedSave = await readStayHome(db, manager, connected)
    assert.notEqual(afterUnrelatedSave.calendar_rules?.max_days_notice, 0)
    assert.equal(afterUnrelatedSave.confirmation_mode, 'review')
    assert.deepEqual(afterUnrelatedSave.calendar_rules?.pricing_rules, storedRules)
    assert.deepEqual(channex.settings, [])
    assert.deepEqual(channex.listingWrites, [])
    // The listing's fees, guests, longest stay and request-to-book rule are the home's too.
    const listingRules = { pricing_rules, booking_lead_time: 0, max_days_notice: 365, default_max_nights: 700, allow_rtb_below_booking_lead_time: true, guests_included: 2, price_per_extra_person: 5,
      standard_fees: { PASS_THROUGH_CLEANING_FEE: 75, PASS_THROUGH_SHORT_TERM_CLEANING_FEE: 30 } }
    await updateStayHome(env, db, manager, connected, { calendar_rules: listingRules })
    const sent = new Map(channex.listingWrites.map(write => [write.path.split('/').at(-1), write.body]))
    assert.deepEqual(sent.get('pricing_settings'), { pricing_settings: { currency: 'USD', default_daily_price: 150, weekend_price: 0, guests_included: 2, price_per_extra_person: 5, default_pricing_rules: pricing_rules,
      standard_fees: ['PASS_THROUGH_CLEANING_FEE', 'PASS_THROUGH_SHORT_TERM_CLEANING_FEE'].map((fee_type, index) => ({ fee_type, amount: [75, 30][index], amount_type: 'flat', charge_period: 'PER_BOOKING', charge_type: 'PER_GROUP', offline: false })) } })
    assert.deepEqual(sent.get('availability_settings'), { availability_settings: { booking_lead_time: 0, max_days_notice: 365, turnover_days: 0, default_max_nights: 700, allow_rtb_below_booking_lead_time: false, seasonal_min_nights: [] } })
    // Pet rules go to the listing on the edit itself and with a change to the home's other listing settings.
    const petsSent = () => channex.settings.map(sent => (sent.body as { data: { guest_controls: Record<string, unknown> } }).data.guest_controls.allows_pets_as_host)
    channex.settings = []
    await updateProduct(db, { env, organizationId: ORG, productId: connected, actor: { actorId: OWNER }, patch: { details_mode: 'merge', details: { pets_allowed: true } } })
    assert.deepEqual(petsSent(), [true])
    channex.settings = []
    await updateStayHome(env, db, manager, connected, { calendar_rules: listingRules })
    assert.deepEqual(channex.settings, [])
    await updateStayHome(env, db, manager, connected, { calendar_rules: { ...listingRules, default_max_nights: 699 } })
    assert.deepEqual(petsSent(), [true])
    // The home is the source: a setting Channex holds differently is the home's again at the next save of anything.
    const availabilityPath = channex.listingWrites.find(write => write.path.endsWith('availability_settings'))!.path
    channex.listingSettings.set(availabilityPath, { ...channex.listingSettings.get(availabilityPath)!, booking_lead_time: 24 })
    channex.listingWrites = []
    await updateStayHome(env, db, manager, connected, { min_nights: 3 })
    assert.deepEqual(channex.listingWrites.map(write => [write.path, (write.body.availability_settings as Record<string, unknown>).booking_lead_time]), [[availabilityPath, 0]])
    // A new price or weekend price is the listing's price on Airbnb, which sells a night its calendar holds no price for at it.
    channex.listingWrites = []
    await updateStayHome(env, db, manager, connected, { base_price_minor: 179_00, calendar_rules: { ...listingRules, weekend_adjustment_percent: 11, max_days_notice: 120 } })
    assert.deepEqual(channex.listingWrites.filter(write => write.path === availabilityPath).map(write => (write.body.availability_settings as Record<string, unknown>).max_days_notice), [120])
    assert.deepEqual(channex.listingWrites.filter(write => write.path.endsWith('pricing_settings')).map(write => [write.body.pricing_settings!.default_daily_price, write.body.pricing_settings!.weekend_price]), [[179, 199]])
    channex.listingWrites = []
    await updateStayHome(env, db, manager, connected, { calendar_rules: {
      ...listingRules, weekend_adjustment_percent: 11, max_days_notice: 90, default_max_nights: 28,
      allow_rtb_above_max_nights: true, allow_rtb_beyond_max_days_notice: true,
    } })
    assert.deepEqual(channex.listingWrites.find(write => write.path.endsWith('availability_settings'))?.body, { availability_settings: {
      booking_lead_time: 0, max_days_notice: 90, turnover_days: 0, default_max_nights: 28, seasonal_min_nights: [],
      allow_rtb_below_booking_lead_time: false, allow_rtb_above_max_nights: true, allow_rtb_beyond_max_days_notice: true,
    } })
    channex.listingWrites = []
    channex.settings = []
    // Instant Book withdraws requests beyond the availability window, which Airbnb offers only on Request to book; longer stays keep theirs, and with no notice there is none to be inside.
    const exceptionsOff = { allow_rtb_below_booking_lead_time: false, allow_rtb_above_max_nights: true, allow_rtb_beyond_max_days_notice: false }
    assert.deepEqual((await setBookingMode('instant')).airbnb_unsynced, notice)
    const saved = await readStayHome(db, manager, connected)
    assert.equal(saved.confirmation_mode, 'instant')
    assert.partialDeepStrictEqual(saved.calendar_rules, exceptionsOff)
    assert.deepEqual(channex.settings, [])
    assert.deepEqual(channex.listingWrites, [{ path: availabilityPath, body: { availability_settings: {
      booking_lead_time: 0, max_days_notice: 90, turnover_days: 0, default_max_nights: 28, seasonal_min_nights: [], ...exceptionsOff,
    } } }])
    channex.settings = []
    await updateStayHome(env, db, manager, connected, { check_in_time: '17:00' })
    assert.deepEqual(channex.settings.map(write => write.body), [{
      channel_rate_plan_id: 'map-1', data: { check_in_time_start: '17', check_in_time_end: 'FLEXIBLE', check_out_time: 10,
        instant_booking_allowed_category: 'well_reviewed_guests', listing_expectations_for_guests: [{ type: 'requires_stairs', added_details: null }],
        guest_controls: { allows_children_as_host: true, allows_infants_as_host: true, allows_pets_as_host: true, allows_events_as_host: false,
          allows_smoking_as_host: false, children_not_allowed_details: null, pet_capacity: null },
      },
    }])
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('Airbnb takes requests inside the advance notice only where the direct site does', async () => {
  const { runtime, db, env, connected } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const path = '/channels/chan-1/mappings/map-1/availability_settings'
    const field = 'allow_rtb_below_booking_lead_time'
    const save = async (stay: { confirmation_mode?: 'instant' | 'review'; calendar_rules?: Record<string, unknown> }) => {
      channex.listingWrites = []
      await updateProduct(db, { env, organizationId: ORG, productId: connected, actor: { actorId: OWNER }, patch: { stay } })
      const sent = channex.listingWrites.filter(write => write.path === path).map(write => write.body.availability_settings as Record<string, unknown>)
      const stored = await db.prepare(`SELECT json_extract(calendar_rules, '$.${field}') AS value FROM product_booking_configs WHERE product_id = ?`).bind(connected).first<number>('value')
      return { sent: sent.map(settings => [settings.booking_lead_time, settings[field]]), stored, read: (await readStayHome(db, manager, connected)).calendar_rules?.[field] }
    }
    // Inside a same-day cutoff the switch takes requests under either booking method, and off refuses the arrival.
    assert.deepEqual(await save({ confirmation_mode: 'review', calendar_rules: { booking_lead_time: 3, [field]: true } }), { sent: [[3, true]], stored: 1, read: true })
    // Airbnb already has both, so leaving Approve all reservations sends nothing.
    assert.deepEqual(await save({ confirmation_mode: 'instant' }), { sent: [], stored: 1, read: true })
    assert.deepEqual([channex.listingSettings.get(path)!.booking_lead_time, channex.listingSettings.get(path)![field]], [3, true])
    assert.deepEqual(await save({ calendar_rules: { booking_lead_time: 3, [field]: false } }), { sent: [[3, false]], stored: 0, read: false })
    // With the notice removed the rules still carry the switch, and it is saved off.
    assert.deepEqual(await save({ calendar_rules: { booking_lead_time: 24, [field]: true } }), { sent: [[24, true]], stored: 1, read: true })
    assert.deepEqual(await save({ calendar_rules: { booking_lead_time: 0, [field]: true } }), { sent: [[0, false]], stored: 0, read: false })
    // A switch never set here is not known here: Airbnb keeps its own, whatever else is sent, and one it does not hold is not sent.
    const airbnbHolds = (value: boolean | undefined, notice?: number) => {
      const { [field]: _switch, ...settings } = channex.listingSettings.get(path)!
      channex.listingSettings.set(path, { ...settings, ...notice === undefined ? {} : { booking_lead_time: notice }, ...value === undefined ? {} : { [field]: value } })
    }
    airbnbHolds(true)
    assert.deepEqual(await save({ calendar_rules: { booking_lead_time: 48 } }), { sent: [[48, true]], stored: null, read: undefined })
    airbnbHolds(undefined)
    await save({ calendar_rules: { booking_lead_time: 72 } })
    assert.deepEqual(channex.listingWrites.filter(write => write.path === path).map(write => Object.hasOwn(write.body.availability_settings as object, field)), [false])
    // Leaving Approve all reservations does not answer for it either.
    await save({ confirmation_mode: 'review' })
    airbnbHolds(true)
    assert.deepEqual(await save({ confirmation_mode: 'instant' }), { sent: [], stored: null, read: undefined })
    assert.equal(channex.listingSettings.get(path)![field], true)
    // With no notice stored, Airbnb keeps its own notice and takes the switch the home holds; the maximum still goes.
    for (const [value, airbnb, kept, max] of [[true, true, true, 60], [true, false, true, 61], [undefined, true, true, 62], [false, true, false, 63]] as const) {
      airbnbHolds(airbnb, 72)
      assert.deepEqual(await save({ calendar_rules: { default_max_nights: max, ...value === undefined ? {} : { [field]: value } } }), { sent: [[72, kept]], stored: value === undefined ? null : Number(value), read: value })
    }
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('arrivals within the last-minute window take its shorter minimum, here and on the channel', async () => {
  const { runtime, db, env, connected } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const minimums = async (from: string, to: string) => (await readHomeCalendar(db, manager, { productId: connected, from, to })).nights.map(night => night.min_stay_arrival)
    const sentMinimums = async () => {
      await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z' WHERE direction = 'outbound'").run()
      await deliverPendingChannelNights(env, ORG, Date.now())
      const sent = new Map<string, unknown>()
      for (const call of channex.take().filter(call => call.path === '/restrictions')) for (const [date, change] of byNight(call.values)) if ('min_stay_arrival' in change) sent.set(date, change.min_stay_arrival)
      return sent
    }
    await updateStayHome(env, db, manager, connected, { min_nights: 7, calendar_rules: { last_minute_days: 1, last_minute_min_nights: 1 } })
    // Today and tomorrow take a 1-night stay; later arrivals still need seven.
    assert.deepEqual(await minimums(day(0), day(4)), [1, 1, 7, 7])
    const sent = await sentMinimums()
    assert.deepEqual([0, 1, 2].map(offset => sent.get(day(offset))), [1, 1, 7])
    const home = await readStayHome(db, manager, connected)
    assert.equal((await quoteStay(db, ORG, home, { check_in_date: day(1), check_out_date: day(2), adults: 2 })).nights, 1)
    await assert.rejects(quoteStay(db, ORG, home, { check_in_date: day(3), check_out_date: day(4), adults: 2 }), { data: { code: 'STAY_MIN_NIGHTS', field: 'check_out_date', min_nights: 7 } })
    // A minimum the host set on a night stays.
    await setStayNights(db, env, manager, { product_id: connected, from: day(1), to: day(2), min_stay_arrival: 3 })
    assert.deepEqual(await minimums(day(0), day(3)), [1, 3, 7])
    // Widening the window resends the nights it now covers, though only one night is queued.
    await updateStayHome(env, db, manager, connected, { calendar_rules: { last_minute_days: 3, last_minute_min_nights: 1 } })
    const widened = await sentMinimums()
    assert.deepEqual([2, 3, 4].map(offset => widened.get(day(offset))), [1, 1, undefined], "the newly covered nights are sent; an unchanged one is not")
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})


test('unit availability derives sibling bookings and blocks and delivers only each home’s inventory and own terms', async () => {
  const { runtime, db, env, queue, connected: a, local: b } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    await updateProduct(db, { env, organizationId: ORG, productId: b, actor: { actorId: OWNER }, patch: { description: 'Independent home description' } })
    await db.prepare("UPDATE product_channel_mappings SET enabled = 1 WHERE product_id = ?").bind(b).run()
    await db.prepare("INSERT INTO channex_connections (id, organization_id, status, channel_id, connected_at) VALUES ('account-2', ?, 'connected', 'chan-2', ?)").bind(ORG, new Date().toISOString()).run()
    await db.prepare("UPDATE product_airbnb_listings SET enabled = 1, channel_id = 'chan-2' WHERE product_id = ?").bind(b).run()
    await db.prepare("INSERT INTO product_publications (organization_id, product_id, published, created_by, updated_by) VALUES (?, ?, 1, ?, ?) ON CONFLICT (product_id, organization_id) DO UPDATE SET published = 1").bind(ORG, b, OWNER, OWNER).run()
    await db.prepare("UPDATE product_locations SET active = 1, published = 1 WHERE product_id = ?").bind(b).run()
    const unchanged = async () => JSON.stringify(await Promise.all([
      db.prepare('SELECT * FROM prices WHERE product_variant_id IN (SELECT id FROM product_variants WHERE product_id = ?) ORDER BY id').bind(b).all(),
      db.prepare('SELECT * FROM product_nights WHERE product_id = ? ORDER BY date').bind(b).all(),
      db.prepare('SELECT name, description, details_json FROM products WHERE id = ?').bind(b).first(),
      db.prepare('SELECT min_nights, calendar_rules FROM product_booking_configs WHERE product_id = ?').bind(b).first(),
    ]).then(rows => rows.map(row => 'results' in row! ? row.results : row)))
    const before = await unchanged()
    const calendar = () => readHomeCalendar(db, manager, { productId: b, from: day(10), to: day(16) })
    const releaseWindow = async () => { await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z'").run(); channex.take() }
    await setStayUnit(db, env, manager, b, a)
    assert.equal((await calendar()).home.unit_id, (await getProduct(db, ORG, a)).stay!.unit_id)
    assert((await calendar()).home.unit_id)
    assert.deepEqual(channex.take().filter(call => call.values.some(value => value.property_id === 'prop-3')), [
      { path: '/restrictions', values: [{ property_id: 'prop-3', rate_plan_id: 'rate-3', date_from: day(0), date_to: day(499), rate: '90.00', min_stay_arrival: 2, max_stay: 0, closed_to_arrival: false, closed_to_departure: false, stop_sell: false }] },
      { path: '/availability', values: [{ property_id: 'prop-3', room_type_id: 'room-3', date_from: day(0), date_to: day(499), availability: 1 }] },
    ])
    await releaseWindow()
    const siblingOutbox = () => db.prepare('SELECT * FROM channel_night_pushes WHERE product_id = ? ORDER BY date').bind(b).all().then(rows => rows.results)
    const deliveryBeforePriceEdit = await siblingOutbox()
    await setStayNights(db, env, manager, { product_id: a, from: day(20), to: day(22), price_minor: 17000 })
    assert.deepEqual(channex.take().filter(call => call.values.some(value => value.property_id === 'prop-3')), [])
    assert.deepEqual(await siblingOutbox(), deliveryBeforePriceEdit, 'a price edit does not enqueue a sibling')
    assert.equal(await unchanged(), before)
    await releaseWindow()
    const stay = await createStay(db, env, manager, { product_id: a, idempotency_key: 'unit-stay', check_in_date: day(10), check_out_date: day(12), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    await queue.drain(env, 'stay.changed')
    let nights = (await calendar()).nights
    assert.equal(nights[0]!.available, false)
    assert.deepEqual(nights[0]!.sibling_closure, { product_id: a, internal_name: 'Cabin', booking_id: stay.id, code: 'booked' })
    const publicPlan = publicStayCalendarRead(ORG, { query: '?', params: [b] }, { from: day(10), to: day(12) }, new Date())
    const publicCalendar = publicPlan.calendar(await db.batch(publicPlan.queries.map(query => db.prepare(query.query).bind(...query.params ?? []))))
    assert.equal(publicCalendar.nights[0]!.available, false)
    const batch = db.batch.bind(db)
    let batches = 0
    const measured = new Proxy(db, { get(target, key) { return key === 'batch' ? (...args: Parameters<typeof db.batch>) => { batches++; return batch(...args) } : Reflect.get(target, key) } })
    await readStayCalendar(measured, manager, { from: day(10), to: day(12) })
    assert.equal(batches, 1, 'All Homes reads its summary, homes, nights and reservations in one batch')
    batches = 0
    await readHomeCalendar(measured, manager, { productId: b, from: day(10), to: day(12) })
    assert.equal(batches, 1, 'the one-home screen uses the same batch plan')
    assert.equal(nights[0]!.booking_id, null, 'released clients render a closed night, not a reservation at the wrong home')
    assert.equal(nights[0]!.closed, true)
    assert.deepEqual(channex.take().filter(call => call.values.some(value => value.property_id === 'prop-3')), [
      { path: '/availability', values: [{ property_id: 'prop-3', room_type_id: 'room-3', date_from: day(10), date_to: day(11), availability: 0 }] },
    ])
    assert.deepEqual(await sentToChannex(db, b, day(10)), { availability: 0, rate: '90.00', min_stay_arrival: 2, max_stay: 0, closed_to_arrival: false, closed_to_departure: false, stop_sell: false })
    for (const product_id of [a, b]) await assert.rejects(createStay(db, env, manager, { product_id, idempotency_key: `unit-refused-${product_id}`, check_in_date: day(10), check_out_date: day(12), adults: 1, guest_name: 'Other guest', total_minor: 30000 }), (error: { status?: number; data?: { code?: string } }) => error.status === 409 && error.data?.code === 'STAY_OVERLAP')
    assert.equal(await unchanged(), before)
    await releaseWindow()
    const changed = await updateStay(db, env, manager, stay.id, { version: stay.version, check_in_date: day(12), check_out_date: day(14) }, 'en')
    await queue.drain(env, 'stay.changed')
    nights = (await calendar()).nights
    assert.deepEqual(nights.map(night => night.available), [true, true, false, false, true, true])
    assert.equal(await unchanged(), before)
    await releaseWindow()
    await cancelStay(db, env, manager, stay.id, { version: changed.version })
    await queue.drain(env, 'stay.changed')
    assert((await calendar()).nights.every(night => night.available))
    assert.equal(await unchanged(), before)
    await releaseWindow()
    const publicHome = await readPublicStayHome(db, ORG, b)
    const frozenQuote = await quoteStay(db, ORG, publicHome, { check_in_date: day(10), check_out_date: day(12), adults: 1 })
    await setStayNights(db, env, manager, { product_id: a, from: day(10), to: day(12), closed: true })
    await assert.rejects(createStayRequest(db, env, { organizationId: ORG, buyerUserId: OWNER, key: 'unit-commit-block', fingerprint: 'unit-commit-block', home: publicHome, quote: frozenQuote, policy: stayCheckoutPolicy(publicHome.guestTerms, frozenQuote), guest: { name: 'Guest', email: 'guest@example.test', phone: null, notes: null }, locale: 'en', ipHash: 'proof', websiteSource: 'Direct' }), (error: { status?: number; data?: { code?: string } }) => error.status === 409 && error.data?.code === 'STAY_NIGHTS_UNAVAILABLE')
    assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM bookings WHERE idempotency_key = 'unit-commit-block'").first())!.count, 0)
    assert.equal((await calendar()).nights[0]!.sibling_closure!.code, 'blocked')
    assert.equal((await calendar()).nights[0]!.sibling_closure!.internal_name, 'Cabin')
    // The first page contains Barn alone. Cabin's block must still close both nights there.
    const page = prepareStayCalendar({ from: day(10), to: day(12), productId: null, page: { size: 1 } })
    const queries = page.queries.map(query => withViewer(membershipByIdQuery(ORG, OWNER), query))
    const grid = page.read(await db.batch(queries.map(query => db.prepare(query.query).bind(...query.params ?? []))), true)
    assert.deepEqual(grid.homes.map(row => row.home.product_id), [b])
    assert.deepEqual(grid.homes[0]!.nights.map(night => [night.available, night.sibling_closure?.product_id, night.sibling_closure?.code]),
      [[false, a, 'blocked'], [false, a, 'blocked']])
    assert.equal(await unchanged(), before)
    await releaseWindow()
    await setStayUnit(db, env, manager, b, null)
    assert((await calendar()).nights.every(night => night.available), 'removing the relation releases derived closures immediately')
    assert.equal(await unchanged(), before)
    await releaseWindow()
    await setStayUnit(db, env, manager, b, a)
    assert.equal((await calendar()).nights[0]!.available, false)
    await releaseWindow()
    await setStayNights(db, env, manager, { product_id: a, from: day(10), to: day(12), closed: false })
    assert((await calendar()).nights.every(night => night.available))
    assert.equal(await unchanged(), before)
    await releaseWindow()
    const revision = (product: string, id: string) => applyChannelBooking(db, env, ORG, product, { provider: 'channex', external_booking_id: id, channel_booking_id: id, channel: 'airbnb', revision_id: id, provider_updated_at: new Date().toISOString(), cancelled: false, check_in_date: day(10), check_out_date: day(12), adults: 1, children: 0, infants: 0, guest_name: 'Guest', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30000, currency: 'USD', imported: false })
    const first = await revision(a, 'unit-first')
    const second = await revision(b, 'unit-second')
    assert.equal((await getStay(db, manager, first.id)).overbooked, false)
    assert.equal((await getStay(db, manager, second.id)).overbooked, true)
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM stay_nights WHERE booking_id IN (?, ?)').bind(first.id, second.id).first())!.count, 4)
    assert.equal(await unchanged(), before)
    await releaseWindow()
    await setStayUnit(db, env, manager, b, null)
    assert.equal((await getStay(db, manager, second.id)).overbooked, false)
    assert.equal((await calendar()).nights[0]!.sibling_closure, null)
    assert.equal(await unchanged(), before)
    await releaseWindow()
    // Two homes holding the same nights cannot start sharing availability: the join is refused and nothing changes.
    await assert.rejects(setStayUnit(db, env, manager, b, a), (error: { status?: number; data?: { code?: string } }) => error.status === 409 && error.data?.code === 'STAY_UNIT_OVERLAP')
    assert.equal((await getStay(db, manager, second.id)).overbooked, false)
    assert.equal((await getProduct(db, ORG, b)).stay!.unit_id, null)
    assert.equal(await unchanged(), before)
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('forming a new unit after leaving does not rejoin former siblings', async () => {
  const { runtime, db, env, connected: a, local: b } = await boot()
  const realFetch = globalThis.fetch
  globalThis.fetch = new FakeChannex().fetch as typeof fetch
  try {
    const c = (await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Third home', stay: { location_id: 'site', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'm-owner' },
    } })).id
    await setStayUnit(db, env, manager, b, a)
    await setStayNights(db, env, manager, { product_id: b, from: day(20), to: day(22), closed: true })
    const calendar = () => readHomeCalendar(db, manager, { productId: a, from: day(20), to: day(22) })
    assert((await calendar()).nights.every(night => !night.available))
    const formerUnit = (await getProduct(db, ORG, b)).stay!.unit_id
    await setStayUnit(db, env, manager, a, null)
    assert((await calendar()).nights.every(night => night.available))
    await setStayUnit(db, env, manager, c, a)
    assert((await calendar()).nights.every(night => night.available), 'joining the explicitly named home must not bring back its former siblings')
    const [currentA, currentB, currentC] = await Promise.all([a, b, c].map(id => getProduct(db, ORG, id)))
    // A left alone, B is in no unit: a unit is never one home.
    assert(formerUnit)
    assert.equal(currentB!.stay!.unit_id, null)
    assert.equal(currentA!.stay!.unit_id, currentC!.stay!.unit_id)
    assert.notEqual(currentA!.stay!.unit_id, formerUnit)
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})


test('unit imports cannot feed delivered occupancy back as host blocks; own moved claims win and unchanged delivery is silent', async () => {
  const { runtime, db, env, queue, connected: a, local: b } = await boot()
  const channex = new FakeChannex(), realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    await db.prepare('UPDATE product_channel_mappings SET enabled = 1 WHERE product_id = ?').bind(b).run()
    await setStayUnit(db, env, manager, b, a)
    const clear = async () => { await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z'").run(); channex.take() }
    const calendar = (productId: string) => readHomeCalendar(db, manager, { productId, from: day(10), to: day(12) })
    await clear()
    mock.timers.setTime(NOW + 1000)
    await pushNights(db, env, manager, a, [[day(10), day(12)]], 'dates', true)
    assert.deepEqual(channex.take(), [], 'timestamps do not create any rate, restriction or availability changes for either home')
    mock.timers.setTime(NOW)
    const stay = await createStay(db, env, manager, { product_id: b, idempotency_key: 'feedback', check_in_date: day(10), check_out_date: day(12), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    await queue.drain(env, 'stay.changed')
    assert.equal((await calendar(a)).nights[0]!.available, false)
    await db.prepare("UPDATE member SET role = 'member' WHERE id = 'm-owner'").run()
    await db.prepare("INSERT INTO listing_message_members (organization_id, listing_id, member_id, access) VALUES (?, ?, 'm-owner', 'calendar')").bind(ORG, a).run()
    const restricted = await readHomeCalendar(db, { organizationId: ORG, actorId: OWNER, manage: false, userId: OWNER, role: 'member' }, { productId: a, from: day(10), to: day(12) })
    assert.deepEqual(restricted.nights[0]!.sibling_closure, { code: 'booked', product_id: null, internal_name: null, booking_id: null })
    await db.prepare("UPDATE member SET role = 'owner' WHERE id = 'm-owner'").run()
    await clear()
    await cancelStay(db, env, manager, stay.id, { version: stay.version })
    await queue.drain(env, 'stay.changed')
    for (const id of [a, b]) {
      assert((await calendar(id)).nights.every(night => night.available))
      const sent = await sentToChannex(db, id, day(10))
      assert.equal(sent.availability, 1); assert.equal(sent.stop_sell, false)
    }
    assert.deepEqual(channex.take().filter(call => call.path === '/availability').map(call => call.values), [
      [{ property_id: 'prop-3', room_type_id: 'room-3', date_from: day(10), date_to: day(11), availability: 1 }],
      [{ property_id: 'prop-1', room_type_id: 'room-1', date_from: day(10), date_to: day(11), availability: 1 }],
    ])
    await clear()
    const channel = await applyChannelBooking(db, env, ORG, a, { provider: 'channex', external_booking_id: 'moved-unit', channel_booking_id: 'moved-unit', channel: 'airbnb', revision_id: 'move-1', provider_updated_at: new Date().toISOString(), cancelled: false, check_in_date: day(10), check_out_date: day(12), adults: 1, children: 0, infants: 0, guest_name: 'Guest', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30000, currency: 'USD', imported: false })
    const moved = await moveStay(db, env, manager, channel.id, { version: channel.version, product_id: b }, 'en')
    assert.equal((await calendar(b)).nights[0]!.booking_id, moved.id)
    assert.equal((await calendar(b)).nights[0]!.sibling_closure, null)
    assert.equal((await getStay(db, manager, moved.id)).overbooked, false, 'projecting a moved reservation twice cannot conflict with itself')
    const elsewhere = (await db.prepare('SELECT product_id FROM product_stay_configs WHERE product_id NOT IN (?, ?)').bind(a, b).first())!.product_id as string
    await db.prepare('UPDATE product_channel_mappings SET enabled = 0 WHERE product_id = ?').bind(elsewhere).run()
    // Both homes of a moved stay hold its nights at a third home of the unit, which names the one it was booked on, whichever id sorts first.
    await setStayUnit(db, env, manager, elsewhere, a)
    const back = await applyChannelBooking(db, env, ORG, b, { provider: 'channex', external_booking_id: 'moved-back', channel_booking_id: 'moved-back', channel: 'airbnb', revision_id: 'back-1', provider_updated_at: new Date().toISOString(), cancelled: false, check_in_date: day(12), check_out_date: day(14), adults: 1, children: 0, infants: 0, guest_name: 'Guest', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30000, currency: 'USD', imported: false })
    await moveStay(db, env, manager, back.id, { version: back.version, product_id: a }, 'en')
    const third = (await readHomeCalendar(db, manager, { productId: elsewhere, from: day(10), to: day(14) })).nights
    assert.deepEqual(third.map(night => [night.sibling_closure!.product_id, night.sibling_closure!.booking_id]), [[a, moved.id], [a, moved.id], [b, back.id], [b, back.id]])
    await setStayUnit(db, env, manager, elsewhere, null)
    await clear()
    await moveStay(db, env, manager, moved.id, { version: moved.version, product_id: elsewhere }, 'en')
    await db.prepare('UPDATE product_booking_configs SET assigned_member_id = NULL WHERE product_id = ?').bind(elsewhere).run()
    await db.prepare("UPDATE member SET role = 'member' WHERE id = 'm-owner'").run()
    await db.prepare("UPDATE listing_message_members SET access = 'operations' WHERE listing_id = ? AND member_id = 'm-owner'").bind(a).run()
    await db.prepare("INSERT INTO listing_message_members (organization_id, listing_id, member_id, access) VALUES (?, ?, 'm-owner', 'calendar')").bind(ORG, b).run()
    const movedPrivate = await readHomeCalendar(db, { organizationId: ORG, actorId: OWNER, manage: false, userId: OWNER, role: 'member' }, { productId: b, from: day(10), to: day(12) })
    assert.deepEqual(movedPrivate.nights[0]!.sibling_closure, { code: 'booked', product_id: null, internal_name: null, booking_id: null }, 'access to the original home does not grant access to the moved reservation')
    await db.prepare("UPDATE member SET role = 'owner' WHERE id = 'm-owner'").run()
    // The reservation the channel booked on this home still claims it here: opening its nights changes the setting, as on a home in no unit, and leaves them booked.
    await setStayNights(db, env, manager, { product_id: a, from: day(10), to: day(12), closed: false })
    assert((await calendar(a)).nights.every(night => !night.available && night.sibling_closure === null))
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('removed homes keep reservations but not host blocks or delivery targets', async () => {
  const { runtime, db, env, queue, connected: a, local: b } = await boot()
  const channex = new FakeChannex(), realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    await db.prepare('UPDATE product_channel_mappings SET enabled = 1 WHERE product_id = ?').bind(b).run()
    await setStayUnit(db, env, manager, b, a)
    await setStayNights(db, env, manager, { product_id: a, from: day(15), to: day(17), closed: true })
    const spare = (await db.prepare('SELECT product_id FROM product_stay_configs WHERE product_id NOT IN (?, ?)').bind(a, b).first())!.product_id as string
    await db.prepare('UPDATE product_channel_mappings SET enabled = 0 WHERE product_id = ?').bind(spare).run()
    const otherStay = await createStay(db, env, manager, { product_id: spare, idempotency_key: 'move-blocked', check_in_date: day(15), check_out_date: day(17), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    const options = stayMoveOptionsQuery({ query: '?', params: [ORG] }, otherStay.id, { sql: 'c.product_id = ?', params: [b] })
    const [option] = (await db.prepare(options.query).bind(...options.params!).all()).results
    assert.equal(option!.taken_json, JSON.stringify([day(15), day(16)]))
    const stay = await createStay(db, env, manager, { product_id: a, idempotency_key: 'removed-unit', check_in_date: day(10), check_out_date: day(12), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    await queue.drain(env, 'stay.changed')
    const heldProbe = await createStay(db, env, manager, { product_id: spare, idempotency_key: 'move-held', check_in_date: day(10), check_out_date: day(12), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    const heldOptions = stayMoveOptionsQuery({ query: '?', params: [ORG] }, heldProbe.id, { sql: 'c.product_id = ?', params: [b] })
    assert.equal((await db.prepare(heldOptions.query).bind(...heldOptions.params!).all()).results[0]!.taken_json, JSON.stringify([day(10), day(11)]))
    await db.prepare('UPDATE products SET removed_at = ? WHERE id = ?').bind(new Date().toISOString(), a).run()
    const unitList = async () => {
      const plan = prepareStayHomeCores(null, true)
      return plan.read(await db.batch(plan.queries.map(query => { const viewed = withViewer(membershipByIdQuery(ORG, OWNER), query); return db.prepare(viewed.query).bind(...viewed.params ?? []) })))
    }
    assert((await unitList()).some(home => home.product_id === a && home.removed_at))
    mock.timers.setTime(Date.parse(`${day(12)}T01:00:00.000Z`))
    assert((await unitList()).some(home => home.product_id === a), 'UTC checkout day is still the previous local night')
    mock.timers.setTime(NOW + 13 * 86_400_000)
    assert(!(await unitList()).some(home => home.product_id === a), 'a removed home disappears after local checkout without cleanup')
    mock.timers.setTime(NOW)
    const nights = (await readHomeCalendar(db, manager, { productId: b, from: day(10), to: day(17) })).nights
    assert.equal(nights[0]!.available, false)
    assert.equal(nights[5]!.available, true)
    channex.take()
    await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z'").run()
    const pushed = await pushNights(db, env, manager, b, [[day(15), day(17)]], 'dates', true)
    assert.deepEqual(pushed, { state: 'pushed', detail: null })
    assert(channex.take().every(call => call.values.every(value => value.property_id === 'prop-3')))
    await db.prepare("UPDATE channel_night_pushes SET state = 'pending' WHERE product_id = ?").bind(a).run()
    assert.equal(await deliverPendingChannelNights(env, ORG, Date.now()), nextRoll())
    assert(channex.take().every(call => call.values.every(value => value.property_id !== 'prop-1')))
    assert.equal((await getStay(db, manager, stay.id)).status, 'confirmed')
    await db.prepare("UPDATE member SET role = 'member' WHERE id = 'm-owner'").run()
    await db.prepare("INSERT INTO listing_message_members (organization_id, listing_id, member_id, access) VALUES (?, ?, 'm-owner', 'operations')").bind(ORG, b).run()
    await assert.rejects(setStayUnit(db, env, { organizationId: ORG, actorId: OWNER, manage: false, userId: OWNER, role: 'member' }, b, null), (error: { status?: number }) => error.status === 403)
    await db.prepare("UPDATE member SET role = 'owner' WHERE id = 'm-owner'").run()
    await cancelStay(db, env, manager, stay.id, { version: stay.version })
    await queue.drain(env, 'stay.changed')
    assert((await readHomeCalendar(db, manager, { productId: b, from: day(10), to: day(17) })).nights.every(night => night.available))
    assert(!(await unitList()).some(home => home.product_id === a))
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('unit updates resolve real member access, refuse a single-home grant without writes, and require one time zone', async () => {
  const { runtime, db, env, connected: a, local: b } = await boot()
  const channex = new FakeChannex(), realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    await db.prepare("UPDATE member SET role = 'member' WHERE id = 'm-owner'").run()
    await db.prepare("INSERT INTO listing_message_members (organization_id, listing_id, member_id, access, created_at) VALUES (?, ?, 'm-owner', 'operations', ?)").bind(ORG, a, new Date().toISOString()).run()
    const before = JSON.stringify((await db.prepare('SELECT * FROM channel_night_pushes ORDER BY product_id, date').all()).results)
    await assert.rejects(updateProduct(db, { env, organizationId: ORG, productId: a, actor: { actorId: OWNER }, patch: { stay: { unit_with_product_id: b } } }), (error: { status?: number; statusCode?: number }) => (error.status ?? error.statusCode) === 403)
    await assert.rejects(updateStayHome(env, db, { organizationId: ORG, actorId: OWNER, manage: false, userId: OWNER, role: 'member' }, a, { unit_with_product_id: b }, 'en'), (error: { status?: number }) => error.status === 403)
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM product_stay_configs WHERE unit_id IS NOT NULL').first())!.count, 0)
    assert.equal(JSON.stringify((await db.prepare('SELECT * FROM channel_night_pushes ORDER BY product_id, date').all()).results), before)
    assert.deepEqual(channex.take(), [])
    await db.prepare("INSERT INTO listing_message_members (organization_id, listing_id, member_id, access) VALUES (?, ?, 'm-owner', 'operations')").bind(ORG, b).run()
    const member: StayAccess = { organizationId: ORG, actorId: OWNER, manage: false, userId: OWNER, role: 'member' }
    await updateStayHome(env, db, member, a, { unit_with_product_id: b }, 'en')
    assert.equal((await getProduct(db, ORG, a)).stay!.unit_id, (await getProduct(db, ORG, b)).stay!.unit_id)
    const joinedUnit = (await getProduct(db, ORG, a)).stay!.unit_id
    const joinedDelivery = JSON.stringify((await db.prepare('SELECT * FROM channel_night_pushes ORDER BY product_id, date').all()).results)
    await db.prepare("DELETE FROM listing_message_members WHERE listing_id = ? AND member_id = 'm-owner'").bind(b).run()
    await assert.rejects(updateStayHome(env, db, member, a, { unit_with_product_id: null }, 'en'), (error: { status?: number }) => error.status === 403)
    await assert.rejects(updateProduct(db, { env, organizationId: ORG, productId: a, actor: { actorId: OWNER }, patch: { stay: { unit_with_product_id: null } } }), (error: { status?: number }) => error.status === 403)
    assert.equal((await getProduct(db, ORG, a)).stay!.unit_id, joinedUnit)
    assert.equal(JSON.stringify((await db.prepare('SELECT * FROM channel_night_pushes ORDER BY product_id, date').all()).results), joinedDelivery)
    await db.prepare("INSERT INTO listing_message_members (organization_id, listing_id, member_id, access) VALUES (?, ?, 'm-owner', 'operations')").bind(ORG, b).run()
    await updateProduct(db, { env, organizationId: ORG, productId: a, actor: { actorId: OWNER }, patch: { stay: { unit_with_product_id: null } } })
    assert.equal((await getProduct(db, ORG, a)).stay!.unit_id, null)
    await db.prepare("UPDATE member SET role = 'owner' WHERE id = 'm-owner'").run()
    await db.prepare("INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at) VALUES ('other-zone', ?, 'other-zone', 'Other', 'active', 'Asia/Tokyo', ?, ?)").bind(ORG, new Date().toISOString(), new Date().toISOString()).run()
    await db.prepare("INSERT INTO product_locations (organization_id, product_id, location_id, created_by, updated_by) VALUES (?, ?, 'other-zone', 'owner-user', 'owner-user')").bind(ORG, b).run()
    await db.prepare("UPDATE product_stay_configs SET location_id = 'other-zone' WHERE product_id = ?").bind(b).run()
    await assert.rejects(setStayUnit(db, env, manager, a, b), (error: { status?: number; data?: { field?: string } }) => error.status === 422 && error.data?.field === 'unit_with_product_id')
    const location = await updateLocation(db as unknown as D1Database, ORG, 'other-zone', { timezone: TZ }, OWNER, env)
    assert.equal(location.status, 200)
    await setStayUnit(db, env, manager, a, b)
    assert.equal((await readStayHome(db, manager, a)).unit_id, (await readStayHome(db, manager, b)).unit_id)
    const refusedZone = await updateLocation(db as unknown as D1Database, ORG, 'other-zone', { timezone: 'Asia/Tokyo' }, OWNER, env)
    assert.equal(refusedZone.status, 422)
    assert.equal((await db.prepare("SELECT timezone FROM business_locations WHERE id = 'other-zone'").first())!.timezone, TZ)
    await createStay(db, env, manager, { product_id: b, idempotency_key: 'removed-zone', check_in_date: day(10), check_out_date: day(12), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    await db.prepare('UPDATE products SET removed_at = ? WHERE id = ?').bind(new Date().toISOString(), b).run()
    const retainedZone = await updateLocation(db as unknown as D1Database, ORG, 'site', { timezone: 'Asia/Tokyo' }, OWNER, env)
    assert.equal(retainedZone.status, 422, 'a removed member with an upcoming guest still shares the unit time zone')
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('opening a night of a unit opens it on every home, refuses only a sibling reservation, and leaves a home in no unit as before', async () => {
  const { runtime, db, env, queue, connected: a, local: b, unpriced: solo } = await boot()
  const channex = new FakeChannex(), realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    await db.prepare('UPDATE product_channel_mappings SET enabled = 1 WHERE product_id = ?').bind(b).run()
    // The home in no unit has no price, so it is not sent to a channel.
    await db.prepare('UPDATE product_channel_mappings SET enabled = 0 WHERE product_id = ?').bind(solo).run()
    await setStayUnit(db, env, manager, b, a)
    const clear = async () => { await db.prepare("UPDATE channel_sync_log SET created_at = '2000-01-01T00:00:00.000Z'").run(); channex.take() }
    const calendar = (productId: string, from = day(20), to = day(22)) => readHomeCalendar(db, manager, { productId, from, to })
    const sibling = String((await readStayHome(db, manager, b)).internal_name)
    const dashboard = { requireUnbooked: true, requireCurrentOrFuture: true } as const
    await setStayNights(db, env, manager, { product_id: a, from: day(20), to: day(22), closed: true })
    await setStayNights(db, env, manager, { product_id: b, from: day(20), to: day(22), closed: true })
    for (const id of [a, b]) assert((await calendar(id)).nights.every(night => !night.available))
    // A member who may change only one of the homes cannot open the unit's night, and nothing is written.
    await db.prepare("UPDATE member SET role = 'member' WHERE id = 'm-owner'").run()
    await db.prepare("INSERT INTO listing_message_members (organization_id, listing_id, member_id, access) VALUES (?, ?, 'm-owner', 'operations')").bind(ORG, a).run()
    const blocked = JSON.stringify((await db.prepare('SELECT * FROM product_nights WHERE product_id IN (?, ?) ORDER BY product_id, date').bind(a, b).all()).results)
    await assert.rejects(setStayNights(db, env, { organizationId: ORG, actorId: OWNER, manage: false, userId: OWNER, role: 'member' }, { product_id: a, from: day(20), to: day(22), closed: false }, dashboard),
      (error: { status?: number; message?: string }) => error.status === 403 && !String(error.message).includes(sibling))
    assert.equal(JSON.stringify((await db.prepare('SELECT * FROM product_nights WHERE product_id IN (?, ?) ORDER BY product_id, date').bind(a, b).all()).results), blocked)
    // With nothing closed on the other home, the same member opens nights on their own home as on a home in no unit.
    await setStayNights(db, env, { organizationId: ORG, actorId: OWNER, manage: false, userId: OWNER, role: 'member' }, { product_id: a, from: day(40), to: day(42), closed: false }, dashboard)
    await db.prepare("UPDATE member SET role = 'owner' WHERE id = 'm-owner'").run()
    await clear()
    await setStayNights(db, env, manager, { product_id: a, from: day(20), to: day(22), closed: false }, dashboard)
    for (const id of [a, b]) {
      const nights = (await calendar(id)).nights
      assert(nights.every(night => night.available && !night.closed && night.sibling_closure === null), `${id} opens with the unit`)
      for (const night of nights) {
        assert.equal(night.channel?.state, 'pushed')
        const sent = await sentToChannex(db, id, night.date)
        assert.equal(sent.availability, 1); assert.equal(sent.stop_sell, false)
      }
    }
    assert.deepEqual(new Set(channex.take().flatMap(call => call.values.map(value => value.property_id))), new Set(['prop-1', 'prop-3']), 'both channels hear the opened nights')
    // A night another home's reservation holds is still refused, naming that home, on the dashboard and for an assistant alike.
    const held = await createStay(db, env, manager, { product_id: b, idempotency_key: 'unit-held', check_in_date: day(24), check_out_date: day(26), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    await queue.drain(env, 'stay.changed')
    for (const options of [dashboard, undefined]) {
      await assert.rejects(setStayNights(db, env, manager, { product_id: a, from: day(24), to: day(26), closed: false }, options),
        (error: { status?: number; message?: string; data?: { code?: string } }) => error.status === 409 && error.data?.code === 'STAY_NIGHTS_UNAVAILABLE' && String(error.message).includes(sibling))
    }
    assert((await calendar(a, day(24), day(26))).nights.every(night => !night.available && night.sibling_closure?.booking_id === held.id))
    // A home in no unit behaves as it always has: an assistant may change the setting of its own booked nights; the dashboard leaves booked nights alone.
    const own = await createStay(db, env, manager, { product_id: solo, idempotency_key: 'solo-own', check_in_date: day(30), check_out_date: day(32), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    await queue.drain(env, 'stay.changed')
    await setStayNights(db, env, manager, { product_id: solo, from: day(29), to: day(33), closed: false })
    await setStayNights(db, env, manager, { product_id: solo, from: day(29), to: day(33), reset: true })
    await assert.rejects(setStayNights(db, env, manager, { product_id: solo, from: day(29), to: day(33), closed: false }, dashboard),
      (error: { status?: number; message?: string }) => error.status === 409 && !String(error.message).includes(sibling))
    assert((await calendar(solo, day(30), day(32))).nights.every(night => night.booking_id === own.id))
    // Pushes for a stay change queue only nights from today; a home in no unit queues no other home.
    await pushNights(db, env, manager, a, [[day(-3), day(2)]], 'dates', true)
    await pushNights(db, env, manager, solo, [[day(-3), day(2)]], 'dates', true)
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM channel_night_pushes WHERE date < ?').bind(day(0)).first())!.count, 0)

    await setStayUnit(db, env, manager, solo, b)
    await setStayNights(db, env, manager, { product_id: b, from: day(20), to: day(22), closed: true })
    const beforeDetach = await calendar(a)
    const unit = beforeDetach.home.unit_id
    assert(unit)
    assert.deepEqual(beforeDetach.nights.map(night => night.sibling_closure?.product_id), [b, b])

    // Detach A after the night edit reads its unit, while B and the third home still share B's block.
    let batches = 0
    const racing = new Proxy(db, { get(target, key) {
      if (key === 'batch') return async (...args: Parameters<typeof db.batch>) => {
        if (++batches === 2) await setStayUnit(db, env, manager, a, null)
        return target.batch(...args)
      }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    await assert.rejects(setStayNights(racing, env, manager, { product_id: a, from: day(20), to: day(22), closed: false }, dashboard),
      (error: { status?: number; data?: { code?: string } }) => error.status === 409 && error.data?.code === 'STAY_HOME_CHANGED')

    const [detached, blocker, peer] = await Promise.all([calendar(a), calendar(b), calendar(solo)])
    assert.deepEqual([detached.home.unit_id, blocker.home.unit_id, peer.home.unit_id], [null, unit, unit])
    assert.deepEqual(blocker.nights.map(night => [night.date, night.closed_on_home]), [[day(20), true], [day(21), true]])
    assert.deepEqual(peer.nights.map(night => [night.date, night.sibling_closure?.code, night.sibling_closure?.product_id]),
      [[day(20), 'blocked', b], [day(21), 'blocked', b]])
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('stay changes queue every other home of the unit in the batch that saves them', async () => {
  const { runtime, db, env, connected: a, local: b } = await boot()
  const realFetch = globalThis.fetch
  globalThis.fetch = new FakeChannex().fetch as typeof fetch
  try {
    await db.prepare('UPDATE product_channel_mappings SET enabled = 1 WHERE product_id = ?').bind(b).run()
    await setStayUnit(db, env, manager, b, a)
    await db.prepare("UPDATE channel_night_pushes SET state = 'pushed'").run()
    const pending = (productId: string) => db.prepare("SELECT date FROM channel_night_pushes WHERE product_id = ? AND state = 'pending' ORDER BY date").bind(productId).all().then(read => read.results.map(row => row.date))
    // No stay.changed consumer runs here: only the saving batch can have queued the other home.
    const stay = await createStay(db, env, manager, { product_id: a, idempotency_key: 'batch-unit', check_in_date: day(10), check_out_date: day(12), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    await db.prepare("UPDATE channel_night_pushes SET state = 'pushed'").run()
    const changed = await updateStay(db, env, manager, stay.id, { version: stay.version, check_in_date: day(11), check_out_date: day(13) }, 'en')
    assert.deepEqual(await pending(b), [day(10), day(11), day(12)])
    await db.prepare("UPDATE channel_night_pushes SET state = 'pushed'").run()
    const spare = (await db.prepare('SELECT product_id FROM product_stay_configs WHERE product_id NOT IN (?, ?)').bind(a, b).first())!.product_id as string
    await moveStay(db, env, manager, stay.id, { version: changed.version, product_id: spare }, 'en')
    assert.deepEqual(await pending(b), [day(11), day(12)])
    await db.prepare("UPDATE channel_night_pushes SET state = 'pushed'").run()
    const channel = await applyChannelBooking(db, env, ORG, a, { provider: 'channex', external_booking_id: 'early', channel_booking_id: 'early', channel: 'airbnb', revision_id: 'early-1', provider_updated_at: new Date().toISOString(), cancelled: false, check_in_date: day(-1), check_out_date: day(3), adults: 1, children: 0, infants: 0, guest_name: 'Guest', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 30000, currency: 'USD', imported: false })
    await db.prepare("UPDATE channel_night_pushes SET state = 'pushed'").run()
    await releaseStayNights(db, env, manager, channel.id, { version: channel.version, actual_check_out_date: day(0) })
    assert.deepEqual(await pending(b), [day(0), day(1), day(2)])
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('homes with reservations on the same nights cannot share availability, and a unit never keeps one home', async () => {
  const { runtime, db, env, queue, connected: a, local: b } = await boot()
  const realFetch = globalThis.fetch
  globalThis.fetch = new FakeChannex().fetch as typeof fetch
  try {
    // The home removed below has no channel of its own; the other home's channel hears its nights reopen.
    await db.prepare('DELETE FROM product_airbnb_listings WHERE product_id = ?').bind(b).run()
    await db.prepare('DELETE FROM product_channel_mappings WHERE product_id = ?').bind(b).run()
    const units = () => db.prepare('SELECT product_id, unit_id FROM product_stay_configs WHERE product_id IN (?, ?) ORDER BY product_id').bind(a, b).all().then(read => read.results.map(row => row.unit_id))
    const first = await createStay(db, env, manager, { product_id: a, idempotency_key: 'overlap-a', check_in_date: day(10), check_out_date: day(12), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    const second = await createStay(db, env, manager, { product_id: b, idempotency_key: 'overlap-b', check_in_date: day(11), check_out_date: day(14), adults: 1, guest_name: 'Guest', total_minor: 30000 })
    await queue.drain(env, 'stay.changed')
    const shown = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${day(11)}T00:00:00Z`))
    await assert.rejects(setStayUnit(db, env, manager, b, a), (error: { status?: number; message?: string; data?: { code?: string } }) => error.status === 409 && error.data?.code === 'STAY_UNIT_OVERLAP'
      && error.message === `Both homes have reservations on ${shown}. Move or cancel one before sharing availability.`)
    assert.deepEqual(await units(), [null, null])
    // A block does not refuse: it closes both homes once they share availability.
    await cancelStay(db, env, manager, second.id, { version: second.version })
    await queue.drain(env, 'stay.changed')
    await setStayNights(db, env, manager, { product_id: b, from: day(20), to: day(22), closed: true })
    await setStayUnit(db, env, manager, b, a)
    const unit = (await units())[0]
    assert(unit)
    assert.deepEqual(await units(), [unit, unit])
    // Leaving a unit of two leaves no unit of one.
    await setStayUnit(db, env, manager, b, null)
    assert.deepEqual(await units(), [null, null])
    await setStayUnit(db, env, manager, b, a)
    assert((await readHomeCalendar(db, manager, { productId: a, from: day(20), to: day(22) })).nights.every(night => !night.available && night.sibling_closure?.code === 'blocked'))
    // Removing a home of the unit queues the other home's channel in the same batch and leaves no unit behind.
    await db.prepare("UPDATE channel_night_pushes SET state = 'pushed'").run()
    assert.deepEqual(await deleteProduct(db, { organizationId: ORG, productId: b, env, actorId: OWNER }), { deleted: false })
    assert.deepEqual(await units(), [null, null])
    assert.deepEqual((await db.prepare("SELECT date FROM channel_night_pushes WHERE product_id = ? AND state = 'pending' AND date IN (?, ?) ORDER BY date").bind(a, day(20), day(21)).all()).results.map(row => row.date), [day(20), day(21)])
    assert((await readHomeCalendar(db, manager, { productId: a, from: day(20), to: day(22) })).nights.every(night => night.available))
    assert.equal((await getStay(db, manager, first.id)).status, 'confirmed')
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

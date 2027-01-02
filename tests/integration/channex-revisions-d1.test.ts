import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import { Miniflare } from 'miniflare'
import { bindDatabaseEvents } from '../../server/db/index.ts'
import { createProduct, getProduct } from '../../server/utils/product-management.ts'
import { setStayUnit, applyChannelBooking, cancelStay, createStay, getStay, readStayHome, releaseStayNights, setStayNights, updateStay } from '../../server/domain/stays.ts'
import { applyBookingRevision } from '../../server/integrations/channex/booking-revisions.ts'
import { recordChannelWebhook } from '../../server/integrations/channex/channel-observations.ts'
import { ChannexConnection } from '../../server/integrations/channex/channel-connection.ts'
import { startVrboSetup, vrboHomes } from '../../server/integrations/channex/hosted-channel.ts'
import { saveHomeChecklist } from '../../server/domain/home-checklists.ts'
import { getTask, taskViewer } from '../../server/domain/tasks.ts'
import { listAgenda } from '../../server/utils/dashboard-agenda.ts'
import { memberAccessPrincipal } from '../../server/utils/member-access.ts'
import { checklistRevision } from '../../shared/turnover-checklist.ts'
import { captureEvents } from './support/events.ts'
import { addLocalDays, formatCalendarRange, localDateAt } from '../../utils/timezone.ts'
import { paymentDestinationQuery, type PaymentDestinationRow } from '../../server/domain/payments/earnings.ts'
import { bookedDays } from '../../server/utils/earnings-screen.ts'
import { applySchema } from './support/schema.ts'

// Channex rolls its date at 02:00 in the home's timezone, and readback waits for 02:02 there;
// the tests run at midday in Denver, the homes' timezone, on a fixed day before the bookings they record.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-10T19:00:00.000Z') })

// Airbnb bookings landing as channel stays: acknowledged only after they
// land, idempotent across repeated and out-of-order deliveries, overbooked
// rather than refused when their nights are taken, and released on cancel.

const ORG = 'org'
const OWNER = 'owner-user'
const channexEnv = { CHANNEX_BASE_URL: 'https://channex.test/api/v1', CHANNEX_API_KEY: 'k', BETTER_AUTH_SECRET: 'stay-billing-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_no_provider_requests',
  NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-revision-reply', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' }

// A booking is its revisions: each carries the booking whole at its own time,
// and only that time tells a later state from an earlier one.
interface Booking { id: string; property_id: string; status: string; arrival: string; departure: string; amount: string; revision: string; code?: string; ota_name?: 'AirBNB' | 'VRBO'; imported?: boolean; customer?: { name?: string; surname?: string; mail?: string } }

class FakeChannex {
  /** Each revision as Channex serves it: the booking as the channel sent it, at that revision's time. */
  revisions = new Map<string, Record<string, unknown>>()
  acked: string[] = []
  beforeAck?: (revisionId: string) => Promise<void>
  /** Channex's revision reads by id answer 503. */
  failRevisions = false
  availability: Array<{ date_from: string; date_to: string; availability: number }> = []
  inventory = {
    '/availability': new Map<string, Record<string, Record<string, unknown>>>(),
    '/restrictions': new Map<string, Record<string, Record<string, unknown>>>(),
  }
  /** Runs once inside the next ARI call, while its delivery is under way. */
  during: (() => Promise<void>) | null = null

  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const method = (init.method ?? 'GET').toUpperCase()
    const path = url.pathname.replace('/api/v1', '')
    const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200 })
    if (method === 'POST' && (path === '/restrictions' || path === '/availability')) {
      const { values } = JSON.parse(String(init.body)) as {
        values: Array<{ property_id: string; room_type_id?: string; rate_plan_id?: string; date_from: string; date_to: string; availability?: number; stop_sell?: boolean } & Record<string, unknown>>
      }
      for (const { property_id, room_type_id, rate_plan_id, date_from, date_to, stop_sell, ...fields } of values) {
        const resourceId = path === '/availability' ? room_type_id : rate_plan_id
        assert.ok(resourceId)
        const inventory = this.inventory[path].get(property_id) ?? {}
        const dates = inventory[resourceId] ?? {}
        for (let day = date_from; day <= date_to; day = addLocalDays(day, 1)) {
          dates[day] = path === '/availability' ? fields.availability : {
            ...dates[day] as object, ...fields, ...(stop_sell === undefined ? {} : { stop_sell_manual: stop_sell }),
          }
        }
        inventory[resourceId] = dates
        this.inventory[path].set(property_id, inventory)
        if (path === '/availability') {
          assert.equal(typeof fields.availability, 'number')
          this.availability.push({ date_from, date_to, availability: fields.availability! })
        }
      }
      if (this.during) { const run = this.during; this.during = null; await run() }
      return json({ data: [{ id: crypto.randomUUID(), type: 'task' }], meta: { message: 'Success', warnings: [] } })
    }
    if (method === 'GET' && (path === '/availability' || path === '/restrictions')) {
      return json({ data: this.inventory[path].get(url.searchParams.get('filter[property_id]') ?? '') ?? {} })
    }
    let match = path.match(/^\/booking_revisions\/([^/]+)\/ack$/)
    if (method === 'POST' && match) {
      await this.beforeAck?.(match[1]!)
      this.acked.push(match[1]!)
      return json({ meta: { message: 'Success' } })
    }
    match = path.match(/^\/booking_revisions\/([^/]+)$/)
    if (method === 'GET' && match) {
      if (this.failRevisions) return new Response('upstream', { status: 503 })
      return json({ data: { id: match[1], type: 'booking_revision', attributes: this.revisions.get(match[1]!) } })
    }
    // Channex's certification refuses a booking read by id: nothing here answers one.
    return new Response(`unexpected ${method} ${path}`, { status: 404 })
  }

  /** A revision: the booking as the channel states it, revised at `at`. */
  revise(revision: string, booking: Booking, at: string) {
    this.revisions.set(revision, {
      booking_id: booking.id, property_id: booking.property_id, status: booking.status, ota_name: booking.ota_name ?? 'AirBNB', ota_reservation_code: booking.code ?? `HM${booking.id}`,
      inserted_at: at, arrival_date: booking.arrival, departure_date: booking.departure, amount: booking.amount, currency: 'USD',
      customer: booking.customer ?? { name: 'Lee', surname: 'Park', mail: 'lee@example.test', phone: null }, occupancy: { adults: 2, children: 1, infants: 0 }, rooms: [{ rate_plan_id: 'rate-plan' }],
      ...(booking.imported ? { meta: { is_imported: true } } : {}),
    })
  }

  /** A revision delivered after a later one of the same booking landed: its time is older, so it changes nothing. */
  superseded(revision: string, booking: Booking, at: string) {
    this.revise(revision, booking, at)
  }
}

async function boot(mapped = true) {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'channex-revisions-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'channex-revisions-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const queue = captureEvents()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), ...channexEnv, DB: db, EVENTS: queue.binding }
    bindDatabaseEvents(db, env)
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Org', 'org', 'org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', '2026-10-15T00:00:00.000Z', 'America/Denver')`).bind(ORG).run()
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Owner', 'o@example.test', 1, 0, 0)").bind(OWNER).run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-owner', ?, ?, 'owner', 0)").bind(ORG, OWNER).run()
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
      VALUES ('cabin-site', ?, 'cabin', 'Cabin', 'active', 'America/Denver', '2026-10-15T00:00:00.000Z', '2026-10-15T00:00:00.000Z')`).bind(ORG).run()
    const home = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Cabin', variants: [{ name: 'Cabin', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'cabin-site', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'm-owner' },
    } })
    if (mapped) {
      await db.prepare(`INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES (?, ?, 'channex', 'prop-1', 'room-1', 'rate-1', 'complete', 1)`).bind(ORG, home.id).run()
      await db.prepare(`INSERT INTO product_airbnb_listings (organization_id, product_id, listing_id, channel_id, import_stage, enabled)
      VALUES (?, ?, 'listing-1', 'chan-1', 'complete', 1)`).bind(ORG, home.id).run()
    }
    return { runtime, db, env, queue, productId: home.id }
  } catch (error) {
    await runtime.dispose()
    throw error
  }
}

const nights = async (db: D1Database, stayId: string) => (await db.prepare('SELECT date FROM stay_nights WHERE booking_id = ? ORDER BY date').bind(stayId).all<{ date: string }>()).results.map(row => row.date)

test('a channel booking lands, repeats and stale deliveries change nothing, an overlap is overbooked, a cancel frees its nights', { timeout: 120_000 }, async () => {
  const { runtime, db, env, queue, productId } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES (?, 'reservations_bookings', 1, 0, 0)").bind(OWNER).run()
    const booking: Booking = { id: 'bk-1', property_id: 'prop-1', status: 'new', arrival: '2027-01-10', departure: '2027-01-13', amount: '450.50', revision: '' }
    // A block the import brought stays a block when a booking made later covers it.
    await db.prepare("INSERT INTO product_nights (organization_id, product_id, date, closed, source, updated_by) VALUES (?, ?, '2027-01-11', 1, 'import', ?)").bind(ORG, productId, OWNER).run()
    channex.revise('rev-1', booking, '2026-10-15T01:00:00Z')
    const landed = await applyBookingRevision(db, env, 'rev-1')
    assert.equal(landed.status, 'acknowledged')
    assert.deepEqual(await db.prepare("SELECT closed FROM product_nights WHERE product_id = ? AND date = '2027-01-11'").bind(productId).first(), { closed: 1 })
    const stayId = (landed as { booking_id: string }).booking_id
    const stored = await db.prepare(`SELECT b.channel, b.owner, b.status, b.overbooked, b.total_minor, b.currency, json_extract(r.payload_json, '$.guest.name') AS guest_name,
      json_extract(r.payload_json, '$.guest.email') AS guest_email, b.adults, b.children, b.version, b.provider_updated_at
      FROM bookings b JOIN conversations r ON r.booking_id = b.id AND r.kind = 'booking' WHERE b.id = ?`).bind(stayId).first()
    assert.deepEqual(stored, { channel: 'airbnb', owner: 'channel', status: 'confirmed', overbooked: 0, total_minor: 45_050, currency: 'USD', guest_name: 'Lee Park', guest_email: 'lee@example.test', adults: 2, children: 1, version: 1, provider_updated_at: '2026-10-15T01:00:00Z' })
    assert.deepEqual(await nights(db, stayId), ['2027-01-10', '2027-01-11', '2027-01-12'])
    assert.deepEqual(channex.acked, ['rev-1'])
    assert.deepEqual(queue.pending.flatMap(item => item.body.type === 'stay.channel_revision' ? [item.body.revision_id] : []), ['rev-1'])

    // The same revision again, and an older one delivered late, change nothing but are acknowledged:
    // each reads the booking's current state, ordered by its current revision.
    await applyBookingRevision(db, env, 'rev-1')
    channex.superseded('rev-0', booking, '2026-10-15T00:30:00Z')
    await applyBookingRevision(db, env, 'rev-0')
    assert.deepEqual((await db.prepare('SELECT ends_at, version FROM bookings WHERE id = ?').bind(stayId).first()), { ends_at: '2027-01-13T17:00:00.000Z', version: 1 })
    assert.deepEqual(channex.acked, ['rev-1', 'rev-1', 'rev-0'])
    // A read that finished after a newer one landed is refused by its older revision time.
    const raced = await applyChannelBooking(db, env, ORG, productId, { provider: 'channex', external_booking_id: 'bk-1', channel_booking_id: null, channel: 'airbnb', revision_id: 'rev-0', provider_updated_at: '2026-10-15T00:30:00Z', cancelled: false, check_in_date: '2027-01-10', check_out_date: '2027-01-20', adults: 2, children: 0, infants: 0, guest_name: 'Lee', guest_surname: null, guest_email: null, guest_phone: null, total_minor: 1, currency: 'USD' })
    assert.deepEqual([raced.applied, raced.check_out_date], [false, '2027-01-13'])

    // A modification keeps the booking's creation time; its revision's later time lands it.
    channex.revise('rev-1b', { ...booking, status: 'modified', departure: '2027-01-14', customer: { name: 'Lee', surname: 'Park' } }, '2026-10-15T01:30:00Z')
    await applyBookingRevision(db, env, 'rev-1b')
    assert.deepEqual(await db.prepare('SELECT status, ends_at, version, provider_updated_at FROM bookings WHERE id = ?').bind(stayId).first(), { status: 'confirmed', ends_at: '2027-01-14T17:00:00.000Z', version: 2, provider_updated_at: '2026-10-15T01:30:00Z' })
    assert.deepEqual(await nights(db, stayId), ['2027-01-10', '2027-01-11', '2027-01-12', '2027-01-13'])
    const savedGuest = () => db.prepare("SELECT json_extract(payload_json, '$.guest.name') AS name, json_extract(payload_json, '$.guest.email') AS email FROM conversations WHERE organization_id = ? AND booking_id = ?").bind(ORG, stayId).first()
    assert.deepEqual(await savedGuest(), { name: 'Lee Park', email: 'lee@example.test' })

    // A host stay holds 2027-02-01..03; a channel booking over it keeps every night it sold, including the shared one.
    const host = await createStay(db, env, { organizationId: ORG, actorId: OWNER, manage: true }, { product_id: productId, idempotency_key: 'host-1', check_in_date: '2027-02-01', check_out_date: '2027-02-03', adults: 1, guest_name: 'Host guest', guest_email: 'host-guest@example.test', total_minor: 10_000 })
    assert.deepEqual(await nights(db, host.id), ['2027-02-01', '2027-02-02'])
    assert.deepEqual(channex.availability, [])
    await queue.drain(env, 'stay.changed')
    // The channel booking's nights are sent too: its first three, the fourth its modification added, then the host stay's.
    assert.deepEqual(channex.availability.map(entry => [entry.date_from, entry.date_to, entry.availability]), [['2027-01-10', '2027-01-12', 0], ['2027-01-13', '2027-01-13', 0], ['2027-02-01', '2027-02-02', 0]])
    channex.revise('rev-2', { ...booking, id: 'bk-2', arrival: '2027-02-02', departure: '2027-02-04' }, '2026-10-15T02:00:00Z')
    channex.beforeAck = async revisionId => {
      if (revisionId !== 'rev-2') return
      const delivery = await db.prepare(`SELECT d.status, d.email_json, c.id AS conversation_id, c.booking_id FROM guest_thread_deliveries d
        JOIN activity_entries a ON a.id = d.activity_entry_id
        JOIN conversations c ON c.organization_id = a.organization_id AND c.booking_id = json_extract(a.payload_json, '$.entityId') AND c.kind = 'booking'
        WHERE a.organization_id = ? AND a.dedupe_key LIKE '%:rev-2'
          AND json_extract(a.payload_json, '$.metadata.template') = 'channel_stay.overlap'
          AND d.channel = 'email'`).bind(ORG).all<{ status: string; email_json: string; conversation_id: string; booking_id: string }>()
      assert.deepEqual(delivery.results.map(row => ({ status: row.status })), [{ status: 'sent' }])
      const [ownerAlert] = delivery.results
      assert(JSON.parse(ownerAlert!.email_json).message.html.includes(
        `/dashboard/org/messages/${ownerAlert!.conversation_id}/reservation/${ownerAlert!.booking_id}?pane=beside"`))
    }
    const overlap = await applyBookingRevision(db, env, 'rev-2')
    assert.deepEqual([overlap.status, (overlap as { overbooked: boolean }).overbooked], ['acknowledged', true])
    assert.deepEqual(await nights(db, (overlap as { booking_id: string }).booking_id), ['2027-02-02', '2027-02-03'])
    await applyBookingRevision(db, env, 'rev-2')

    // Cancelling the first booking frees its nights; the stay is kept, cancelled.
    channex.revise('rev-3', { ...booking, status: 'cancelled', departure: '2027-01-14', customer: { mail: 'lee-corrected@example.test' } }, '2026-10-15T03:00:00Z')
    await applyBookingRevision(db, env, 'rev-3')
    assert.deepEqual(await db.prepare('SELECT status, version FROM bookings WHERE id = ?').bind(stayId).first(), { status: 'cancelled', version: 3 })
    assert.deepEqual(await savedGuest(), { name: 'Lee Park', email: 'lee-corrected@example.test' })
    assert.deepEqual(await nights(db, stayId), [])
    assert.ok((await db.prepare('SELECT cancelled_at FROM bookings WHERE id = ?').bind(stayId).first<{ cancelled_at: string | null }>())!.cancelled_at)
    // Channex does not reopen a cancelled booking's nights itself: the cancellation sends them open.
    channex.availability = []
    await queue.drain(env, 'stay.changed')
    assert.deepEqual(channex.availability.map(entry => [entry.date_from, entry.date_to, entry.availability]), [['2027-02-02', '2027-02-03', 0], ['2027-01-10', '2027-01-13', 1]])
    // A booking cancelled before either revision's nights were sent: Channex closed them and holds them closed,
    // while the last value it confirmed to us is open. They are still sent open.
    const brief: Booking = { ...booking, id: 'bk-brief', arrival: '2027-01-10', departure: '2027-01-12' }
    channex.revise('rev-brief', brief, '2026-10-15T03:10:00Z')
    await applyBookingRevision(db, env, 'rev-brief')
    channex.revise('rev-brief-cancel', { ...brief, status: 'cancelled' }, '2026-10-15T03:20:00Z')
    await applyBookingRevision(db, env, 'rev-brief-cancel')
    channex.availability = []
    await queue.drain(env, 'stay.changed')
    assert.deepEqual(channex.availability.map(entry => [entry.date_from, entry.date_to, entry.availability]), [['2027-01-10', '2027-01-11', 1]])
    // A delivery under way while a booking lands and cancels cannot put back the open value it read.
    const racing: Booking = { ...booking, id: 'bk-race', arrival: '2027-01-10', departure: '2027-01-12' }
    channex.revise('rev-race', racing, '2026-10-15T03:30:00Z')
    channex.revise('rev-race-cancel', { ...racing, status: 'cancelled' }, '2026-10-15T03:40:00Z')
    channex.during = async () => { await applyBookingRevision(db, env, 'rev-race'); await applyBookingRevision(db, env, 'rev-race-cancel') }
    await setStayNights(db, env, { organizationId: ORG, actorId: OWNER, manage: true }, { product_id: productId, from: '2027-01-10', to: '2027-01-12', min_stay_arrival: 2 })
    assert.equal(channex.during, null)
    channex.availability = []
    await queue.drain(env, 'stay.changed')
    assert.deepEqual(channex.availability.map(entry => [entry.date_from, entry.date_to, entry.availability]), [['2027-01-10', '2027-01-11', 1]])
    // A reservation loaded from before the import held the nights the import closed as its own: landing opens them.
    // A night Airbnb reported busy under it (a block of the host's) stays closed.
    await db.prepare("INSERT INTO product_nights (organization_id, product_id, date, closed, closed_for_reservation, source, updated_by) VALUES (?, ?, '2027-05-01', 1, 1, 'import', ?), (?, ?, '2027-05-02', 1, 0, 'import', ?)").bind(ORG, productId, OWNER, ORG, productId, OWNER).run()
    channex.revise('rev-loaded', { ...booking, id: 'bk-loaded', arrival: '2027-05-01', departure: '2027-05-03', imported: true }, '2026-10-15T03:50:00Z')
    const imported = await applyBookingRevision(db, env, 'rev-loaded')
    assert(imported.status === 'acknowledged')
    assert.equal(await db.prepare("SELECT json_extract(payload_json, '$.guest.email') AS email FROM conversations WHERE organization_id = ? AND booking_id = ?").bind(ORG, imported.booking_id).first('email'), 'lee@example.test')
    assert.deepEqual((await db.prepare("SELECT date, closed FROM product_nights WHERE product_id = ? AND date IN ('2027-05-01', '2027-05-02') ORDER BY date").bind(productId).all()).results, [{ date: '2027-05-01', closed: 0 }, { date: '2027-05-02', closed: 1 }])

    // The same reservation code arriving under a new Channex booking id updates its stay rather than making a second one.
    const coded: Booking = { ...booking, id: 'bk-code', code: 'HMCODE', arrival: '2027-03-10', departure: '2027-03-12' }
    channex.revise('rev-code', coded, '2026-10-15T04:00:00Z')
    const first = await applyBookingRevision(db, env, 'rev-code') as { booking_id: string }
    channex.revise('rev-code-moved', { ...coded, id: 'bk-code-moved' }, '2026-10-15T05:00:00Z')
    assert.deepEqual(await applyBookingRevision(db, env, 'rev-code-moved'), { status: 'acknowledged', booking_id: first.booking_id, overbooked: false })
    assert.deepEqual((await db.prepare("SELECT id, external_booking_id FROM bookings WHERE channel_booking_id = 'HMCODE'").all()).results, [{ id: first.booking_id, external_booking_id: 'bk-code-moved' }])

    await queue.drain(env, 'stay.changed')
    channex.availability = []
    const manager = { organizationId: ORG, actorId: OWNER, manage: true }
    await updateStay(db, env, manager, host.id, { version: host.version, private_notes: 'Called the guest' }, 'en')
    const updatedHost = await getStay(db, manager, host.id)
    assert.equal(updatedHost.private_notes, 'Called the guest')
    await cancelStay(db, env, manager, host.id, { version: updatedHost.version, actorRole: 'owner' })
    await queue.drain(env, 'stay.changed')
    assert.deepEqual(channex.availability.map(entry => [entry.date_from, entry.date_to, entry.availability]), [['2027-02-01', '2027-02-01', 1]])
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('the configured Channex account acknowledges only revisions landed on a connected home', async () => {
  const { runtime, db, env, productId } = await boot()
  const production = { ...env, CHANNEX_BASE_URL: 'https://app.channex.io/api/v1', CHANNEX_API_KEY: 'production-test-key' }
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    assert.equal(url.hostname, 'app.channex.io')
    assert.equal(new Headers(init?.headers).get('user-api-key'), 'production-test-key')
    return channex.fetch(input, init)
  }
  try {
    const booking: Booking = { id: 'connected-stay', property_id: 'prop-1', status: 'new', arrival: '2027-01-10', departure: '2027-01-13', amount: '450.50', revision: '' }
    channex.revise('unmapped', { ...booking, id: 'unmapped-stay', property_id: 'other-property' }, '2026-10-15T01:00:00Z')
    await assert.rejects(applyBookingRevision(db, production, 'unmapped', 'prop-1'), /does not match/)
    assert.deepEqual(channex.acked, [])
    assert.deepEqual(await applyBookingRevision(db, production, 'unmapped', 'other-property'), { status: 'not_acknowledged', reason: 'CHANNEL_PROPERTY_NOT_READY' })
    assert.deepEqual(channex.acked, [])
    channex.revise('mapped', booking, '2026-10-15T01:01:00Z')
    const result = await applyBookingRevision(db, production, 'mapped', 'prop-1')
    assert.equal(result.status, 'acknowledged')
    assert.deepEqual(channex.acked, ['mapped'])
    const stored = await db.prepare("SELECT external_booking_id FROM bookings WHERE external_booking_id IN ('connected-stay', 'unmapped-stay')").all()
    assert.deepEqual(stored.results, [{ external_booking_id: 'connected-stay' }])

    // On reconnection the provider can announce a cancellation while the local listing is still activating.
    await db.batch([
      db.prepare("INSERT INTO channex_connections (id, organization_id, channel_id, status, connected_at) VALUES ('connection', ?, 'chan-1', 'connected', '2026-10-15T01:00:00.000Z')").bind(ORG),
      db.prepare("UPDATE product_airbnb_listings SET import_stage = 'activate', enabled = 0 WHERE product_id = ?").bind(productId),
      db.prepare("UPDATE product_channel_mappings SET enabled = 0 WHERE product_id = ?").bind(productId),
    ])
    channex.revise('cancellation', { ...booking, status: 'cancelled' }, '2026-10-15T01:02:00Z')
    assert.deepEqual(await applyBookingRevision(db, production, 'cancellation', 'prop-1'), { status: 'not_acknowledged', reason: 'CHANNEL_PROPERTY_NOT_READY' })
    assert.deepEqual(channex.acked, ['mapped'])
    assert.equal((await getStay(db, { organizationId: ORG, actorId: OWNER, manage: true }, result.booking_id)).status, 'confirmed')

    await db.batch([
      db.prepare("UPDATE product_airbnb_listings SET import_stage = 'reservations', enabled = 1 WHERE product_id = ?").bind(productId),
      db.prepare("UPDATE product_channel_mappings SET enabled = 1 WHERE product_id = ?").bind(productId),
    ])
    assert.deepEqual(await applyBookingRevision(db, production, 'cancellation', 'prop-1'), { status: 'acknowledged', booking_id: result.booking_id, overbooked: false })
    assert.equal((await getStay(db, { organizationId: ORG, actorId: OWNER, manage: true }, result.booking_id)).status, 'cancelled')
    assert.deepEqual(await nights(db, result.booking_id), [])
    assert.deepEqual(channex.acked, ['mapped', 'cancellation'])
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('Vrbo hosts open only the selected mapped property and bookings use the shared Channex availability path', { timeout: 120_000 }, async () => {
  const { runtime, db, env, queue, productId } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  let tokenRequests = 0
  let active = false
  let propertyIds = ['prop-1']
  let channelReads = 0
  const vrboChannel = () => ({ id: 'vrbo-channel', type: 'channel', attributes: {
    channel: 'VRBO', settings: {}, properties: propertyIds, is_active: active,
    rate_plans: [{ id: 'vrbo-rate-mapping', rate_plan_id: 'rate-1' }],
  } })
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.pathname === '/api/v1/auth/one_time_token') {
      tokenRequests += 1
      assert.equal(init.method, 'POST')
      assert.deepEqual(JSON.parse(String(init.body)), { one_time_token: { property_id: 'prop-1', username: 'Owner' } })
      return Response.json({ data: { token: 'channex-test-token' } })
    }
    if (url.pathname === '/api/v1/channels') {
      assert.equal(url.searchParams.get('filter[property_id]'), 'prop-1')
      assert.equal(url.searchParams.get('filter[channel]'), 'VRBO')
      channelReads += 1
      return Response.json({ data: [vrboChannel()], meta: { total: 1 } })
    }
    if (url.pathname === '/api/v1/channels/vrbo-channel') {
      channelReads += 1
      return Response.json({ data: vrboChannel() })
    }
    return await channex.fetch(input, init)
  }) as typeof fetch
  try {
    await assert.rejects(startVrboSetup(db, env, ORG, 'unmapped-home', OWNER, 'Owner'), { data: { code: 'PRODUCT_NOT_FOUND' } })
    assert.equal(tokenRequests, 0)
    const started = await startVrboSetup(db, env, ORG, productId, OWNER, 'Owner')
    assert.ok('url' in started)
    const setup = new URL(started.url)
    assert.equal(setup.origin + setup.pathname, 'https://channex.test/auth/exchange')
    assert.equal(setup.searchParams.get('oauth_session_key'), 'channex-test-token')
    assert.equal(setup.searchParams.get('channels'), 'VRB')
    assert.equal(setup.searchParams.get('property_id'), 'prop-1')
    const connection = new ChannexConnection(db, env, ORG, OWNER)
    assert.equal(await connection.finishHostedProperty(productId, 'VRBO'), false)
    active = true
    assert.deepEqual(await vrboHomes(db, ORG), [{ product_id: productId, name: 'Cabin', image: null, status: 'needs_review' }])
    assert.equal(channelReads, 1)
    assert.deepEqual(await recordChannelWebhook(env, 'prop-1', { channel_id: 'vrbo-channel' }), { status: 'recorded' })
    assert.deepEqual(await vrboHomes(db, ORG), [{ product_id: productId, name: 'Cabin', image: null, status: 'connected' }])
    assert.equal(channelReads, 2)
    channex.revise('vrbo-revision', {
      id: 'vrbo-booking', property_id: 'prop-1', ota_name: 'VRBO', status: 'new',
      arrival: '2027-01-10', departure: '2027-01-13', amount: '450.50', revision: 'vrbo-revision',
    }, '2026-10-15T01:00:00Z')
    const result = await applyBookingRevision(db, env, 'vrbo-revision')
    assert.equal(result.status, 'acknowledged')
    assert.deepEqual(channex.acked, ['vrbo-revision'])
    const stored = await db.prepare('SELECT channel, status FROM bookings WHERE external_booking_id = ?').bind('vrbo-booking').first()
    assert.deepEqual(stored, { channel: 'vrbo', status: 'confirmed' })
    assert.deepEqual(await nights(db, result.booking_id), ['2027-01-10', '2027-01-11', '2027-01-12'])
    await createStay(db, env, { organizationId: ORG, actorId: OWNER, manage: true }, {
      product_id: productId, idempotency_key: 'vrbo-property-host-stay', check_in_date: '2027-02-01',
      check_out_date: '2027-02-03', adults: 1, guest_name: 'Host guest', guest_email: 'host-guest@example.test', total_minor: 10_000,
    })
    await queue.drain(env, 'stay.changed')
    assert.deepEqual(channex.availability.map(value => [value.date_from, value.date_to, value.availability]), [['2027-01-10', '2027-01-12', 0], ['2027-02-01', '2027-02-02', 0]])
    propertyIds = ['different-property']
    assert.deepEqual(await recordChannelWebhook(env, 'prop-1', { channel_id: 'vrbo-channel' }), { status: 'recorded' })
    assert.deepEqual(await vrboHomes(db, ORG), [{ product_id: productId, name: 'Cabin', image: null, status: 'not_connected' }])
    assert.equal(channelReads, 3)
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('a standalone home provisions one Channex inventory and opens Vrbo only after calendar readback', { timeout: 120_000 }, async () => {
  const { runtime, db, env, productId } = await boot(false)
  env.CHANNEX_BASE_URL = 'https://app.channex.io/api/v1'
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  const created: string[] = []
  const inventory = { availability: {} as Record<string, unknown>, restrictions: {} as Record<string, unknown> }
  let confirmInventory = false
  let channelActive = false
  function land(values: Record<string, unknown>[], dates: Record<string, unknown>, read: (row: Record<string, unknown>) => unknown) {
    for (const row of values) {
      const from = new Date(String(row.date_from))
      const through = new Date(String(row.date_to))
      for (const day = from; day <= through; day.setUTCDate(day.getUTCDate() + 1)) {
        dates[day.toISOString().slice(0, 10)] = read(row)
      }
    }
  }
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    assert.equal(url.hostname, 'app.channex.io')
    assert.equal(new Headers(init.headers).get('user-api-key'), env.CHANNEX_API_KEY)
    const path = url.pathname.replace('/api/v1', '')
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    if (method === 'POST') {
      const resource = {
        '/groups': ['group', 'group-1'],
        '/properties': ['property', 'standalone-property'],
        '/room_types': ['room_type', 'standalone-room'],
        '/rate_plans': ['rate_plan', 'standalone-rate'],
      }[path]
      if (resource) {
        const [type, id] = resource
        assert.ok(type && id)
        created.push(path)
        if (type === 'property') assert.equal(body.property.group_id, 'group-1')
        return Response.json({ data: { id, type, attributes: body[type] } })
      }
      if (path === '/availability') land(body.values, inventory.availability, row => row.availability)
      if (path === '/restrictions') land(body.values, inventory.restrictions, row => row)
      if (path === '/auth/one_time_token') {
        assert.ok(confirmInventory)
        assert.equal(body.one_time_token.property_id, 'standalone-property')
        return Response.json({ data: { token: 'test-token' } })
      }
    }
    if (method === 'GET' && ['/groups', '/properties', '/room_types', '/rate_plans/options'].includes(path)) {
      return Response.json({ data: [], meta: { total: 0 } })
    }
    if (method === 'GET' && path === '/groups/group-1' && created.includes('/groups')) return Response.json({ data: { id: 'group-1', type: 'group', attributes: {} } })
    if (method === 'GET' && path === '/channels') {
      return Response.json({ data: channelActive ? [{ id: 'vrbo-standalone', type: 'channel', attributes: {
        channel: 'VRBO', settings: {}, is_active: true, properties: ['standalone-property'],
        rate_plans: [{ id: 'vrbo-rate-mapping', rate_plan_id: 'standalone-rate' }],
      } }] : [], meta: { total: Number(channelActive) } })
    }
    if (path === '/properties/standalone-property') {
      return Response.json({ data: { id: 'standalone-property', type: 'property', attributes: { settings: { min_stay_type: 'arrival' } } } })
    }
    if (path === '/rate_plans/standalone-rate') {
      return Response.json({ data: { id: 'standalone-rate', type: 'rate_plan', attributes: { min_stay_arrival: 1, options: [{ is_primary: true, occupancy: 4, rate: '150.00' }] } } })
    }
    if (method === 'GET' && path === '/availability') {
      const values = confirmInventory ? inventory.availability : Object.fromEntries(Object.keys(inventory.availability).map(day => [day, 0]))
      return Response.json({ data: { 'standalone-room': values } })
    }
    if (method === 'GET' && path === '/restrictions') return Response.json({ data: { 'standalone-rate': Object.fromEntries(Object.entries(inventory.restrictions).map(([day, rule]) => [day, { ...rule as Record<string, unknown>, stop_sell: (rule as { stop_sell: boolean }).stop_sell || inventory.availability[day] === 0, stop_sell_manual: (rule as { stop_sell: boolean }).stop_sell }])) } })
    return await channex.fetch(input, init)
  }) as typeof fetch
  try {
    assert.deepEqual(await vrboHomes(db, ORG), [{ product_id: productId, name: 'Cabin', image: null, status: 'not_connected' }])
    assert.deepEqual(await startVrboSetup(db, env, ORG, productId, OWNER, 'Owner'), { preparing: true })
    confirmInventory = true
    const ready = await startVrboSetup(db, env, ORG, productId, OWNER, 'Owner')
    assert.ok('url' in ready)
    assert.equal(new URL(ready.url).origin, 'https://app.channex.io')
    assert.equal(new URL(ready.url).searchParams.get('property_id'), 'standalone-property')
    assert.deepEqual(created, ['/groups', '/properties', '/room_types', '/rate_plans'])
    assert.deepEqual(await db.prepare('SELECT NULL AS listing_id, NULL AS channel_id, property_id, import_stage, enabled FROM product_channel_mappings WHERE product_id = ?').bind(productId).first(), {
      listing_id: null, channel_id: null, property_id: 'standalone-property', import_stage: 'complete', enabled: 0,
    })
    assert.ok(Object.keys(inventory.availability).length > 300)
    // Opening Vrbo's setup connects nothing: until Channex reports a channel on the property, the home has no Vrbo row.
    const channelsOf = async () => (await getProduct(db, ORG, productId)).stay?.listing_status?.channels.map(row => row.channel)
    assert.deepEqual(await channelsOf(), ['website'])
    const connection = new ChannexConnection(db, env, ORG, OWNER)
    await connection.finishHostedProperty(productId)
    assert.deepEqual(await channelsOf(), ['website'])
    assert.equal(await db.prepare('SELECT enabled FROM product_channel_mappings WHERE product_id = ?').bind(productId).first('enabled'), 0)
    channelActive = true
    channex.revise('standalone-revision', {
      id: 'standalone-stay', property_id: 'standalone-property', ota_name: 'VRBO', status: 'new',
      arrival: '2027-01-10', departure: '2027-01-13', amount: '450.50', revision: 'standalone-revision',
    }, '2026-10-15T01:00:00Z')
    const revision = await applyBookingRevision(db, env, 'standalone-revision')
    assert.equal(revision.status, 'acknowledged')
    assert.equal(await db.prepare('SELECT enabled FROM product_channel_mappings WHERE product_id = ?').bind(productId).first('enabled'), 1)
    assert.deepEqual(await nights(db, revision.booking_id), ['2027-01-10', '2027-01-11', '2027-01-12'])
    channelActive = false
    await connection.finishHostedProperty(productId)
    assert.equal(await db.prepare('SELECT enabled FROM product_channel_mappings WHERE product_id = ?').bind(productId).first('enabled'), 0)
    const reopened = await startVrboSetup(db, env, ORG, productId, OWNER, 'Owner')
    assert.ok('url' in reopened)
    assert.deepEqual(created, ['/groups', '/properties', '/room_types', '/rate_plans'])
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('early Airbnb checkout releases room availability and keeps the provider stay through a later revision', { timeout: 120_000 }, async () => {
  const { runtime, db, env, queue } = await boot()
  const channex = new FakeChannex()
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const today = localDateAt(new Date(), 'America/Denver')
    const arrival = addLocalDays(today, -2)
    const departure = addLocalDays(today, 2)
    const booking: Booking = { id: 'bk-release', property_id: 'prop-1', status: 'new', arrival, departure, amount: '600.00', revision: 'release-first' }
    channex.revise('release-first', booking, '2026-10-15T01:00:00Z')
    const landed = await applyBookingRevision(db, env, 'release-first')
    assert.equal(landed.status, 'acknowledged')
    if (landed.status !== 'acknowledged') throw new Error('Airbnb revision must be acknowledged')
    await queue.drain(env, 'stay.changed')
    assert.ok(channex.availability.some(entry => entry.date_from === today && entry.date_to === addLocalDays(today, 1) && entry.availability === 0))
    const access = { organizationId: ORG, actorId: OWNER, manage: true } as const
    await releaseStayNights(db, env, access, landed.booking_id, { version: 1, actual_check_out_date: today })
    await queue.drain(env, 'stay.changed')
    const saved = await getStay(db, access, landed.booking_id)
    assert.deepEqual([saved.check_out_date, saved.actual_check_out_date, saved.status, saved.total_minor], [departure, today, 'confirmed', 60_000])
    // What a payment for it was for ends on the day the guest left.
    await db.prepare(`INSERT INTO payments (id, organization_id, stripe_account_id, livemode, subject_type, subject_id, currency, amount, captured_amount, price_snapshot_json, created_at, updated_at)
      VALUES ('released', ?, 'acct_seller', 0, 'booking', ?, 'USD', 5000, 5000, '{"title":"Pet fee"}', ?, ?)`).bind(ORG, landed.booking_id, saved.created_at, saved.created_at).run()
    const paidFor = paymentDestinationQuery(ORG, 'released')
    assert.equal(bookedDays((await db.prepare(paidFor.query).bind(...paidFor.params!).first<PaymentDestinationRow>())!, 'en'), formatCalendarRange(arrival, today, 'en'))
    assert.deepEqual(await nights(db, landed.booking_id), [arrival, addLocalDays(today, -1)])
    assert.ok(channex.availability.some(entry => entry.date_from === today && entry.date_to === addLocalDays(today, 1) && entry.availability === 1))
    channex.revise('release-modified', { ...booking, status: 'modified', amount: '610.00' }, '2026-10-15T01:01:00Z')
    await applyBookingRevision(db, env, 'release-modified')
    assert.deepEqual(await nights(db, landed.booking_id), [arrival, addLocalDays(today, -1)])
    const revised = await getStay(db, access, landed.booking_id)
    assert.deepEqual([revised.actual_check_out_date, revised.check_out_date, revised.total_minor], [today, departure, 61_000])
    // The agenda has the guest leaving on the day they left, and no longer hosted after it.
    const membership = { organizationId: ORG, userId: OWNER, memberId: 'm-owner', role: 'owner' } as never
    const agenda = await listAgenda(db, { organizationId: ORG }, { from: today, to: departure, kinds: ['stay'], principal: { env, membership }, organizationSlug: ORG, currentStaysAt: new Date() })
    assert.deepEqual(agenda.items.map(item => [item.booking_id, item.stay_moment, item.day_key]), [[landed.booking_id, 'departure', today]])

    await createStay(db, env, access, { product_id: saved.product_id, idempotency_key: 'same-day-after-early-checkout',
      check_in_date: today, check_out_date: addLocalDays(today, 1), adults: 3, guest_name: 'New guest', total_minor: 15_000 })
    await saveHomeChecklist(db, env, access, saved.product_id, { expected_revision: checklistRevision([]),
      items: [{ title: 'Bath towels', type: 'count', minimum: 1, per_guest: true, baseline: 2, photo_required: false }] })
    const turnover = await db.prepare('SELECT id FROM tasks WHERE organization_id = ? AND dedupe_key = ?')
      .bind(ORG, `turnover:${saved.id}`).first<string>('id')
    assert.ok(turnover, 'early checkout has a turnover task')
    const viewer = await taskViewer(memberAccessPrincipal({ organizationId: ORG, userId: OWNER, memberId: 'm-owner', role: 'owner' } as never, { env }))
    const { checklist } = await getTask(db, viewer, turnover)
    assert.deepEqual(checklist?.arrival, { guests: 3, check_in_date: today })
    assert.equal(checklist?.items[0]?.required, 3)
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

test('shared homes update both properties and refuse a conflicting rejoin', async () => {
  const { runtime, db, env, queue, productId: a } = await boot()
  const channex = new FakeChannex()
  const firstProperty = 'prop-1'
  const secondProperty = 'prop-2'
  const manager = { organizationId: ORG, actorId: OWNER, manage: true } as const
  const realFetch = globalThis.fetch
  globalThis.fetch = channex.fetch as typeof fetch
  try {
    const b = (await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Other home', variants: [{ name: 'Night', prices: [{ unit_amount: 12000, currency: 'USD' }] }],
      stay: { location_id: 'cabin-site', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'm-owner' },
    } })).id
    await db.prepare("INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled) VALUES (?, ?, 'channex', ?, 'room-2', 'rate-2', 'complete', 1)").bind(ORG, b, secondProperty).run()
    await setStayUnit(db, env, manager, b, a)
    const today = localDateAt(new Date(), 'America/Denver')
    const [arrival, middle, departure] = [10, 11, 12].map(offset => addLocalDays(today, offset)) as [string, string, string]
    await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES (?, 'reservations_bookings', 1, 0, 0)").bind(OWNER).run()
    const booking: Booking = { id: 'unit-first', property_id: firstProperty, status: 'new', arrival, departure, amount: '300.00', revision: 'unit-revision-first', customer: { name: 'First guest' } }
    const at = Date.now()
    channex.revise('unit-revision-first', booking, new Date(at).toISOString())
    channex.revise('unit-revision-later', { ...booking, id: 'unit-later', property_id: secondProperty, revision: 'unit-revision-later', customer: { name: 'Later guest' } }, new Date(at + 1000).toISOString())

    const first = await applyBookingRevision(db, env, 'unit-revision-first', firstProperty)
    await queue.drain(env, 'stay.changed')
    assert.equal(channex.inventory['/availability'].get(firstProperty)?.['room-1']?.[arrival], 0)
    assert.equal(channex.inventory['/availability'].get(secondProperty)?.['room-2']?.[arrival], 0)
    assert.equal(channex.inventory['/restrictions'].get(secondProperty)?.['rate-2']?.[arrival]?.stop_sell_manual, false)
    const later = await applyBookingRevision(db, env, 'unit-revision-later', secondProperty)
    await queue.drain(env, 'stay.changed')
    assert.equal(first.status, 'acknowledged')
    assert.equal(later.status, 'acknowledged')
    assert.deepEqual(channex.acked, ['unit-revision-first', 'unit-revision-later'])
    assert('booking_id' in first && 'booking_id' in later)
    assert.equal((await getStay(db, manager, first.booking_id)).overbooked, false)
    assert.equal((await getStay(db, manager, later.booking_id)).overbooked, true)
    assert.deepEqual(await nights(db, first.booking_id), [arrival, middle])
    assert.deepEqual(await nights(db, later.booking_id), [arrival, middle])
    assert.deepEqual((await db.prepare("SELECT d.status FROM guest_thread_deliveries d JOIN activity_entries a ON a.id = d.activity_entry_id WHERE a.organization_id = ? AND a.dedupe_key LIKE '%:unit-revision-later' AND json_extract(a.payload_json, '$.metadata.template') = 'channel_stay.overlap' AND d.channel = 'email'").bind(ORG).all()).results, [{ status: 'sent' }])

    await setStayUnit(db, env, manager, b, null)
    const outbox = () => db.prepare('SELECT * FROM channel_night_pushes ORDER BY product_id, date').all().then(result => result.results)
    const before = await outbox()
    await assert.rejects(setStayUnit(db, env, manager, b, a), (error: { status?: number; data?: { code?: string } }) => error.status === 409 && error.data?.code === 'STAY_UNIT_OVERLAP')
    assert.deepEqual(await outbox(), before)
    assert.equal((await readStayHome(db, manager, a)).unit_id, null)
    assert.equal((await readStayHome(db, manager, b)).unit_id, null)
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

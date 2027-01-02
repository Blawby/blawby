import assert from 'node:assert/strict'
import test from 'node:test'
import { captureEvents } from './support/events.ts'
import { hashPassword } from 'better-auth/crypto'
import { Miniflare } from 'miniflare'
import { createProduct } from '../../server/utils/product-management.ts'
import { listStayHomes, updateStayHome, type StayAccess } from '../../server/domain/stays.ts'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import { prepareOrganizationMembersData } from '../../server/utils/dashboard-members.ts'
import { bound, executeBatch } from '../../server/db/index.ts'
import { readHomeTeam } from '../../server/domain/home-cleaning.ts'
import { applySchema } from './support/schema.ts'

// Whoever leaves a business — removed by an owner, leaving on their own, or
// deleting their account — stops being responsible for its homes, hands the
// experiences they host and their upcoming bookings on, is no longer in any home's cleaning order, and open apps are told access changed. Each path runs through
// Better Auth's own HTTP handler, the way the dashboard and the app call it.

const BASE = 'https://departure-proof.example'
const PASSWORD = 'DepartureProof123!'
const ORG = 'org'
const PEOPLE = ['owner', 'removed', 'leaver', 'deleter'] as const

test('every way a member leaves clears their homes and cleaning orders, hands on their experiences and tours, and publishes access.changed', { timeout: 120_000 }, async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'departure-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: `export class Hub {
      constructor(state, env) { this.env = env }
      async fetch(request) {
        const event = await request.json()
        if (event.type === 'access.changed') {
          const cache = this.env.ORGANIZATION_CACHE
          if (await cache.get('refuse-access-changed')) return new Response(null, { status: 503 })
          await cache.put('access-changed:count', String(Number(await cache.get('access-changed:count') ?? '0') + 1))
        }
        return new Response(null, { status: 204 })
      }
    } export default { fetch() { return new Response("ok") } }` } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'departure-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const cache = await runtime.getKVNamespace('ORGANIZATION_CACHE')
    const events = captureEvents()
    const deferred: Promise<unknown>[] = []
    const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: events.binding, MEDIA_BASE_URL: 'https://media.example.test', BETTER_AUTH_SECRET: 'departure-proof-secret-long-enough', BETTER_AUTH_URL: BASE,
      waitUntil: (promise: Promise<unknown>) => { deferred.push(promise.then(value => value, error => error)) },
      NUXT_PUBLIC_PLATFORM_DOMAIN: BASE, STRIPE_SECRET_KEY: 'sk_test_departure_no_provider_requests', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } as CloudflareEnv
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Departures', 'departures', 'departures', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', '2026-10-15T00:00:00.000Z', 'America/Denver')`).bind(ORG).run()
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-en', ?, 'en', 1, 'published')").bind(ORG).run()
    for (const person of PEOPLE) {
      await db.prepare('INSERT INTO user (id, name, email, "emailVerified", createdAt, updatedAt) VALUES (?, ?, ?, 1, 0, 0)').bind(person, person, `${person}@departure-proof.example`).run()
      await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, 0, 0)")
        .bind(`account-${person}`, person, person, await hashPassword(PASSWORD)).run()
      await db.prepare('INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, 0)').bind(`m-${person}`, ORG, person, person === 'owner' ? 'owner' : 'member,cleaner').run()
    }

    const auth = createAuth(env)
    const post = (path: string, token: string | null, body: unknown) => auth.handler(new Request(`${BASE}/api/auth${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...token ? { authorization: `Bearer ${token}` } : {} }, body: JSON.stringify(body),
    }))
    const tokens: Record<string, string> = {}
    for (const person of PEOPLE) {
      const signedIn = await post('/sign-in/email', null, { email: `${person}@departure-proof.example`, password: PASSWORD })
      assert.equal(signedIn.status, 200, await signedIn.clone().text())
      tokens[person] = signedIn.headers.get('set-auth-token')!
      assert.ok(tokens[person])
    }

    // Each departing member looks after one home and its location's experience, through
    // the same writes the dashboard makes.
    const manager: StayAccess = { organizationId: ORG, actorId: 'owner', manage: true }
    const homes: Record<string, string> = {}
    const experiences: Record<string, string> = {}
    for (const person of PEOPLE.slice(1)) {
      await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'active', 'America/Denver', '2026-10-15T00:00:00.000Z', '2026-10-15T00:00:00.000Z')`).bind(`site-${person}`, ORG, `site-${person}`, `Site ${person}`).run()
      const home = await createProduct(db, { env, organizationId: ORG, actor: { actorId: 'owner' }, product: {
        kind: 'stay', name: `Home ${person}`, variants: [{ name: `Home ${person}`, prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
        stay: { location_id: `site-${person}`, check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'm-owner' },
      } })
      homes[person] = home.id
      await updateStayHome(env, db, manager, home.id, { assigned_member_id: `m-${person}` })
      // They clean it too: the cleaner role with task access on its team.
      await db.prepare("INSERT INTO listing_message_members (organization_id, listing_id, member_id, access, cleaning_order) VALUES (?, ?, ?, 'tasks', 0)").bind(ORG, home.id, `m-${person}`).run()
      // The site's experience, hosted by this person under their published profile.
      await db.prepare(`INSERT INTO member_scheduling (member_id, organization_id, timezone, weekly_json, time_off_json, public_name, public_approved, updated_at, updated_by)
        VALUES (?, ?, 'America/Denver', '[]', '[]', ?, 1, '2026-10-15T00:00:00.000Z', 'owner')`).bind(`m-${person}`, ORG, `Host ${person}`).run()
      experiences[person] = (await createProduct(db, { env, organizationId: ORG, actor: { actorId: 'owner' }, idempotencyKey: `tour-${person}`, product: {
        kind: 'experience', name: `Tour ${person}`, variants: [{ name: 'Guest', prices: [{ unit_amount: 4_000, currency: 'USD', type: 'one_time' }] }],
      }, booking: { env, data: { location_id: `site-${person}`, duration_minutes: 90, default_capacity: 20, confirmation_mode: 'instant', scheduling_mode: 'business', assigned_member_id: `m-${person}`, weekly_slots: [{ weekday: 6, start_time: '10:00' }] } } })).id
    }
    const activated = await post('/organization/set-active', tokens.owner!, { organizationId: ORG })
    assert.equal(activated.status, 200, await activated.clone().text())

    const homeAssignee = async (person: string) => (await listStayHomes(db, manager)).find(home => home.product_id === homes[person])?.assigned_member_id
    const experienceAssignee = async (person: string) => db.prepare('SELECT assigned_member_id FROM product_booking_configs WHERE organization_id = ? AND product_id = ?').bind(ORG, experiences[person]).first<{ assigned_member_id: string | null }>()
    const removals = async (person: string) => db.prepare("SELECT COUNT(*) AS n FROM activity_entries WHERE organization_id = ? AND event_name = 'member.removed' AND json_extract(payload_json, '$.metadata.userId') = ?").bind(ORG, person).first('n')
    const accessChanges = async () => Number(await cache.get('access-changed:count') ?? '0')
    const cleaners = async (person: string) => (await readHomeTeam(db, { ...manager, actorId: 'owner' }, homes[person]!)).cleaner_ids
    const grants = async (person: string) => db.prepare('SELECT COUNT(*) AS n FROM listing_message_members WHERE organization_id = ? AND member_id = ?').bind(ORG, `m-${person}`).first('n')
    for (const person of PEOPLE.slice(1)) {
      assert.equal(await homeAssignee(person), `m-${person}`)
      assert.deepEqual(await experienceAssignee(person), { assigned_member_id: `m-${person}` })
      assert.deepEqual(await cleaners(person), [`m-${person}`])
    }

    // Each departing host has an upcoming tour and one that is over, and the removed member also hosts an upcoming tour of the deleter's experience.
    const tour = async (id: string, experience: string, member: string, startsAt: string) => {
      const variant = await db.prepare('SELECT id FROM product_variants WHERE organization_id = ? AND product_id = ?').bind(ORG, experience).first<{ id: string }>()
      const endsAt = new Date(Date.parse(startsAt) + 90 * 60_000).toISOString()
      await db.batch([
        db.prepare(`INSERT INTO product_sessions (id, organization_id, product_id, timezone, starts_at, ends_at, created_by, updated_by) VALUES (?, ?, ?, 'America/Denver', ?, ?, 'owner', 'owner')`).bind(`session-${id}`, ORG, experience, startsAt, endsAt),
        db.prepare(`INSERT INTO bookings (id, organization_id, product_id, product_variant_id, product_session_id, assigned_member_id, starts_at, ends_at, timezone, party_size, status, policy_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'America/Denver', 2, 'confirmed', '{}')`).bind(id, ORG, experience, variant!.id, `session-${id}`, member, startsAt, endsAt),
      ])
    }
    const upcoming = new Date(Date.now() + 7 * 86_400_000).toISOString()
    // Two days apart, so whoever takes several of them is free for each.
    const later = (days: number) => new Date(Date.parse(upcoming) + days * 86_400_000).toISOString()
    for (const [index, person] of PEOPLE.slice(1).entries()) {
      await tour(`upcoming-${person}`, experiences[person]!, `m-${person}`, later(index * 2))
      await tour(`past-${person}`, experiences[person]!, `m-${person}`, '2026-01-10T17:00:00.000Z')
    }
    await tour('upcoming-removed-for-deleter', experiences.deleter!, 'm-removed', later(1))
    await db.batch([
      db.prepare(`INSERT INTO scheduled_guest_messages
        (id, organization_id, product_id, booking_id, body, template_title, template_version, due_at, timezone, status, created_at, updated_at)
        VALUES ('tour-reminder', ?, ?, 'upcoming-removed', 'Tour reminder', 'Reminder', 1, ?, 'UTC', 'pending', ?, ?)`)
        .bind(ORG, experiences.removed!, upcoming, upcoming, upcoming),
      db.prepare(`INSERT INTO tasks
        (id, organization_id, kind, subject_type, subject_id, assigned_member_id, timezone, status, dedupe_key, created_at, updated_at)
        VALUES ('tour-delivery', ?, 'message_delivery', 'scheduled_guest_message', 'tour-reminder', 'm-removed', 'UTC', 'open', 'tour-delivery', ?, ?)`)
        .bind(ORG, upcoming, upcoming),
    ])
    const bookedWith = async (id: string) => (await db.prepare('SELECT assigned_member_id FROM bookings WHERE organization_id = ? AND id = ?').bind(ORG, id).first<{ assigned_member_id: string | null }>())?.assigned_member_id

    const departures: Array<[string, () => Promise<Response>]> = [
      // The owner chooses who takes the removed member's upcoming tours.
      ['removed', () => post('/organization/remove-member', tokens.owner!, { organizationId: ORG, memberIdOrEmail: 'm-removed', assigned_member_id: 'm-leaver' })],
      ['leaver', () => post('/organization/leave', tokens.leaver!, { organizationId: ORG })],
      ['deleter', () => post('/delete-user', tokens.deleter!, { password: PASSWORD })],
    ]
    // The D1 batch limit is checked before Better Auth removes a session or credential account.
    await db.batch([
      db.prepare(`WITH RECURSIVE workspaces(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM workspaces WHERE n < 99)
        INSERT INTO organization (id, name, slug, default_currency, timezone)
        SELECT 'extra-' || n, 'Extra workspace ' || n, 'extra-' || n, 'USD', 'UTC' FROM workspaces`),
      db.prepare(`INSERT INTO member (id, organizationId, userId, role)
        SELECT 'member-' || id, id, 'deleter', 'member' FROM organization WHERE id GLOB 'extra-*'`),
    ])
    const tooMany = await departures[2]![1]()
    assert.equal(tooMany.status, 400)
    assert.partialDeepStrictEqual(await tooMany.json(), { code: 'ACCOUNT_WORKSPACE_LIMIT' })
    assert.equal(await db.prepare("SELECT userId FROM session WHERE userId = 'deleter'").first('userId'), 'deleter')
    assert.equal(await db.prepare("SELECT userId FROM account WHERE userId = 'deleter'").first('userId'), 'deleter')
    await db.prepare("DELETE FROM organization WHERE id GLOB 'extra-*'").run()
    // Someone who is not a current member cannot take them, and the member stays.
    const refused = await post('/organization/remove-member', tokens.owner!, { organizationId: ORG, memberIdOrEmail: 'm-removed', assigned_member_id: 'm-nobody' })
    assert.equal(refused.status, 400, await refused.clone().text())
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM member WHERE id = 'm-removed'").first('n'), 1)
    assert.equal(await bookedWith('upcoming-removed'), 'm-removed')
    // Someone on time off when a tour runs cannot take it: the removal is refused naming the tour, and nothing moves.
    await db.prepare(`UPDATE member_scheduling SET time_off_json = json_array(json_object('start', ?, 'end', ?)) WHERE member_id = 'm-leaver'`)
      .bind(new Date(Date.parse(upcoming) - 3_600_000).toISOString(), new Date(Date.parse(upcoming) + 3_600_000).toISOString()).run()
    const away = await departures[0]![1]()
    assert.equal(away.status, 400, await away.clone().text())
    assert.match((await away.json() as { message: string }).message, /^These can’t move to the person taking them, who is away, busy or can’t hold them: Tour removed on .+ \(to Host leaver\)\./)
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM member WHERE id = 'm-removed'").first('n'), 1)
    assert.equal(await bookedWith('upcoming-removed'), 'm-removed')
    assert.deepEqual(await experienceAssignee('removed'), { assigned_member_id: 'm-removed' })
    await db.prepare("UPDATE member_scheduling SET time_off_json = '[]' WHERE member_id = 'm-leaver'").run()
    // A failed booking write rolls back the membership and its removal audit.
    await db.prepare(`CREATE TRIGGER reject_handover BEFORE UPDATE OF assigned_member_id ON bookings
      WHEN OLD.id = 'upcoming-removed' BEGIN SELECT RAISE(ABORT, 'handover write failed'); END;`).run()
    const failed = await departures[0]![1]()
    assert.equal(failed.status, 500)
    assert.equal(await db.prepare("SELECT id FROM member WHERE id = 'm-removed'").first('id'), 'm-removed')
    assert.equal(await bookedWith('upcoming-removed'), 'm-removed')
    assert.equal(await removals('removed'), 0)
    await db.prepare('DROP TRIGGER reject_handover').run()
    await Promise.all(deferred.splice(0))
    // Where each upcoming tour is after each departure.
    const expected: Record<string, Record<string, string>> = {
      removed: { 'upcoming-removed': 'm-leaver', 'upcoming-removed-for-deleter': 'm-leaver' },
      // The leaver's own tour and the removed member's go to the owner, their experiences having nobody; the deleter's experience goes to the deleter.
      leaver: { 'upcoming-leaver': 'm-owner', 'upcoming-removed': 'm-owner', 'upcoming-removed-for-deleter': 'm-deleter' },
      deleter: { 'upcoming-deleter': 'm-owner', 'upcoming-removed-for-deleter': 'm-owner' },
    }
    for (const [person, depart] of departures) {
      const before = await accessChanges()
      const firstEvent = events.pending.length
      if (person === 'removed') await cache.put('refuse-access-changed', '1')
      const response = await depart()
      if (person === 'removed') {
        assert.equal(response.status, 503, await response.clone().text())
        assert.partialDeepStrictEqual(await response.json(), { code: 'DASHBOARD_PUBLICATION_FAILED', committed: true })
        await cache.delete('refuse-access-changed')
      } else {
        assert.equal(response.status, 200, `${person}: ${await response.clone().text()}`)
      }
      assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM member WHERE organizationId = ? AND userId = ?').bind(ORG, person).first('n'), 0)
      assert.equal(await homeAssignee(person), null, `${person}'s home is unassigned`)
      // The experience they ran keeps taking bookings, with whoever took their tours.
      assert.deepEqual(await experienceAssignee(person), { assigned_member_id: person === 'removed' ? 'm-leaver' : 'm-owner' }, `${person}'s experience moves on`)
      // The home's cleaning order, which its Cleaning screens list by name, no longer holds them.
      assert.equal(await grants(person), 0, `${person}'s home team places are removed`)
      assert.deepEqual(await cleaners(person), [], `${person} is out of the cleaning order`)
      assert.equal(await removals(person), 1, `${person}'s departure is recorded once`)
      const departure = await db.prepare("SELECT actor_kind, actor_user_id, payload_json FROM activity_entries WHERE organization_id = ? AND event_name = 'member.removed' AND json_extract(payload_json, '$.metadata.userId') = ?")
        .bind(ORG, person).first<{ actor_kind: string; actor_user_id: string | null; payload_json: string }>()
      assert.ok(departure)
      assert.equal(departure.actor_user_id, person === 'removed' ? 'owner' : person === 'leaver' ? 'leaver' : null)
      assert.equal(departure.actor_kind, person === 'deleter' ? 'system' : 'member')
      assert.deepEqual(JSON.parse(departure.payload_json).metadata, {
        userId: person, operation: person === 'removed' ? 'removed' : person === 'leaver' ? 'left' : 'account_deleted',
      })
      assert.equal(await accessChanges(), before + Number(person !== 'removed'), `${person}'s departure reports its access publication`)
      assert.ok(events.pending.slice(firstEvent).some(({ body }) => body.type === 'calendar.changed' && body.organization_id === ORG && body.booking_id === null))
      // Whoever takes each tour is told, even when open apps could not be told access changed.
      assert.deepEqual(events.pending.slice(firstEvent).flatMap(({ body }) => body.type === 'booking.handover' ? [[body.booking_id, body.to_member_id, body.from_member_id]] : []).sort(),
        Object.entries(expected[person]!).filter(([, member]) => member !== `m-${person}`).map(([booking, member]) => [booking, member, `m-${person}`]).sort())
      for (const [booking, member] of Object.entries(expected[person]!)) assert.equal(await bookedWith(booking), member, `${booking} after ${person} leaves`)
      assert.equal(await db.prepare("SELECT assigned_member_id FROM tasks WHERE id = 'tour-delivery'").first('assigned_member_id'),
        person === 'removed' ? 'm-leaver' : 'm-owner', 'the scheduled reply task follows its booking')
      // The tour that is over keeps who hosted it.
      assert.equal(await bookedWith(`past-${person}`), `m-${person}`, `${person}'s past tour keeps its host`)
    }
    await Promise.all(deferred)
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM user WHERE id = 'deleter'").first('n'), 0)

    // Three homes, four experience handovers (the removed member's twice, as the leaver took it on), seven upcoming tour moves and two scheduled reply task transfers.
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM activity_entries WHERE organization_id = ? AND event_name = 'member.access_scope_revoked'").bind(ORG).first('n'), 16)

    // The last owner is offered their own roles; Better Auth saves another role beside owner and refuses one without it.
    const organization = { id: ORG, role: 'owner', vertical: 'lodging', timezone: 'UTC' }
    const roster = prepareOrganizationMembersData(bound(organization.id))
    const ownRow = async () => {
      const rows = await executeBatch(db, roster.queries, { operation: 'Read the team' })
      const { members } = await roster.read(env, organization, 'owner', rows, 'en')
      return members.find(member => member.isCurrentUser)!
    }
    assert.ok((await ownRow()).roleChoices.some(choice => choice.value === 'owner'))
    const kept = await post('/organization/update-member-role', tokens.owner!, { organizationId: ORG, memberId: 'm-owner', role: ['owner', 'maintenance'] })
    assert.equal(kept.status, 200, await kept.clone().text())
    assert.equal((await ownRow()).role, 'owner,maintenance')
    const dropped = await post('/organization/update-member-role', tokens.owner!, { organizationId: ORG, memberId: 'm-owner', role: ['maintenance'] })
    assert.equal(dropped.status, 400, await dropped.clone().text())
    assert.equal((await ownRow()).role, 'owner,maintenance')

    // A rename is on every page of the site, so it moves the site's cache revision.
    const changes = () => db.prepare('SELECT COUNT(*) AS n FROM public_resource_cache_invalidations WHERE organization_id = ?').bind(ORG).first<number>('n')
    const before = await changes()
    const renamed = await post('/organization/update', tokens.owner!, { organizationId: ORG, data: { name: 'Renamed' } })
    assert.equal(renamed.status, 200, await renamed.clone().text())
    assert.equal(await changes(), before! + 1)
  } finally {
    await runtime.dispose()
  }
})

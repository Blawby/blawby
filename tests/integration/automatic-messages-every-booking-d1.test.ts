import { handleGuestMessagingTools } from '../../server/utils/mcp-tools/guest-messaging.ts'
import listWebhooks from '../../server/api/organizations/[organization_id]/integrations/webhooks/index.get.ts'
import createWebhook from '../../server/api/organizations/[organization_id]/integrations/webhooks/index.post.ts'
import removeWebhook from '../../server/api/organizations/[organization_id]/integrations/webhooks/[endpoint_id].delete.ts'
import { PLATFORM_MESSAGE_AUTHOR_KIND } from '../../shared/messages-contract.ts'
import { quickRepliesLink } from '../../shared/inbox-screen.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3, H3Event } from 'h3'
import { hashPassword } from 'better-auth/crypto'
import listTemplatesRoute from '../../server/api/dashboard/message-templates/index.get.ts'
import templateRoute from '../../server/api/dashboard/message-templates/[template_id].get.ts'
import createTemplateRoute from '../../server/api/dashboard/message-templates/index.post.ts'
import updateTemplateRoute from '../../server/api/dashboard/message-templates/[template_id].put.ts'
import deleteTemplateRoute from '../../server/api/dashboard/message-templates/[template_id].delete.ts'
import scheduledRoute from '../../server/api/dashboard/scheduled-guest-messages/index.get.ts'
import readConversationRoute from '../../server/api/messages/[conversation_id].get.ts'
import sendMessageRoute from '../../server/api/messages/[conversation_id].post.ts'
import type { LayoutScreen } from '../../shared/dashboard-layout.ts'
import { guestThreadMessagingContext, messageOfferingsQuery, readMessageOfferings, saveMessageTemplate, type MessageOfferingRow } from '../../server/domain/guest-messaging.ts'
import { memberAccessPrincipal, resolveMembership } from '../../server/utils/member-access.ts'
import { sendDueOutbox } from '../../server/domain/scheduled-guest-messages.ts'
import { createProductBooking, preparePublicTimedQuote } from '../../server/domain/product-bookings.ts'
import { executeGuestThreadOperation } from '../../server/domain/guest-threads/operations.ts'
import { moveBooking } from '../../server/domain/guest-threads/booking-changes.ts'
import { getGuestRequest } from '../../server/domain/requests.ts'
import { listBookableSessions } from '../../server/utils/availability.ts'
import { captureEvents } from './support/events.ts'
import { bindDatabaseEvents, executeBatch } from '../../server/db/index.ts'
import { createTables } from './support/table-product.ts'
import type { GuestThreadRow } from '../../server/domain/guest-threads/types.ts'
import type { StayAccess } from '../../server/domain/stays.ts'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import { addLocalDays, localDateAt, localDateTimeToInstant } from '../../utils/timezone.ts'
import { applySchema } from './support/schema.ts'

// A law firm's consultations, a studio's classes and a restaurant's tables are
// sent their automatic messages by the same scheduler as stays: planned when
// the booking is made, cancelled with it, moved with it, and sent into the
// client's or guest's own conversation.

const OWNER = 'owner-user'
const NOW = new Date().toISOString()
// One clock for the whole run: a run that crosses midnight UTC otherwise expects a different day than it booked.
const startedAt = Date.now()
const hourOn = (days: number, hour: number) => { const at = new Date(startedAt + days * 86_400_000); at.setUTCHours(hour, 0, 0, 0); return at.toISOString() }
const plus = (instant: string, minutes: number) => new Date(Date.parse(instant) + minutes * 60_000).toISOString()

test('consultations, classes and table bookings are sent their automatic messages, cancelled and moved with them', { timeout: 120_000 }, async t => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'automatic-messages-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'automatic-messages-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const queue = captureEvents()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: queue.binding, BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_no_provider_requests',
      NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-reply-proof', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } as CloudflareEnv
    bindDatabaseEvents(db, env)
    await applySchema(db)
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Owner', 'owner@proof.example', 1, 0, 0)").bind(OWNER).run()
    // Always open, so every requested time is inside opening hours.
    const open = JSON.stringify({ periods: [{ open: { day: 0, hour: 0, minute: 0 } }] })
    const business = async (id: string, vertical: string, timezone: string) => {
      await db.batch([
        db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
          VALUES (?, ?, ?, ?, '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', ?, ?, ?)`).bind(id, id, id, id, vertical, NOW, timezone),
        db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES (?, ?, 'en', 1, 'published')").bind(`${id}-en`, id),
        db.prepare("INSERT INTO organization_domains (id, organization_id, domain, type, role, status) VALUES (?, ?, ?, 'custom', 'canonical', 'active')").bind(`${id}-domain`, id, `${id}.proof.example`),
        db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'owner', 0)").bind(`${id}-owner`, id, OWNER),
        db.prepare('INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, opening_hours, created_at, updated_at) VALUES (?, ?, ?, ?, \'active\', ?, ?, ?, ?)').bind(`${id}-place`, id, 'main', `${id} main`, timezone, open, NOW, NOW),
      ])
      return { organizationId: id, actorId: OWNER, manage: true } satisfies StayAccess
    }
    // A bookable product: its one price, its publication, its location and its
    // sessions, and the one member who handles its bookings. A consultation is held online by its
    // attorney, in the attorney's hours and clock; a class is held at the studio by its owner.
    const offering = async (organizationId: string, kind: 'service' | 'experience', name: string, sessions: Array<[string, string]>, timezone: string) => {
      const id = `${organizationId}-${kind}`
      const attorney = kind === 'service' ? `${organizationId}-attorney` : null
      await db.batch([
        db.prepare("INSERT INTO products (kind, id, organization_id, name, slug, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(kind, id, organizationId, name, kind, OWNER, OWNER),
        db.prepare("INSERT INTO product_variants (id, organization_id, product_id, name, created_by, updated_by) VALUES (?, ?, ?, 'Standard', ?, ?)").bind(`${id}-variant`, organizationId, id, OWNER, OWNER),
        db.prepare("INSERT INTO prices (id, organization_id, product_variant_id, currency, unit_amount, created_by, updated_by) VALUES (?, ?, ?, 'USD', 5000, ?, ?)").bind(`${id}-price`, organizationId, `${id}-variant`, OWNER, OWNER),
        db.prepare('INSERT INTO product_publications (organization_id, product_id, published, created_by, updated_by) VALUES (?, ?, 1, ?, ?)').bind(organizationId, id, OWNER, OWNER),
        db.prepare('INSERT INTO product_locations (organization_id, product_id, location_id, active, published, created_by, updated_by) VALUES (?, ?, ?, 1, 1, ?, ?)').bind(organizationId, id, `${organizationId}-place`, OWNER, OWNER),
        db.prepare("INSERT INTO product_booking_configs (product_id, organization_id, unit, duration_minutes, default_capacity, scheduling_mode, assigned_member_id, held_online, created_by, updated_by) VALUES (?, ?, 'slot', 60, 4, ?, ?, ?, ?, ?)")
          .bind(id, organizationId, attorney ? 'provider' : 'business', attorney ?? `${organizationId}-owner`, attorney ? 1 : 0, OWNER, OWNER),
        ...(attorney ? [db.prepare(`INSERT INTO member_scheduling (member_id, organization_id, public_name, public_approved, timezone, weekly_json, time_off_json, updated_at, updated_by) VALUES (?, ?, 'Attorney Rowan', 1, ?, ?, '[]', ?, ?)`)
          .bind(attorney, organizationId, timezone, JSON.stringify([0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '00:00', end: '23:59' }))), NOW, OWNER)] : []),
        ...sessions.map(([sessionId, startsAt]) => db.prepare(`INSERT INTO product_sessions (id, organization_id, product_id, location_id, timezone, starts_at, ends_at, capacity, status, created_by, updated_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, 4, 'scheduled', ?, ?)`).bind(sessionId, organizationId, id, attorney ? null : `${organizationId}-place`, timezone, startsAt, plus(startsAt, 60), OWNER, OWNER)),
      ])
      return id
    }
    const runAs = (organizationId: string) => Object.assign(new Request(`https://${organizationId}.proof.example/api/mcp`), { runtime: { cloudflare: { env } } })
    const operator = (key: string) => ({ userId: OWNER, idempotencyKey: key, source: 'operator', externalReference: null, guestAcknowledgement: false })

    const law = await business('harbor-legal', 'service', 'America/New_York')
    const attorney = `${law.organizationId}-attorney`
    await db.batch([
      db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('attorney-user', 'Rowan', 'attorney@proof.example', 1, 0, 0)"),
      db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, 'attorney-user', 'member', 0)").bind(attorney, law.organizationId),
    ])
    const studio = await business('clayhouse', 'experience', 'America/Denver')
    const bistro = await business('bistro', 'restaurant', 'Asia/Bangkok')
    const consultation = await offering(law.organizationId, 'service', 'Initial consultation', [['law-1', hourOn(3, 15)], ['law-2', hourOn(4, 15)]], 'America/New_York')
    const wheel = await offering(studio.organizationId, 'experience', 'Wheel class', [['clay-1', hourOn(5, 16)], ['clay-2', hourOn(6, 16)]], 'America/Denver')
    // The bistro's tables: a seating every half hour from 17:00 to 21:00, two hours each.
    const tables = await createTables(db, env, { organizationId: bistro.organizationId, locationId: 'bistro-place', actorId: OWNER, memberId: `${bistro.organizationId}-owner`, name: 'Bistro tables',
      durationMinutes: 120, seats: 10, open: '17:00', lastSeating: '21:00' })

    // The editor offers each business exactly its own bookable offerings.
    const offeringsOf = async (organizationId: string) => {
      const { query, params } = messageOfferingsQuery(organizationId)
      return readMessageOfferings((await db.prepare(query).bind(...params).all<MessageOfferingRow>()).results).offerings
    }
    assert.deepEqual((await offeringsOf(law.organizationId)).map(offering => offering.id), [consultation])
    assert.deepEqual((await offeringsOf(studio.organizationId)).map(offering => offering.id), [wheel])
    assert.deepEqual((await offeringsOf(bistro.organizationId)).map(offering => offering.id), [tables.id])
    // Saved before anything is booked: what each business sends, in its own words.
    const received = await saveMessageTemplate(db, env, law, null, { title: 'Request received', body: 'We have your consultation request.',
      schedule: { trigger: 'booking_received', delay_minutes: 5, product_ids: [consultation] } })
    const prepare = await saveMessageTemplate(db, env, law, null, { title: 'Before we meet', body: '{{attorney_name}} asks you to bring your lease and any notices.',
      schedule: { trigger: 'check_in', offset_hours: -2, product_ids: [consultation] } })
    const reminder = await saveMessageTemplate(db, env, studio, null, { title: 'Class tomorrow', body: 'Wear clothes you can get clay on.',
      schedule: { trigger: 'check_in', offset_days: -1, local_time: '09:00', product_ids: [wheel] } })
    const thanks = await saveMessageTemplate(db, env, bistro, null, { title: 'Thank you', body: 'Thank you for dining with us.',
      schedule: { trigger: 'check_out', offset_hours: 2, product_ids: [tables.id] } })
    const password = 'local-automatic-message-proof'
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('owner-account', ?, 'credential', ?, ?, 0, 0)")
      .bind(OWNER, OWNER, await hashPassword(password)).run()
    const signed = await createAuth(env).api.signInEmail({ body: { email: 'owner@proof.example', password }, asResponse: true })
    assert.equal(signed.status, 200)
    const token = signed.headers.get('set-auth-token')
    assert.ok(token)
    const app = new H3()
    const templatesPath = '/api/dashboard/message-templates'
    app.get(templatesPath, listTemplatesRoute)
    app.post(templatesPath, createTemplateRoute)
    app.get(templatesPath + '/:template_id', templateRoute)
    app.put(templatesPath + '/:template_id', updateTemplateRoute)
    app.delete(templatesPath + '/:template_id', deleteTemplateRoute)
    app.get('/api/dashboard/scheduled-guest-messages', scheduledRoute)
    app.get('/api/messages/:conversation_id', readConversationRoute)
    app.post('/api/messages/:conversation_id', sendMessageRoute)
    const webhookPath = (organization: string) => `/api/organizations/${organization}/integrations/webhooks`
    app.get(webhookPath(':organization_id'), listWebhooks)
    app.post(webhookPath(':organization_id'), createWebhook)
    app.delete(webhookPath(':organization_id') + '/:endpoint_id', removeWebhook)
    const request = async (path: string, method: string, expected: number, body?: unknown, locale = 'en') => {
      const response = await app.request(Object.assign(new Request(`https://proof.example${path}`, {
        method, headers: { authorization: `Bearer ${token}`, 'accept-language': locale, ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, expected, await response.clone().text())
      return response.json()
    }
    const read = (path: string, locale = 'en') => request(templatesPath + path, 'GET', 200, undefined, locale)
    const lawQuery = '?' + new URLSearchParams({ org: law.organizationId })
    const quickKind = lawQuery + '&kind=quick_reply'
    const createQuickReply = (title: string, body: string) => request(templatesPath + quickKind, 'POST', 201, { title, body, schedule: null }).then(result => result.template)
    const pickerRow = async (conversationId: string, templateId: string) => {
      const path = quickRepliesLink(law.organizationId, { conversationId }).to
      const result: { screen: LayoutScreen } = await read('?' + new URLSearchParams({ path }))
      const row = result.screen.layout.body.children?.[0]?.children?.find(node => node.id === 'quick-reply:' + templateId)
      assert.ok(row)
      return row
    }
    const form = await read(`/new?org=${law.organizationId}&view=form`) as { fields: Array<{ key: string; choices: Array<{ value: string; label: string }> }> }
    const choices = (key: string) => form.fields.find(field => field.key === key)!.choices
    assert.deepEqual(choices('schedule.product_ids').map(({ value, label }) => ({ value, label })), [{ value: consultation, label: 'Initial consultation' }])
    assert.deepEqual(choices('trigger'), [
      { value: 'booking_received:0', label: 'When a new consultation is received', body: { 'schedule.trigger': 'booking_received', 'schedule.delay_minutes': 0 } },
      { value: 'booking_received:1', label: '1 minute after a new consultation', body: { 'schedule.trigger': 'booking_received', 'schedule.delay_minutes': 1 } },
      { value: 'booking_received', label: '5 minutes after a new consultation', body: { 'schedule.trigger': 'booking_received', 'schedule.delay_minutes': 5 } },
      { value: 'check_in', label: 'Consultation start', sentence_label: 'consultation start', body: { 'schedule.trigger': 'check_in' } },
      { value: 'check_out', label: 'Consultation end', sentence_label: 'consultation end', body: { 'schedule.trigger': 'check_out' } },
    ])
    assert.deepEqual(choices('timing').find(offset => offset.value === 'h:-2'), { value: 'h:-2', label: '2 hours before', sentence_label: '2 hours before', body: { 'schedule.offset_hours': -2 } })
    for (const [value, label] of [['h:0', 'At the event'], ['h:72', '72 hours after'], ['d:0', 'On the day'], ['d:-365', '365 days before'], ['d:365', '365 days after']]) {
      assert.equal(choices('timing').find(offset => offset.value === value)?.label, label)
    }
    const fields = Object.fromEntries((form.fields as Array<{ key: string }>).map((field: { key: string }) => [field.key, field]))
    // A new reply is for everything that can be booked until some are chosen.
    assert.deepEqual(fields['schedule.product_ids'].values, [consultation])
    assert.deepEqual(fields['schedule.channels'].values, [])
    assert.equal(fields.trigger.value, 'check_in')
    assert.equal(fields.timing.value, 'd:-1')
    assert.equal(fields['schedule.local_time'].value, '10:00')
    assert.equal(fields.quick_schedule.value, 'none')
    assert.equal(fields['schedule.send_if_booked_late'], undefined)
    for (const [org, productId, template, label] of [
      [law, consultation, prepare, '2 hours before consultation start'],
      [studio, wheel, reminder, '1 day before booking start at 9:00 AM'],
      [bistro, tables.id, thanks, '2 hours after reservation end'],
    ] as const) {
      const page = await read(`?org=${org.organizationId}&limit=100&offset=0&product_id=${productId}`)
      assert.equal(page.can_manage, true)
      assert.deepEqual(page.templates.find((row: { id: string }) => row.id === template.id), { ...template, schedule_label: label })
    }
    const translated = await read(`?org=${law.organizationId}&limit=100&offset=0&product_id=${consultation}`, 'th')
    assert.deepEqual(translated.templates.find((row: { id: string }) => row.id === prepare.id), { ...prepare, schedule_label: '2 ชั่วโมงก่อน เริ่มการปรึกษา' })
    const otherWorkspace = await read(`?org=${law.organizationId}&limit=100&offset=0&product_id=${wheel}`)
    assert.deepEqual(otherWorkspace.templates, [])

    // A restaurant's tables are named by their product; nothing outside the workspace is accepted.
    await assert.rejects(saveMessageTemplate(db, env, law, null, { title: 'Wrong', body: 'x', schedule: { trigger: 'booking_received', delay_minutes: 5, product_ids: [wheel] } }),
      { statusCode: 404, data: { code: 'MESSAGE_OFFERING_NOT_FOUND', field: 'schedule.product_ids' } })

    const subscription = async (organization: string) => {
      const path = webhookPath(organization)
      const created = await request(path, 'POST', 201, { url: `https://receiver.example/${organization}` })
      assert.match(created.signing_secret, /^whsec_/)
      assert.deepEqual((await request(path, 'GET', 200)).endpoints, [{ id: created.id, url: created.url, created_at: created.created_at }])
      return String(created.id)
    }
    const lawEndpoint = await subscription(law.organizationId)
    const studioEndpoint = await subscription(studio.organizationId)
    const bistroEndpoint = await subscription(bistro.organizationId)
    await request(webhookPath(studio.organizationId) + '/' + lawEndpoint, 'DELETE', 404)

    const book = async (organizationId: string, slug: string, sessionId: string, guest: string) => {
      const result = await createProductBooking(new H3Event(runAs(organizationId)), { organizationId, slug, operator: operator(`${guest}-key`),
        body: { guest_name: guest, guest_email: `${guest.toLowerCase()}@proof.example`, product_session_id: sessionId, party_size: 1 } })
      assert.equal(result.status, 201, JSON.stringify(result.body))
      return { requestId: String(result.body.conversation_id), bookingId: String(result.body.booking_id) }
    }
    const ana = await book(law.organizationId, 'service', 'law-1', 'Ana')
    const ben = await book(law.organizationId, 'service', 'law-2', 'Ben')
    const cy = await book(studio.organizationId, 'experience', 'clay-1', 'Cy')
    const dinner = { date: localDateAt(new Date(startedAt + 7 * 86_400_000), 'Asia/Bangkok'), time: '19:00' }
    const seatingAt = async (time: string) => {
      const at = localDateTimeToInstant(dinner.date, time, 'Asia/Bangkok', 'reject').toISOString()
      const [seating] = await listBookableSessions(db, { env, organizationId: bistro.organizationId, productId: tables.id, fromInstant: at, toInstant: plus(at, 1) })
      assert.equal(seating?.starts_at, at)
      return seating!.id
    }
    const dinnerSession = await seatingAt(dinner.time)
    const quotePlan = preparePublicTimedQuote({ query: '?', params: [bistro.organizationId] }, { slug: tables.slug, product_session_id: dinnerSession, party_size: 2 })
    const quote = await quotePlan.read(env, bistro.organizationId, await executeBatch(db, quotePlan.queries))
    assert(quote.unit === 'slot')
    assert.deepEqual({ id: quote.product_session_id, party: quote.party_size, due: quote.total_minor }, { id: dinnerSession, party: 2, due: 0 })
    assert.equal(await db.prepare('SELECT id FROM product_sessions WHERE id=?').bind(dinnerSession).first('id'), null, 'availability and quotes do not save a projected seating')
    const reserved = await createProductBooking(new H3Event(runAs(bistro.organizationId)), { organizationId: bistro.organizationId, slug: tables.slug, financialWritesAllowed: false, operator: operator('dee-key'),
      body: { guest_name: 'Dee', guest_email: 'dee@proof.example', guest_phone: '+66812345678', product_session_id: dinnerSession, party_size: 2 } })
    assert.equal(reserved.status, 201, JSON.stringify(reserved.body))
    const dee = { requestId: String(reserved.body.conversation_id), reservationId: String(reserved.body.booking_id) }
    assert.equal(await db.prepare('SELECT product_session_id FROM bookings WHERE id=?').bind(dee.reservationId).first('product_session_id'), dinnerSession)

    // A conversation names what it is about for whoever replies (suggested replies, MCP): the table, for how many, at its own local time.
    const context = await guestThreadMessagingContext(db, memberAccessPrincipal({ userId: OWNER, organizationId: bistro.organizationId, role: 'owner' }, { env }), dee.requestId)
    assert.deepEqual(context.record, { unit: 'slot', status: 'confirmed', name: 'Bistro tables', location: `${bistro.organizationId} main`, address: null, phone: null, party_size: 2,
      timezone: 'Asia/Bangkok', starts: `${dinner.date} ${dinner.time}`, ends: `${dinner.date} 21:00` })

    await queue.drain(env, 'booking.created')

    // Each booking's plan, read from the table rather than from the planner that wrote it.
    const planned = (id: string, templateId: string) => db.prepare('SELECT * FROM scheduled_guest_messages WHERE booking_id = ? AND template_id = ?').bind(id, templateId).first<Record<string, string | null>>()
    await t.test('quick replies gain and remove schedules through the Worker', async () => {
      const manual = await createQuickReply('Contact details', 'Your arrival details are ready.')
      const path = templatesPath + '/' + manual.id + lawQuery
      assert.equal(manual.kind, 'quick_reply')
      const manualForm = await read('/' + manual.id + lawQuery + '&view=form')
      assert.equal(manualForm.fields.find((field: { key: string }) => field.key === 'quick_schedule').value, 'none')
      assert.equal(manualForm.commit.base.schedule, null)
      const automatic = await request(templatesPath + lawQuery + '&limit=100&offset=0', 'GET', 200)
      assert.equal(automatic.templates.filter((entry: { id: string }) => entry.id === manual.id).length, 0)
      assert.equal(automatic.templates.filter((entry: { id: string }) => entry.id === prepare.id).length, 1)
      assert.ok(automatic.templates.every((entry: { schedule: unknown }) => entry.schedule !== null))
      const filteredAutomatic = await request(templatesPath + lawQuery + '&kind=automatic&limit=100&offset=0', 'GET', 200)
      assert.deepEqual(filteredAutomatic.templates, automatic.templates)
      const membership = await resolveMembership(env, { userId: OWNER, organizationId: law.organizationId })
      assert.ok(membership)
      const organization = { env, db, userId: OWNER, isPlatformAdmin: false, scopes: [], organizationId: law.organizationId, organizationSlug: law.organizationId, role: 'owner' as const, membership }
      const mcp = (toolName: string, args: Record<string, unknown>) => handleGuestMessagingTools({ organization, toolName, args })
      const unscheduled = await request(templatesPath + lawQuery + '&kind=quick_reply&limit=100&offset=0', 'GET', 200)
      assert.equal(unscheduled.templates.filter((entry: { id: string }) => entry.id === manual.id).length, 1)
      const schedule = { trigger: 'check_in', offset_days: -1, local_time: '10:00', product_ids: [consultation] }
      const saved = (await request(path, 'PUT', 200, { title: manual.title, body: manual.body, version: manual.version, schedule })).template
      assert.deepEqual(saved.schedule, schedule)
      assert.equal(saved.kind, 'automatic')
      const edited = await mcp('update_message_template', { template_id: saved.id, title: saved.title, body: saved.body, version: saved.version, schedule }) as { template: { version: number } }
      saved.version = edited.template.version
      const scheduled = await mcp('list_message_templates', { kind: 'automatic', limit: 100 }) as { templates: Array<{ id: string }> }
      assert.equal(scheduled.templates.filter(entry => entry.id === saved.id).length, 1)
      const stored = await db.prepare('SELECT schedule_json FROM message_templates WHERE id = ?').bind(manual.id).first<string>('schedule_json')
      assert.deepEqual(JSON.parse(stored!), schedule)
      const plan = await planned(ana.bookingId, manual.id)
      assert.equal(plan?.status, 'pending')
      assert.equal(plan?.due_at, localDateTimeToInstant(addLocalDays(localDateAt(new Date(hourOn(3, 15)), 'America/New_York'), -1), '10:00', 'America/New_York', 'earlier').toISOString())
      const stopped = (await request(path, 'PUT', 200, { title: manual.title, body: manual.body, version: saved.version, schedule: null })).template
      assert.equal(stopped.schedule, null)
      assert.equal((await planned(ana.bookingId, manual.id))?.status, 'cancelled')
      assert.equal(stopped.kind, 'quick_reply')
      await mcp('delete_message_template', { template_id: stopped.id, version: stopped.version })
    })
    // A class date's reminder is one message into the date's conversation, for everyone booked into it.
    const classPlanned = (sessionId: string, templateId: string) => db.prepare(`SELECT m.* FROM scheduled_guest_messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE c.kind = 'session' AND c.product_session_id = ? AND m.template_id = ? AND m.booking_id IS NULL`).bind(sessionId, templateId).first<Record<string, string | null>>()
    const classConversation = (sessionId: string) => db.prepare("SELECT id FROM conversations WHERE kind = 'session' AND product_session_id = ?").bind(sessionId).first<string>('id')
    const anaCreated = await db.prepare('SELECT created_at FROM bookings WHERE id = ?').bind(ana.bookingId).first<string>('created_at')
    assert.deepEqual(Object.fromEntries(Object.entries((await planned(ana.bookingId, received.id))!).filter(([key]) => ['status', 'due_at', 'product_id', 'booking_id', 'timezone'].includes(key))),
      { product_id: consultation, booking_id: ana.bookingId, due_at: plus(anaCreated!, 5), timezone: 'America/New_York', status: 'pending' })
    assert.deepEqual([(await planned(ana.bookingId, prepare.id))?.status, (await planned(ana.bookingId, prepare.id))?.due_at], ['pending', plus(hourOn(3, 15), -120)])
    const classDay = localDateAt(new Date(hourOn(5, 16)), 'America/Denver')
    assert.deepEqual([(await classPlanned('clay-1', reminder.id))?.status, (await classPlanned('clay-1', reminder.id))?.due_at],
      ['pending', localDateTimeToInstant(addLocalDays(classDay, -1), '09:00', 'America/Denver', 'reject').toISOString()])
    assert.equal(await planned(cy.bookingId, reminder.id), null, 'not one per booking')
    const table = await db.prepare('SELECT s.starts_at, s.ends_at FROM bookings b JOIN product_sessions s ON s.id = b.product_session_id WHERE b.id = ?').bind(dee.reservationId).first<{ starts_at: string; ends_at: string }>()
    assert.equal(table?.starts_at, localDateTimeToInstant(dinner.date, dinner.time, 'Asia/Bangkok', 'reject').toISOString())
    const deeThanks = (await planned(dee.reservationId, thanks.id))!
    assert.deepEqual([deeThanks.status, deeThanks.due_at, deeThanks.product_id, deeThanks.booking_id], ['pending', plus(table!.ends_at, 120), tables.id, dee.reservationId])
    // The studio's message never reaches the law firm's clients, nor the reverse.
    assert.equal(await db.prepare('SELECT count(*) AS n FROM scheduled_guest_messages WHERE booking_id = ? AND template_id = ?').bind(ana.bookingId, reminder.id).first('n'), 0)

    // The firm cancels Ben's consultation: nothing of it is sent.
    const thread = async (organizationId: string, requestId: string) => (await getGuestRequest(db, requestId, organizationId)) as unknown as GuestThreadRow
    const cancelled = await executeGuestThreadOperation(db, { threadId: ben.requestId, organizationId: law.organizationId, action: 'cancel', actorUserId: OWNER, idempotencyKey: 'cancel-ben', env, financialWritesAllowed: false })
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled))
    await queue.drain(env, 'booking.status_changed')
    for (const template of [received, prepare]) {
      const message = await planned(ben.bookingId, template.id)
      assert.deepEqual([message?.status, message?.error_code, message?.reason], ['cancelled', 'booking_cancelled', null])
    }

    // The studio moves Cy to the next day's class and the table to 20:30: their messages move with them.
    const version = (bookingId: string) => db.prepare('SELECT version FROM bookings WHERE id = ?').bind(bookingId).first<number>('version')
    await moveBooking(db, env, await thread(studio.organizationId, cy.requestId), { userId: OWNER }, { kind: 'booking', product_session_id: 'clay-2', party_size: 1, version: await version(cy.bookingId) }, 'move-cy')
    await queue.runNext(env, 'booking.change')
    assert.equal(await db.prepare('SELECT product_session_id FROM bookings WHERE id = ?').bind(cy.bookingId).first('product_session_id'), 'clay-2')
    const nextClassDay = localDateAt(new Date(hourOn(6, 16)), 'America/Denver')
    assert.equal((await classPlanned('clay-2', reminder.id))?.due_at, localDateTimeToInstant(addLocalDays(nextClassDay, -1), '09:00', 'America/Denver', 'reject').toISOString())
    const emptyClass = await classPlanned('clay-1', reminder.id)
    assert.deepEqual([emptyClass?.status, emptyClass?.error_code, emptyClass?.reason], ['cancelled', 'empty_session', null])
    await moveBooking(db, env, await thread(bistro.organizationId, dee.requestId), { userId: OWNER }, { kind: 'booking', product_session_id: await seatingAt('20:30'), party_size: 2, version: await version(dee.reservationId) }, 'move-dee')
    await queue.runNext(env, 'booking.change')
    const movedTable = await db.prepare('SELECT s.ends_at FROM bookings b JOIN product_sessions s ON s.id = b.product_session_id WHERE b.id = ?').bind(dee.reservationId).first<string>('ends_at')
    assert.equal(movedTable, plus(localDateTimeToInstant(dinner.date, '20:30', 'Asia/Bangkok', 'reject').toISOString(), 120))
    assert.deepEqual([(await planned(dee.reservationId, thanks.id))?.status, (await planned(dee.reservationId, thanks.id))?.due_at], ['pending', plus(movedTable!, 120)])

    const captured = await db.prepare(`SELECT event_name, organization_id, payload_json FROM activity_entries
      WHERE event_name IN ('reservation.created', 'reservation.updated', 'reservation.cancelled')`).all<{
        event_name: string; organization_id: string; payload_json: string
      }>()
    assert.deepEqual(captured.results.map(row => {
      const { endpoint_ids, data } = JSON.parse(row.payload_json)
      assert.equal(data.organization_id, row.organization_id)
      assert(!row.payload_json.includes('@proof.example'))
      return [row.event_name, data.booking_id, data.status, data.version, ...endpoint_ids].join(':')
    }).sort(), [
      ['reservation.created', ana.bookingId, 'confirmed', 1, lawEndpoint],
      ['reservation.created', ben.bookingId, 'confirmed', 1, lawEndpoint],
      ['reservation.created', cy.bookingId, 'confirmed', 1, studioEndpoint],
      ['reservation.created', dee.reservationId, 'confirmed', 1, bistroEndpoint],
      ['reservation.cancelled', ben.bookingId, 'cancelled', 2, lawEndpoint],
      ['reservation.updated', cy.bookingId, 'confirmed', 2, studioEndpoint],
      ['reservation.updated', dee.reservationId, 'confirmed', 2, bistroEndpoint],
    ].map(row => row.join(':')).sort())

    // Ten days on, every due message has gone out, once, into its own conversation.
    await db.prepare('UPDATE product_booking_configs SET assigned_member_id = ? WHERE product_id = ?').bind(`${law.organizationId}-owner`, consultation).run()
    const later = hourOn(10, 0)
    for (const [organizationId, expected] of [[law.organizationId, 2], [studio.organizationId, 1], [bistro.organizationId, 1]] as const) {
      assert.deepEqual(await sendDueOutbox(db, env, organizationId, later), { sent: expected, failed: 0, next: null })
      assert.deepEqual(await sendDueOutbox(db, env, organizationId, later), { sent: 0, failed: 0, next: null })
    }
    const conversation = async (organizationId: string, requestId: string) => (await db.prepare(`SELECT body FROM messages
      WHERE organization_id = ? AND conversation_id = ? AND event_name = 'thread.scheduled_message' ORDER BY sequence`).bind(organizationId, requestId).all<{ body: string }>()).results.map(row => row.body)
    assert.deepEqual((await conversation(law.organizationId, ana.requestId)).sort(), ['Rowan asks you to bring your lease and any notices.', 'We have your consultation request.'])
    assert.deepEqual(await conversation(law.organizationId, ben.requestId), [])
    assert.deepEqual(await conversation(studio.organizationId, cy.requestId), [])
    assert.deepEqual(await conversation(studio.organizationId, (await classConversation('clay-2'))!), ['Wear clothes you can get clay on.'])
    assert.deepEqual(await conversation(bistro.organizationId, dee.requestId), ['Thank you for dining with us.'])
    // Each send is the conversation's own email delivery, linked from its plan.
    const classReminder = (await classPlanned('clay-2', reminder.id))!
    for (const [sent, requestId] of [[(await planned(ana.bookingId, prepare.id))!, ana.requestId], [classReminder, (await classConversation('clay-2'))!], [(await planned(dee.reservationId, thanks.id))!, dee.requestId]] as const) {
      assert.equal(sent.status, 'sent')
      assert.deepEqual(await db.prepare('SELECT e.conversation_id, e.author_kind, d.channel, d.purpose, d.status FROM messages e JOIN guest_thread_deliveries d ON d.message_id = e.id WHERE e.id = ?').bind(sent.message_id).first(),
        { conversation_id: requestId, author_kind: PLATFORM_MESSAGE_AUTHOR_KIND, channel: 'email', purpose: 'scheduled_message', status: 'sent' })
    }
    await t.test('a selected quick reply sends the resolved text into the conversation', async () => {
      const template = await createQuickReply('Consultation welcome', 'Hello {{guest_first_name}}, thank you for reaching out.')
      const row = await pickerRow(ana.requestId, template.id)
      const expected = 'Hello Ana, thank you for reaching out.'
      assert.equal(row.action?.kind, 'route')
      assert.equal(row.action.draft, expected)
      assert.equal(row.action.to, '/dashboard/' + law.organizationId + '/messages/' + ana.requestId)
      const messagesPath = '/api/messages/' + ana.requestId
      const sent = await request(messagesPath, 'POST', 200, { body: row.action.draft, idempotency_key: 'quick-reply-consultation' })
      const page = await request(messagesPath, 'GET', 200)
      const stored = page.entries.find((entry: { id: string }) => entry.id === sent.message.id)
      assert.partialDeepStrictEqual(stored, { type: 'message', body: expected })
    })

    await t.test('a removed attorney\'s upcoming consultation goes to the practice area\'s attorney, whom a quick reply names', async () => {
      const removeAttorney = (assigned_member_id?: string) => createAuth(env).api.removeMember({
        headers: new Headers({ authorization: `Bearer ${token}` }),
        body: { organizationId: law.organizationId, memberIdOrEmail: attorney, assigned_member_id },
      })
      await assert.rejects(removeAttorney(`${law.organizationId}-owner`), (error: { status: string; body: { code: string; message: string } }) => {
        assert.equal(error.status, 'BAD_REQUEST'); assert.equal(error.body.code, 'INVALID_RESPONSIBILITY')
        assert.match(error.body.message, /^These can’t move to the person taking them, who is away, busy or can’t hold them: Initial consultation on .+ \(to Owner\)/)
        return true
      })
      assert.deepEqual(await db.prepare('SELECT assigned_member_id FROM bookings WHERE id = ?').bind(ana.bookingId).first(), { assigned_member_id: attorney })
      // The owner takes it once they have an approved profile and working hours that cover it, as a new consultation with them would need.
      await db.prepare("INSERT INTO member_scheduling (member_id, organization_id, timezone, weekly_json, time_off_json, public_name, public_approved, updated_at, updated_by) VALUES (?,?,'UTC',?,'[]','Attorney Owner',1,?,?)")
        .bind(`${law.organizationId}-owner`, law.organizationId, JSON.stringify(Array.from({ length: 7 }, (_, weekday) => ({ weekday, start: '00:00', end: '23:59' }))), NOW, OWNER).run()
      const removed = await removeAttorney()
      assert.equal(removed.member.id, attorney)
      assert.deepEqual(await db.prepare('SELECT assigned_member_id FROM bookings WHERE id = ?').bind(ana.bookingId).first(), { assigned_member_id: `${law.organizationId}-owner` })
      const template = await createQuickReply('Assigned attorney', 'You will speak with {{attorney_name}}.')
      const row = await pickerRow(ana.requestId, template.id)
      assert.equal(row.action?.draft, 'You will speak with Owner.')
    })
  } finally {
    await runtime.dispose()
  }
})

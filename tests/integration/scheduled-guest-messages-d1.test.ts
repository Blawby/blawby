import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3Event } from 'nitro/h3'
import { createProduct } from '../../server/utils/product-management.ts'
import { createProductBooking } from '../../server/domain/product-bookings.ts'
import { cancelStay, createStay, updateStay, type StayAccess } from '../../server/domain/stays.ts'
import { deliverSessionReply } from '../../server/domain/session-conversations.ts'
import { appendChatMessage, type ConversationRow } from '../../server/domain/conversations.ts'
import { cancelScheduledGuestMessage, deleteMessageTemplate, listMessageTemplates, saveMessageTemplate } from '../../server/domain/guest-messaging.ts'
import { guestMessageDueAt } from '../../server/domain/guest-message-schedule.ts'
import { planSourceMessages, resendScheduledGuestMessage, sendDueOutbox } from '../../server/domain/scheduled-guest-messages.ts'
import { prepareToday } from '../../server/domain/today.ts'
import { closeTask, expireStayDeliveryTasks, listTasks, parseTaskListQuery, taskViewer } from '../../server/domain/tasks.ts'
import { joinedMemberPrincipal } from '../../server/utils/member-access.ts'
import { PLATFORM_MESSAGE_AUTHOR_KIND, bookingEditorPath, type ConversationPage } from '../../shared/messages-contract.ts'
import { conversationPageFor } from './support/conversation-page.ts'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import type { DashboardInvalidation } from '../../shared/dashboard-invalidations.ts'
import { bindDatabaseEvents, executeBatch } from '../../server/db/index.ts'
import { captureEvents } from './support/events.ts'
import { applySchema } from './support/schema.ts'
import { addLocalDays, localDateAt, localDateTimeToInstant } from '../../utils/timezone.ts'

// The business alarm sends what its plan made due, through each conversation's
// own address, and records every outcome on the scheduled message itself.

const ORG = 'org'
const OWNER = 'owner-user'
const manager: StayAccess = { organizationId: ORG, actorId: OWNER, manage: true }
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

test('the business outbox sends due messages, leaves future ones pending and records failures and review outcomes', async t => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'scheduled-messages-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: `export class Hub {
      constructor(ctx) { this.storage = ctx.storage }
      async fetch(request) {
        if (new URL(request.url).pathname === '/observed') return Response.json(await this.storage.get('events') ?? [])
        await this.storage.put('events', [...await this.storage.get('events') ?? [], await request.json()])
        return new Response(null, { status: 204 })
      }
    } export default { fetch() { return new Response("ok") } }` } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'scheduled-messages-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    const queue = captureEvents()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: queue.binding, BETTER_AUTH_SECRET: 'local-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_no_provider_requests',
      NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-reply-proof', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } as CloudflareEnv
    bindDatabaseEvents(db, env)
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Org', 'org', 'org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', '2026-10-15T00:00:00.000Z', 'America/Denver')`).bind(ORG).run()
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-en', ?, 'en', 1, 'published')").bind(ORG).run()
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Owner', 'owner@example.test', 1, 0, 0)").bind(OWNER).run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('m-owner', ?, ?, 'owner', 0)").bind(ORG, OWNER).run()
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
      VALUES ('cabin-site', ?, 'cabin', 'Cabin', 'active', 'America/Denver', '2026-10-15T00:00:00.000Z', '2026-10-15T00:00:00.000Z')`).bind(ORG).run()
    const cabin = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Cabin', variants: [{ name: 'Cabin', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'cabin-site', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'm-owner' },
    } })

    // Saved before the stays arrive: a welcome five minutes after each new direct
    // reservation, and an arrival note at noon on check-in day.
    const welcome = await saveMessageTemplate(db, env, manager, null, { title: 'Welcome', body: 'Hey {{guest_first_name}}, thanks for booking.', schedule: { trigger: 'booking_received', delay_minutes: 5, product_ids: [cabin.id] } })
    const arrival = await saveMessageTemplate(db, env, manager, null, { title: 'Arrival', body: 'See you today.', schedule: { trigger: 'check_in', offset_days: 0, local_time: '12:00', product_ids: [cabin.id] } })
    // The released iOS schedule encoder does not encode channels or the late-booking flag.
    // Editing the text must preserve those stored fields; an explicit false still disables catch-up.
    const iosSchedule = { trigger: 'check_in', offset_days: -1, local_time: '10:00', product_ids: [cabin.id] }
    const iosOriginal = await saveMessageTemplate(db, env, manager, null, {
      title: 'Native edit', body: 'Arrival instructions.', schedule: { ...iosSchedule, channels: ['direct'], send_if_booked_late: true },
    })
    const iosEdited = await saveMessageTemplate(db, env, manager, iosOriginal.id, {
      title: iosOriginal.title, body: 'Updated arrival instructions.', schedule: iosSchedule, version: iosOriginal.version,
    })
    const nativeStored = JSON.parse((await db.prepare('SELECT schedule_json FROM message_templates WHERE id = ?').bind(iosEdited.id).first<string>('schedule_json'))!)
    assert.deepEqual(nativeStored, { ...iosSchedule, channels: ['direct'], send_if_booked_late: true }, 'an iOS edit must preserve omitted stored schedule fields')
    const iosDisabled = await saveMessageTemplate(db, env, manager, iosEdited.id, {
      title: iosEdited.title, body: iosEdited.body, schedule: { ...iosSchedule, send_if_booked_late: false }, version: iosEdited.version,
    })
    assert.equal(iosDisabled.schedule?.send_if_booked_late, undefined)
    assert.deepEqual(iosDisabled.schedule?.channels, ['direct'])
    const iosAllChannels = await saveMessageTemplate(db, env, manager, iosDisabled.id, {
      title: iosDisabled.title, body: iosDisabled.body, schedule: { ...iosSchedule, channels: null }, version: iosDisabled.version,
    })
    assert.equal(iosAllChannels.schedule?.channels, undefined)
    await deleteMessageTemplate(db, env, manager, iosAllChannels.id, iosAllChannels.version)
    const ana = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'ana', check_in_date: day(3), check_out_date: day(5), adults: 2, guest_name: 'Ana Example', guest_email: 'ana@example.test', total_minor: 30_000 })
    const dee = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'dee', check_in_date: day(10), check_out_date: day(11), adults: 1, guest_name: 'Dee', guest_phone: '+61491570151', total_minor: 15_000 })
    const cy = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'cy', check_in_date: day(20), check_out_date: day(21), adults: 1, guest_name: 'Cy', guest_email: 'cy@example.test', total_minor: 15_000 })
    const eve = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'eve', check_in_date: day(30), check_out_date: day(31), adults: 1, guest_name: 'Eve', guest_email: 'eve@example.test', total_minor: 15_000 })
    await queue.drain(env, 'stay.changed')
    const planned = (stayId: string, templateId: string) => db.prepare('SELECT * FROM scheduled_guest_messages WHERE booking_id = ? AND template_id = ?').bind(stayId, templateId).first<Record<string, string | null>>()
    for (const stay of [ana, cy, eve]) {
      assert.equal((await planned(stay.id, welcome.id))?.status, 'pending')
      assert.equal((await planned(stay.id, arrival.id))?.status, 'pending')
    }

    // Phone alone, with no email and no Blawby account, is nowhere to send: nothing is stored for Dee, and her stay is one task naming the first message waiting.
    const deeMessages = async () => (await db.prepare('SELECT template_title, status FROM scheduled_guest_messages WHERE booking_id = ? ORDER BY due_at').bind(dee.id).all()).results
    const deeContact = async () => (await db.prepare("SELECT kind, subject_type, title, status FROM tasks WHERE dedupe_key = ?").bind(`guest_contact:${dee.id}`).all()).results
    assert.deepEqual(await deeMessages(), [])
    assert.deepEqual(await deeContact(), [{ kind: 'message_delivery', subject_type: 'booking', title: 'Welcome', status: 'open' }])

    // Fay booked an hour ago with no email, so her welcome fell due while nothing could reach her. Her email plans what her booking would have, and the welcome goes at once.
    const fay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'fay', check_in_date: day(33), check_out_date: day(34), adults: 1, guest_name: 'Fay', total_minor: 15_000 })
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString(), earlier = new Date(Date.now() - 7_200_000).toISOString()
    await db.prepare('UPDATE bookings SET created_at = ?, received_at = ? WHERE id = ?').bind(hourAgo, hourAgo, fay.id).run()
    await db.prepare('UPDATE message_templates SET schedule_enabled_at = ? WHERE id = ?').bind(earlier, welcome.id).run()
    await queue.drain(env, 'stay.changed')
    assert.equal(await planned(fay.id, welcome.id), null)
    await updateStay(db, env, manager, fay.id, { version: fay.version, guest_email: 'fay@example.test' }, 'en')
    await queue.drain(env, 'stay.changed')
    assert.deepEqual([(await planned(fay.id, welcome.id))?.status, (await planned(fay.id, welcome.id))?.due_at], ['pending', new Date(Date.parse(hourAgo) + 5 * 60_000).toISOString()])
    assert.equal((await planned(fay.id, arrival.id))?.status, 'pending')
    assert.partialDeepStrictEqual(await sendDueOutbox(db, env, ORG, new Date().toISOString()), { sent: 1, failed: 0 })
    assert.deepEqual(await db.prepare("SELECT body FROM messages WHERE conversation_id = ? AND event_name = 'thread.scheduled_message'").bind(fay.conversation_id).first(), { body: 'Hey Fay, thanks for booking.' })
    assert.equal(await db.prepare('SELECT status FROM tasks WHERE dedupe_key = ?').bind(`guest_contact:${fay.id}`).first('status'), 'done')

    // Gil's request was dismissed. His email still sends him what waited, and the request stays dismissed.
    const owner = await taskViewer(joinedMemberPrincipal({ organizationId: ORG, memberId: 'm-owner', userId: OWNER, role: 'owner' }, { env }))
    const gil = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'gil', check_in_date: day(36), check_out_date: day(37), adults: 1, guest_name: 'Gil', total_minor: 15_000 })
    await db.prepare('UPDATE bookings SET created_at = ?, received_at = ? WHERE id = ?').bind(hourAgo, hourAgo, gil.id).run()
    await queue.drain(env, 'stay.changed')
    const gilContact = () => db.prepare('SELECT id, status FROM tasks WHERE dedupe_key = ?').bind(`guest_contact:${gil.id}`).first<{ id: string; status: string }>()
    await closeTask(db, owner, (await gilContact())!.id, { status: 'skipped', env })
    await updateStay(db, env, manager, gil.id, { version: gil.version, guest_email: 'gil@example.test' }, 'en')
    await queue.drain(env, 'stay.changed')
    assert.deepEqual([(await planned(gil.id, welcome.id))?.status, (await gilContact())?.status], ['pending', 'skipped'])
    assert.partialDeepStrictEqual(await sendDueOutbox(db, env, ORG, new Date().toISOString()), { sent: 1, failed: 0 })

    // Eve's conversation is addressed through Channex. The provider's answer to
    // the read before any send is malformed, so nothing is sent and the
    // message fails with the provider's reason instead of staying sending.
    await db.prepare(`INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES (?, ?, 'channex', 'property', 'room', 'rate', 'complete', 1)`).bind(ORG, cabin.id).run()
    await db.prepare(`INSERT INTO product_airbnb_listings (organization_id, product_id, listing_id, channel_id, import_stage, enabled)
      VALUES (?, ?, 'listing', 'channel', 'complete', 1)`).bind(ORG, cabin.id).run()
    await db.prepare(`INSERT INTO channel_threads (provider, external_thread_id, organization_id, product_id, conversation_id, external_booking_id, provider_updated_at)
      VALUES ('channex', 'thread-eve', ?, ?, ?, NULL, '2026-10-16T00:00:00')`).bind(ORG, cabin.id, eve.conversation_id).run()
    const channexEnv = { ...env, CHANNEX_BASE_URL: 'https://channex.test/api/v1', CHANNEX_API_KEY: 'test-provider-key' } as CloudflareEnv
    const realFetch = globalThis.fetch
    const providerCalls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      providerCalls.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    // Ten minutes later every welcome is due and no arrival note is.
    const later = new Date(Date.now() + 10 * 60_000).toISOString()
    try {
      assert.partialDeepStrictEqual(await sendDueOutbox(db, channexEnv, ORG, later), { sent: 2, failed: 1 })
    } finally { globalThis.fetch = realFetch }
    assert.deepEqual(providerCalls.filter(call => call.startsWith('POST')), [])
    const providerFailed = (await planned(eve.id, welcome.id))!
    assert.deepEqual([providerFailed.status, providerFailed.error_code, providerFailed.error_field, providerFailed.message_id, providerFailed.sent_at], ['failed', 'INVALID_PROVIDER_RESPONSE', 'delivery', null, null])
    assert.ok(providerFailed.reason)

    const sent = (await planned(ana.id, welcome.id))!
    assert.equal(sent.status, 'sent')
    assert.ok(sent.sent_at && sent.message_id)
    assert.deepEqual(await db.prepare('SELECT e.conversation_id, e.author_kind, e.author_user_id, e.event_name, e.body, d.channel, d.purpose, d.status FROM messages e JOIN guest_thread_deliveries d ON d.message_id = e.id WHERE e.id = ?').bind(sent.message_id).first(), {
      conversation_id: ana.conversation_id, author_kind: PLATFORM_MESSAGE_AUTHOR_KIND, author_user_id: null, event_name: 'thread.scheduled_message', body: 'Hey Ana, thanks for booking.', channel: 'email', purpose: 'scheduled_message', status: 'sent',
    })
    const read = async (at: string) => { const plan = prepareToday({ slug: 'org', userId: OWNER, range: 'today', now: new Date(at) }); return await plan.read(await executeBatch(db, plan.queries)) }
    const today = await read(later)
    // A message a provider refused is no task: it is marked on its conversation.
    assert.ok(!today.cards.some(card => card.headline?.includes('didn’t send')))
    const contact = today.cards.find(card => card.headline === 'Add Dee’s email')
    assert.deepEqual([contact?.action, contact?.to], [{ title: 'Add email', detail: 'Welcome', icon: 'i-lucide-pencil' }, `${bookingEditorPath('org', dee.id)}/guest?${new URLSearchParams({ back: '/dashboard/org' })}`])
    const { sections } = await listTasks(db, owner, parseTaskListQuery({ kind: 'message_delivery' }), new Date(later))
    const contactTask = sections.flatMap(section => section.tasks).find(task => task.booking_id === dee.id)
    assert.deepEqual([contactTask?.title, contactTask?.detail], ['Add Dee’s email', 'Welcome'])
    for (const stay of [ana, cy, eve]) assert.equal((await planned(stay.id, arrival.id))?.status, 'pending')

    // A failed message shows in its conversation with why, and can be sent again.
    const failedSends = async (conversationId: string) => (await conversationPageFor(db, env, OWNER, conversationId) as ConversationPage)
    // The unsent message reads as its guest would have received it, filled as Ana's was.
    assert.deepEqual((await failedSends(eve.conversation_id)).failed_sends?.map(send => [send.id, send.reason, send.body]), [[providerFailed.id, 'Not delivered', 'Hey Eve, thanks for booking.']])
    // Past twenty, the thread shows the newest twenty and its line to Sent and upcoming, which lists them all.
    await db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20)
      INSERT INTO scheduled_guest_messages (id, organization_id, conversation_id, author_user_id, body, due_at, status, reason, error_code, error_field, started_at, created_at, updated_at)
      SELECT 'later-reply-' || i, ?, ?, ?, 'Later reply ' || i, strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+' || i || ' minutes'), 'failed', 'The provider failed.', 'DELIVERY_FAILED', 'delivery',
        strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+' || i || ' minutes'), ?, ? FROM n`).bind(ORG, eve.conversation_id, OWNER, later, later, later, later).run()
    const crowded = await failedSends(eve.conversation_id)
    assert.equal(crowded.failed_sends?.length, 20)
    assert.ok(!crowded.failed_sends?.some(send => send.id === providerFailed.id), 'the oldest failed message is left to the outbox')
    assert.deepEqual(crowded.failed_sends?.at(-1)?.id, 'later-reply-20')
    assert.deepEqual(crowded.failed_sends_outbox, { label: 'More messages weren’t sent. See them all in Sent and upcoming.', to: `/dashboard/org/messages/scheduled?conversation_id=${encodeURIComponent(eve.conversation_id)}` })
    await db.prepare("DELETE FROM scheduled_guest_messages WHERE id LIKE 'later-reply-%'").run()

    // A repeated run sends nothing again and changes no recorded outcome.
    assert.deepEqual(await sendDueOutbox(db, channexEnv, ORG, later), { sent: 0, failed: 0, next: (await planned(ana.id, arrival.id))?.due_at })
    assert.equal(await db.prepare("SELECT count(*) AS n FROM messages WHERE event_name = 'thread.scheduled_message'").first('n'), 4)

    // A schedule saved after its event has passed records the miss instead of sending late.
    const lateNote = await saveMessageTemplate(db, env, manager, null, { title: 'Pre-arrival', body: 'Your stay is a week away.', schedule: { trigger: 'check_in', offset_days: -7, local_time: '09:00', product_ids: [cabin.id] } })
    const missed = (await planned(ana.id, lateNote.id))!
    assert.deepEqual([missed.status, missed.reason], ['skipped', 'This event was already in the past when the schedule or stay changed.'])
    assert.equal((await planned(cy.id, lateNote.id))?.status, 'pending')

    // Editing and cancelling future automatic work reaches every affected
    // conversation's open dashboard through the same canonical event.
    const hub = env.GUEST_INBOX_HUBS!.get(env.GUEST_INBOX_HUBS!.idFromName(ORG))
    const publications = async () => await (await hub.fetch('https://hub/observed')).json() as DashboardInvalidation[]
    let observed = (await publications()).length
    const changed = await saveMessageTemplate(db, env, manager, lateNote.id, { title: 'Pre-arrival', body: 'Your stay is coming up.', version: lateNote.version,
      schedule: { trigger: 'check_in', offset_days: -6, local_time: '09:00', product_ids: [cabin.id] } })
    assert.equal((await planned(cy.id, lateNote.id))?.body, 'Your stay is coming up.')
    assert.deepEqual((await publications()).slice(observed).filter(event => event.type === 'MESSAGE_UPDATE').map(event => 'conversation_id' in event ? event.conversation_id : null).sort(), [ana, cy, eve, fay, gil].map(stay => stay.conversation_id).sort())
    observed = (await publications()).length
    const cyNote = (await planned(cy.id, lateNote.id))!
    await cancelScheduledGuestMessage(db, env, manager, cyNote.id!)
    assert.equal((await planned(cy.id, lateNote.id))?.status, 'cancelled')
    assert.deepEqual((await publications()).slice(observed).map(event => [event.type, 'conversation_id' in event ? event.conversation_id : null]), [['MESSAGE_UPDATE', cy.conversation_id]])
    observed = (await publications()).length
    await deleteMessageTemplate(db, env, manager, lateNote.id, changed.version)
    assert.equal(await db.prepare('SELECT count(*) FROM message_templates WHERE id = ?').bind(lateNote.id).first('count(*)'), 0)
    assert.deepEqual(await db.prepare('SELECT template_id, status FROM scheduled_guest_messages WHERE id = ?').bind(cyNote.id).first(), { template_id: null, status: 'cancelled' })
    assert.deepEqual((await publications()).slice(observed).map(event => 'conversation_id' in event ? event.conversation_id : null).sort(), [ana, cy, eve, fay, gil].map(stay => stay.conversation_id).sort())
    const immediate = await saveMessageTemplate(db, env, manager, null, {
      title: 'Contact after booking', body: 'Contact us through your reservation.',
      schedule: { trigger: 'booking_received', delay_minutes: 0, product_ids: [cabin.id] },
    })
    const oneMinute = await saveMessageTemplate(db, env, manager, null, {
      title: 'One-minute welcome', body: 'Your reservation is confirmed.',
      schedule: { trigger: 'booking_received', delay_minutes: 1, product_ids: [cabin.id], channels: ['direct'] },
    })
    assert.deepEqual([(await planned(ana.id, immediate.id))?.status, (await planned(ana.id, oneMinute.id))?.status], ['skipped', 'skipped'])
    const fresh = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'received-delay', check_in_date: day(34), check_out_date: day(35), adults: 1, guest_name: 'Kai Example', guest_email: 'kai@example.test', total_minor: 15_000 })
    await planSourceMessages(db, ORG, fresh.id)
    const receivedAt = await db.prepare('SELECT received_at FROM bookings WHERE id = ?').bind(fresh.id).first<string>('received_at')
    assert.ok(receivedAt)
    const cutoff = (offset: number) => new Date(Date.parse(receivedAt) + offset).toISOString()
    for (const [template, delay] of [[immediate, 0], [oneMinute, 1], [welcome, 5]] as const) {
      const row = await planned(fresh.id, template.id)
      assert.deepEqual([row?.status, row?.due_at], ['pending', cutoff(delay * 60_000)])
    }
    const guestMessages = async () => (await db.prepare("SELECT body FROM messages WHERE conversation_id = ? AND event_name = 'thread.scheduled_message' ORDER BY body").bind(fresh.conversation_id).all()).results
    assert.equal((await sendDueOutbox(db, env, ORG, cutoff(-1))).sent, 0)
    assert.deepEqual(await guestMessages(), [])
    assert.equal((await sendDueOutbox(db, env, ORG, cutoff(0))).sent, 1)
    assert.deepEqual(await guestMessages(), [{ body: immediate.body }])
    assert.equal((await sendDueOutbox(db, env, ORG, cutoff(59_999))).sent, 0)
    assert.equal((await sendDueOutbox(db, env, ORG, cutoff(60_000))).sent, 1)
    await planSourceMessages(db, ORG, fresh.id)
    assert.equal((await sendDueOutbox(db, env, ORG, cutoff(60_000))).sent, 0)
    assert.deepEqual(await guestMessages(), [{ body: immediate.body }, { body: oneMinute.body }])
    assert.equal((await planned(fresh.id, welcome.id))?.status, 'pending')
    assert.deepEqual(await planned(ana.id, welcome.id), sent)

    const checkoutReview = await saveMessageTemplate(db, env, manager, null, {
      title: 'Checkout review request', body: 'Thanks for staying. We would love your feedback.',
      schedule: { trigger: 'check_out', offset_days: 1, local_time: '10:00', product_ids: [cabin.id], channels: ['direct'] },
    })
    const reviewDue = localDateTimeToInstant(day(6), '10:00', 'America/Denver').toISOString()
    const reviewPlan = await planned(ana.id, checkoutReview.id)
    assert.deepEqual([reviewPlan?.status, reviewPlan?.due_at, reviewPlan?.reason],
      ['pending', reviewDue, null])

    const midStay = await saveMessageTemplate(db, env, manager, null, {
      title: 'During your stay', body: 'Let us know if you need anything.',
      schedule: { trigger: 'check_in', offset_days: 10, local_time: '10:00', product_ids: [cabin.id], channels: ['direct'] },
    })
    const tooLate = await planned(ana.id, midStay.id)
    assert.deepEqual([tooLate?.status, tooLate?.reason], ['skipped', 'This message would be due at or after checkout.'])
    const eventDay = await saveMessageTemplate(db, env, manager, null, {
      title: 'Ten days after arrival', body: 'We hope your extended stay is going well.',
      schedule: { trigger: 'check_in', offset_days: 10, product_ids: [cabin.id] },
    })
    const beforeCheckout = await saveMessageTemplate(db, env, manager, null, {
      title: 'One day before checkout', body: 'Let us know if you have checkout questions.',
      schedule: { trigger: 'check_out', offset_days: -1, product_ids: [cabin.id] },
    })
    assert.equal((await planned(ana.id, beforeCheckout.id))?.due_at, localDateTimeToInstant(day(4), '10:00', 'America/Denver').toISOString())
    const longStay = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'long-stay', check_in_date: day(40), check_out_date: day(55), adults: 1, guest_name: 'Dana Example', guest_email: 'dana@example.test', total_minor: 225_000 })
    const imported = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'hostaway:airbnb-stay', check_in_date: day(60), check_out_date: day(75), adults: 1, guest_name: 'Alex Example', guest_email: 'alex@example.test', total_minor: 225_000 },
      { imported: { source: 'hostaway', source_id: 'airbnb-stay', channel: 'airbnb', channel_booking_id: 'airbnb-stay' } })
    await planSourceMessages(db, ORG, longStay.id)
    await planSourceMessages(db, ORG, imported.id)
    assert.equal(await planned(imported.id, midStay.id), null)
    const importedZero = await planned(imported.id, immediate.id)
    assert.deepEqual([importedZero?.status, importedZero?.due_at, importedZero?.message_id], ['skipped', null, null])
    assert.equal(await planned(imported.id, oneMinute.id), null)
    assert.equal((await planned(longStay.id, midStay.id))?.status, 'pending')
    assert.equal((await planned(longStay.id, midStay.id))?.due_at, localDateTimeToInstant(day(50), '10:00', 'America/Denver').toISOString())
    assert.equal((await planned(longStay.id, eventDay.id))?.due_at, localDateTimeToInstant(day(50), '16:00', 'America/Denver').toISOString())
    assert.deepEqual((await listMessageTemplates(db, manager, { limit: 100, offset: 0 })).templates.find(template => template.id === midStay.id)?.schedule,
      { trigger: 'check_in', offset_days: 10, local_time: '10:00', product_ids: [cabin.id], channels: ['direct'] })

    await sendDueOutbox(db, env, ORG, new Date(Date.parse(reviewDue) - 1).toISOString())
    assert.equal((await planned(ana.id, checkoutReview.id))?.status, 'pending')
    await sendDueOutbox(db, env, ORG, reviewDue)
    const deliveredReview = await planned(ana.id, checkoutReview.id)
    assert.equal(deliveredReview?.status, 'sent')
    assert.deepEqual(await db.prepare('SELECT conversation_id, body FROM messages WHERE id = ?').bind(deliveredReview?.message_id).first(),
      { conversation_id: ana.conversation_id, body: 'Thanks for staying. We would love your feedback.' })

    await expireStayDeliveryTasks(db, ORG, dee.ends_at)
    assert.deepEqual(await db.prepare('SELECT status, closed_at FROM tasks WHERE kind = ? AND subject_id = ?')
      .bind('message_delivery', dee.id).first(), { status: 'cancelled', closed_at: dee.ends_at })
    assert.deepEqual(await deeMessages(), [])
    const checkoutToday = prepareToday({ slug: 'org', userId: OWNER, range: 'today', now: new Date(dee.ends_at) })
    const checkoutFeed = await checkoutToday.read(await executeBatch(db, checkoutToday.queries))
    assert.ok(checkoutFeed.cards.some(card => card.id === `departure:${dee.id}`))
    assert.ok(!checkoutFeed.cards.some(card => card.id === contact?.id))

    const zone = 'America/Denver'
    const relativeDay = { trigger: 'check_in' as const, offset_days: -1, product_ids: [cabin.id] }
    const civilDay = (offset: number) => addLocalDays(localDateAt(new Date(), zone), offset)
    const takeStay = (key: string, start: number, end: number) => createStay(db, env, manager, {
      product_id: cabin.id, idempotency_key: key, check_in_date: civilDay(start), check_out_date: civilDay(end),
      adults: 1, guest_name: 'Local Guest', guest_email: 'late-stay@example.test', total_minor: 15_000,
    })
    const prior = await takeStay('prior-receipt', 0, 1)
    const ordinary = await saveMessageTemplate(db, env, manager, null, {
      title: 'Ordinary arrival', body: 'Here is what to expect at arrival.',
      schedule: { trigger: 'check_in', offset_days: -7, product_ids: [cabin.id] },
    })
    const catchUp = await saveMessageTemplate(db, env, manager, null, {
      title: 'Late arrival contact', body: 'Here is how to reach your host.',
      schedule: { trigger: 'check_in', offset_days: -7, send_if_booked_late: true, product_ids: [cabin.id] },
    })
    assert.equal((await planned(prior.id, catchUp.id))?.status, 'skipped')

    const lastMinute = await takeStay('late-receipt', 1, 2)
    const expired = await takeStay('late-expired', 2, 3)
    const cancelled = await takeStay('late-cancelled', 6, 7)
    for (const stay of [lastMinute, expired, cancelled]) {
      await planSourceMessages(db, ORG, stay.id)
      const received = await db.prepare('SELECT received_at FROM bookings WHERE id = ?').bind(stay.id).first<string>('received_at')
      const plan = await planned(stay.id, catchUp.id)
      assert.deepEqual([plan?.status, plan?.due_at], ['pending', received])
      assert.equal((await planned(stay.id, ordinary.id))?.status, 'skipped')
    }
    await cancelStay(db, env, manager, cancelled.id, { version: cancelled.version, actorRole: 'owner' })
    await planSourceMessages(db, ORG, cancelled.id)
    assert.equal((await planned(cancelled.id, catchUp.id))?.status, 'cancelled')
    const lateImport = await createStay(db, env, manager, {
      product_id: cabin.id, idempotency_key: 'hostaway:local-late-import', check_in_date: civilDay(6), check_out_date: civilDay(7),
      adults: 1, guest_name: 'Imported Guest', guest_email: 'local-import@example.test', total_minor: 15_000,
    }, { imported: { source: 'hostaway', source_id: 'local-late-import', channel: 'airbnb', channel_booking_id: 'local-late-import' } })
    await planSourceMessages(db, ORG, lateImport.id)
    assert.equal((await planned(lateImport.id, catchUp.id))?.status, 'skipped')
    const lateDue = (await planned(lastMinute.id, catchUp.id))!.due_at!
    const catchUpMessages = async (stay: typeof lastMinute) => (await db.prepare("SELECT body FROM messages WHERE conversation_id = ? AND body = ? AND event_name = 'thread.scheduled_message'").bind(stay.conversation_id, catchUp.body).all()).results
    await sendDueOutbox(db, env, ORG, new Date(Date.parse(lateDue) - 1).toISOString())
    assert.deepEqual(await catchUpMessages(lastMinute), [])
    await sendDueOutbox(db, env, ORG, lateDue)
    await sendDueOutbox(db, env, ORG, lateDue)
    assert.deepEqual(await catchUpMessages(lastMinute), [{ body: catchUp.body }])
    await sendDueOutbox(db, env, ORG, expired.ends_at)
    const expiredPlan = await planned(expired.id, catchUp.id)
    assert.deepEqual([expiredPlan?.status, expiredPlan?.reason], ['skipped', 'Checkout passed before this late-booking message could be sent.'])
    assert.deepEqual(await catchUpMessages(expired), [])
    assert.deepEqual(await catchUpMessages(cancelled), [])
    assert.deepEqual(await catchUpMessages(lateImport), [])

    // A local calendar day crosses the spring change without moving the event clock by an hour.
    const anchor = { date: '2026-03-08', instant: '2026-03-08T22:00:00.000Z' }
    assert.equal(guestMessageDueAt(relativeDay, { check_in: anchor, check_out: anchor }, zone), '2026-03-07T23:00:00.000Z')
    const missingClock = { date: '2026-03-09', instant: '2026-03-09T08:30:00.000Z' }
    assert.throws(() => guestMessageDueAt(relativeDay, { check_in: missingClock, check_out: missingClock }, zone),
      (error: unknown) => (error as { data?: { code?: string } }).data?.code === 'SCHEDULE_TIME_DOES_NOT_EXIST')

    await t.test('switching a pending check-in plan to a new-reservation rule skips prior bookings', async () => {
      const activated = cutoff(1)
      const { id, title, body, version } = await saveMessageTemplate(db, env, manager, null, {
        title: 'Booking information', body: 'Here is how to reach your host.',
        schedule: { trigger: 'check_in', offset_days: 0, product_ids: [cabin.id] },
      }, cutoff(0))
      assert.equal((await planned(fresh.id, id))?.status, 'pending')
      await saveMessageTemplate(db, env, manager, id, {
        title, body, version, schedule: { trigger: 'booking_received', delay_minutes: 5, product_ids: [cabin.id] },
      }, activated)
      await planSourceMessages(db, ORG, fresh.id, activated)
      const row = await planned(fresh.id, id)
      assert.deepEqual([row?.status, row?.due_at], ['skipped', null])
    })

    await t.test('a guest receives one copy when an individually sent template becomes shared', async sessionCase => {
      const studio = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
        kind: 'experience', name: 'Pottery class', variants: [{ name: 'Seat', prices: [{ unit_amount: 0, currency: 'USD' }] }],
      } })
      const starts = localDateTimeToInstant(day(80), '12:00', zone).toISOString()
      const ends = localDateTimeToInstant(day(80), '13:00', zone).toISOString()
      await db.batch([
        db.prepare('INSERT INTO product_publications (organization_id, product_id, published, created_by, updated_by) VALUES (?, ?, 1, ?, ?)').bind(ORG, studio.id, OWNER, OWNER),
        db.prepare("INSERT INTO product_locations (organization_id, product_id, location_id, active, published, created_by, updated_by) VALUES (?, ?, 'cabin-site', 1, 1, ?, ?)").bind(ORG, studio.id, OWNER, OWNER),
        db.prepare("INSERT INTO product_booking_configs (product_id, organization_id, unit, duration_minutes, default_capacity, scheduling_mode, assigned_member_id, created_by, updated_by) VALUES (?, ?, 'slot', 60, 4, 'business', 'm-owner', ?, ?)").bind(studio.id, ORG, OWNER, OWNER),
        db.prepare("INSERT INTO product_sessions (id, organization_id, product_id, location_id, timezone, starts_at, ends_at, capacity, status, created_by, updated_by) VALUES ('pottery', ?, ?, 'cabin-site', ?, ?, ?, 4, 'scheduled', ?, ?)").bind(ORG, studio.id, zone, starts, ends, OWNER, OWNER),
        db.prepare("UPDATE business_locations SET opening_hours = ? WHERE id = 'cabin-site'").bind(JSON.stringify({ periods: [{ open: { day: 0, hour: 0, minute: 0 } }] })),
      ])
      const event = new H3Event(Object.assign(new Request('https://proof.example/api/mcp'), { runtime: { cloudflare: { env } } }))
      const visit = await createProductBooking(event, {
        organizationId: ORG, slug: studio.slug, financialWritesAllowed: false,
        operator: { userId: OWNER, idempotencyKey: 'pottery-visit', source: 'operator', externalReference: null, guestAcknowledgement: false },
        body: { guest_name: 'Class Guest', guest_email: 'class@example.test', product_session_id: 'pottery', party_size: 1 },
      })
      assert.equal(visit.status, 201, JSON.stringify(visit.body))
      const booking = String(visit.body.booking_id)
      const rule = { trigger: 'check_in' as const, offset_hours: 0, product_ids: [studio.id], channels: ['direct'] }
      const original = await saveMessageTemplate(db, env, manager, null, {
        title: 'Class information', body: 'Aprons are provided.', schedule: rule,
      })
      await planSourceMessages(db, ORG, booking)
      const pending = await planned(booking, original.id)
      assert.deepEqual([pending?.status, pending?.due_at], ['pending', starts])
      const template = await saveMessageTemplate(db, env, manager, original.id, {
        title: original.title, body: 'Gloves and aprons are provided.', version: original.version, schedule: rule,
      })
      const revised = await planned(booking, template.id)
      assert.deepEqual([revised?.id, revised?.status, revised?.template_version, revised?.body], [pending?.id, 'pending', template.version, template.body])
      await sendDueOutbox(db, env, ORG, starts)
      const delivered = await db.prepare('SELECT m.body, s.status, s.template_version FROM scheduled_guest_messages s JOIN messages m ON m.id = s.message_id WHERE s.id = ?')
        .bind(revised?.id).first()
      assert.deepEqual(delivered, { body: template.body, status: 'sent', template_version: template.version })
      await saveMessageTemplate(db, env, manager, template.id, {
        title: template.title, body: template.body, version: template.version,
        schedule: { trigger: 'check_out', offset_hours: 0, product_ids: [studio.id] },
      }, new Date(Date.parse(starts) + 1).toISOString())
      await sendDueOutbox(db, env, ORG, ends)
      const sent = await db.prepare("SELECT message_id FROM scheduled_guest_messages WHERE template_id = ? AND status = 'sent'").bind(template.id).all()
      assert.deepEqual(sent.results, [{ message_id: (await planned(booking, template.id))?.message_id }])

      await sessionCase.test('a failed session send does not suppress a booking made after the attempt', async lateCase => {
        const failedRule = await saveMessageTemplate(db, env, manager, null, {
          title: 'What to bring', body: 'Bring a bag for your pottery.',
          schedule: { trigger: 'check_in', offset_hours: -1, product_ids: [studio.id] },
        })
        const shared = () => db.prepare('SELECT id, status, due_at, started_at FROM scheduled_guest_messages WHERE template_id = ? AND booking_id IS NULL')
          .bind(failedRule.id).first<{ id: string; status: string; due_at: string; started_at: string }>()
        // A provider-mode send refuses the existing fixture's reserved email address without contacting the provider.
        const pending = (await shared())!
        assert.equal(pending.status, 'pending')
        await sendDueOutbox(db, { ...env, EMAIL_DELIVERY_MODE: 'provider', EMAIL_FROM: 'sender@proof.example' }, ORG, pending.due_at)
        assert.equal((await shared())?.status, 'failed')
        const receipt = await db.prepare(`SELECT d.error FROM guest_thread_deliveries d
          JOIN scheduled_guest_messages m ON m.message_id = d.message_id WHERE m.id = ? AND d.channel = 'email'`)
          .bind(pending.id).first<string>('error')
        assert.match(receipt ?? '', /^RESERVED_TEST_EMAIL_DOMAIN: /)
        const bookedAt = new Date(Date.parse(pending.due_at) + 60_000)
        lateCase.mock.timers.enable({ apis: ['Date'], now: bookedAt })
        try {
          const late = await createProductBooking(event, {
            organizationId: ORG, slug: studio.slug, financialWritesAllowed: false,
            operator: { userId: OWNER, idempotencyKey: 'pottery-late', source: 'operator', externalReference: null, guestAcknowledgement: false },
            body: { guest_name: 'Late Guest', guest_email: 'late@pottery-proof.org', product_session_id: 'pottery', party_size: 1 },
          })
          assert.equal(late.status, 201, JSON.stringify(late.body))
          const id = String(late.body.booking_id)
          await planSourceMessages(db, ORG, id)
          const latePlan = await planned(id, failedRule.id)
          assert.deepEqual([latePlan?.status, latePlan?.due_at], ['pending', bookedAt.toISOString()])
          await sendDueOutbox(db, env, ORG, bookedAt.toISOString())
          const sent = await db.prepare('SELECT m.body, s.status FROM scheduled_guest_messages s JOIN messages m ON m.id = s.message_id WHERE s.template_id = ? AND s.booking_id = ?')
            .bind(failedRule.id, id).first()
          assert.deepEqual(sent, { body: failedRule.body, status: 'sent' })
          assert.equal((await shared())?.status, 'failed')
        } finally {
          lateCase.mock.timers.reset()
        }
      })

      await sessionCase.test('a message that failed for one person in a class is marked, and Try again reaches only them', async () => {
        const conversation = (await db.prepare("SELECT * FROM conversations WHERE organization_id = ? AND kind = 'session' AND product_session_id = 'pottery'")
          .bind(ORG).first<ConversationRow>())!
        // In provider mode the reserved address is refused before the provider is asked; the other address reaches it.
        const reply = { conversation, actorUserId: OWNER, body: 'Parking is behind the studio.', photos: [], idempotencyKey: 'class-parking',
          env: { ...env, EMAIL_DELIVERY_MODE: 'provider', EMAIL_FROM: 'sender@proof.example', RESEND_API_KEY: 're_proof' } }
        const posted: string[] = []
        const realFetch = globalThis.fetch
        let refusals = 1
        globalThis.fetch = async (input, init) => {
          assert.equal(String(input instanceof Request ? input.url : input), 'https://api.resend.com/emails')
          const to = String((JSON.parse(String(init!.body)) as { to: string | string[] }).to)
          posted.push(to)
          if (to === 'flaky@pottery-proof.org' && refusals-- > 0) return Response.json({ statusCode: 422, name: 'validation_error', message: 'Refused once' }, { status: 422 })
          return Response.json({ id: `class-email-${posted.length}` })
        }
        try {
          const flaky = await createProductBooking(event, {
            organizationId: ORG, slug: studio.slug, financialWritesAllowed: false,
            operator: { userId: OWNER, idempotencyKey: 'pottery-flaky', source: 'operator', externalReference: null, guestAcknowledgement: false },
            body: { guest_name: 'Flaky Guest', guest_email: 'flaky@pottery-proof.org', product_session_id: 'pottery', party_size: 1 },
          })
          assert.equal(flaky.status, 201, JSON.stringify(flaky.body))
          assert.equal((await deliverSessionReply(db, reply, appendChatMessage)).ok, false)
          const messageId = await db.prepare('SELECT id FROM messages WHERE conversation_id = ? AND body = ?').bind(conversation.id, reply.body).first<string>('id')
          const page = await conversationPageFor(db, env, OWNER, conversation.id) as ConversationPage
          const entry = page.entries.find(item => item.type === 'message' && item.id === messageId)
          assert.ok(entry?.type === 'message')
          assert.deepEqual([page.not_delivered, entry.not_delivered, entry.retryable], [true, true, true])
          assert.equal((await deliverSessionReply(db, { ...reply, retryMessageId: messageId! }, appendChatMessage)).ok, false)
          assert.deepEqual(posted.filter(to => to === 'late@pottery-proof.org').length, 1)
          assert.deepEqual(posted.filter(to => to === 'flaky@pottery-proof.org').length, 2)
          assert.deepEqual(posted.length, 3)
          assert.deepEqual((await db.prepare("SELECT json_extract(email_json, '$.message.to') AS recipient, status FROM guest_thread_deliveries WHERE message_id = ? ORDER BY recipient")
            .bind(messageId).all()).results, [{ recipient: 'class@example.test', status: 'failed' }, { recipient: 'flaky@pottery-proof.org', status: 'sent' }, { recipient: 'late@pottery-proof.org', status: 'sent' }])
        } finally {
          globalThis.fetch = realFetch
        }
      })

    })


    // A failed message outlives its template: sent again, its guest still reads it filled.
    await db.prepare('DELETE FROM channel_threads WHERE conversation_id = ?').bind(eve.conversation_id).run()
    await deleteMessageTemplate(db, env, manager, welcome.id, welcome.version)
    const resent = await resendScheduledGuestMessage(db, env, manager, providerFailed.id!)
    assert.equal(resent.status, 'sent')
    assert.equal(await db.prepare('SELECT m.body FROM scheduled_guest_messages s JOIN messages m ON m.id = s.message_id WHERE s.id = ?').bind(providerFailed.id).first('body'), 'Hey Eve, thanks for booking.')

    // A message that fails while it is planned alerts the business: here the day before arrival skips 02:30. The dates may already be held, which is beside the point.
    const secondSundayOfMarch = (year: number) => { const first = new Date(Date.UTC(year, 2, 1)); return addLocalDays(first.toISOString().slice(0, 10), (7 - first.getUTCDay()) % 7 + 7) }
    const thisYear = new Date().getUTCFullYear()
    const springForward = secondSundayOfMarch(thisYear) > addLocalDays(localDateAt(new Date(), zone), 2) ? secondSundayOfMarch(thisYear) : secondSundayOfMarch(thisYear + 1)
    const gus = await createStay(db, env, manager, { product_id: cabin.id, idempotency_key: 'gus', check_in_date: addLocalDays(springForward, 1), check_out_date: addLocalDays(springForward, 2), adults: 1, guest_name: 'Gus', guest_email: 'gus@example.test', total_minor: 15_000, overbooking: true })
    await queue.drain(env, 'stay.changed')
    const alerts = () => db.prepare("SELECT count(*) AS n FROM guest_thread_deliveries WHERE purpose = 'owner_alert'").first<number>('n')
    const early = await saveMessageTemplate(db, env, manager, null, { title: 'Early note', body: 'Safe travels.', schedule: { trigger: 'check_in', offset_days: -1, local_time: '02:30', product_ids: [cabin.id] } })
    assert.equal((await planned(gus.id, early.id))?.error_code, 'SCHEDULE_TIME_DOES_NOT_EXIST')
    const before = (await alerts())!
    await queue.runNext(env, 'message.not_delivered')
    assert.ok((await alerts())! > before)
  } finally {
    await runtime.dispose()
  }
})

import { PLATFORM_MESSAGE_AUTHOR_KIND } from '../../shared/messages-contract.ts'
import { verifyFileLink } from '../../server/utils/private-media.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3 } from 'h3'
import sharp from 'sharp'
import { captureEvents } from './support/events.ts'
import { createProduct } from '../../server/utils/product-management.ts'
import { applyChannelBooking, type ChannelBooking } from '../../server/domain/stays.ts'
import { backfillChannexMessages, mirrorChannexMessageEvent, mirrorChannexThread } from '../../server/domain/guest-threads/channel-messages.ts'
import { sendGuestThreadReply, sendScheduledGuestReply } from '../../server/domain/guest-threads/operations.ts'
import { conversationPageFor } from './support/conversation-page.ts'
import { listConversations } from '../../server/domain/guest-threads/repository.ts'
import { MEMBER_REPLY_EVENT, appendMessage, assertConversationAccess, resolveConversationAccess, type MessageRow } from '../../server/domain/conversations.ts'
import { sendConversationMessage } from '../../server/domain/send-conversation-message.ts'
import { setListingAccess } from '../../server/domain/conversation-participants.ts'
import { createDeliveryReceipt } from '../../server/domain/guest-threads/deliveries.ts'
import { getGuestRequest } from '../../server/domain/requests.ts'
import { registerDevice } from '../../server/domain/devices.ts'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import webhookRoute from '../../server/api/integrations/channex/webhook.post.ts'
import { joinedMemberPrincipal, memberAccessPrincipal } from '../../server/utils/member-access.ts'
import { applySchema } from './support/schema.ts'

const ORG = 'org', OWNER = 'owner'
const hostConversation = (db: D1Database, env: CloudflareEnv, id: string) => conversationPageFor(db, env, memberAccessPrincipal({ userId: OWNER, organizationId: ORG, role: 'owner' }, { env }), id)
const hostMessages = async (db: D1Database, env: CloudflareEnv, id: string) => (await hostConversation(db, env, id)).entries.filter(entry => entry.type === 'message')
const recordedMessages = async (db: D1Database, id: string) => (await db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND organization_id = ? ORDER BY sequence').bind(id, ORG).all<MessageRow>()).results
const NOW = '2026-10-16T00:00:00.000Z'
const RAW = '2026-10-15T23:12:00.123456'
/**
 * A real photo, what a guest's Airbnb attachment is once downloaded. AVIF is the
 * photo type the media store keeps in R2; JPEG and PNG go to Cloudflare Images,
 * which only production configures.
 */
const GUEST_PHOTO = Uint8Array.from(await sharp({ create: { width: 4, height: 3, channels: 3, background: '#16a34a' } }).avif().toBuffer())
const code = (expected: string) => (error: unknown) => (error as { data?: { code?: string } }).data?.code === expected

class Provider {
  threadId = 'thread'
  channelId = 'channel'
  otaThreadId?: string
  bookingId: string | null = null
  propertyId = 'property'
  /** Booking revisions Channex has not had acknowledged: what a conversation naming an unlanded booking lands first. */
  pendingRevisions: Array<{ id: string; attributes: Record<string, unknown> }> = []
  acked: string[] = []
  empty = false
  uncertain = false
  refuseAttachment = false
  attachmentNetworkFailure = false
  refuseMessage = false
  airbnbUnavailable = false
  replyAt = RAW
  sends = 0
  uploads: Array<{ file: string; file_name: string; file_type: string }> = []
  images = new Map<string, Uint8Array<ArrayBuffer>>()
  imageReads = 0
  refuseImageRead = false
  onSend?: () => void
  holdReply?: Promise<void>
  /** The files Channex serves behind its attachment links, by path: the guest's photo, and each photo uploaded with a reply. */
  files = new Map<string, Uint8Array<ArrayBuffer>>([['/attachment/file', GUEST_PHOTO]])
  fileReads: string[] = []
  historyReads = 0
  messages = [this.message('first', 'guest', 'Hello'), this.message('second', 'system', null, ['/attachment/file'])]

  thread() {
    return { id: this.threadId, type: 'message_thread', attributes: { title: 'Conversation supplied by Airbnb', provider: 'AirBNB', is_closed: false, message_count: this.messages.length, inserted_at: RAW, updated_at: RAW, ota_message_thread_id: this.otaThreadId },
      relationships: { property: { data: { type: 'property', id: this.propertyId } }, channel: { data: { type: 'channel', id: this.channelId } }, booking: { data: this.bookingId === null ? null : { type: 'booking', id: this.bookingId } } } }
  }

  message(id: string, sender: string, text: string | null, attachments: string[] = [], at = RAW) {
    return { id, type: 'message', attributes: { sender, message: text, attachments, inserted_at: at, updated_at: at, meta: sender === 'system' ? { inquiry: true } : null },
      relationships: { message_thread: { data: { type: 'message_thread', id: this.threadId } } } }
  }

  messageWebhook(message: ReturnType<Provider['message']>) {
    const { sender, message: body, meta, attachments, inserted_at } = message.attributes
    return {
      event: 'message', property_id: this.propertyId, timestamp: inserted_at,
      payload: { id: message.id, property_id: this.propertyId, message_thread_id: this.threadId, sender, message: body, meta, attachments },
    }
  }

  fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const method = init.method ?? 'GET'
    const json = (body: unknown) => Response.json(body)
    if (url.hostname === 'api.cloudflare.com') {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-images-key')
      if (method === 'POST' && url.pathname === '/client/v4/accounts/account-proof/images/v1') {
        assert.ok(init.body instanceof FormData)
        const file = init.body.get('file'), id = init.body.get('id')
        assert.ok(file instanceof File)
        assert.equal(typeof id, 'string')
        this.images.set(id as string, new Uint8Array(await file.arrayBuffer()))
        return json({ result: { id } })
      }
      const blob = url.pathname.match(/^\/client\/v4\/accounts\/account-proof\/images\/v1\/([^/]+)\/blob$/)
      if (method === 'GET' && blob) {
        this.imageReads += 1
        const bytes = this.images.get(decodeURIComponent(blob[1]!))
        return this.refuseImageRead || !bytes ? new Response('Image unavailable', { status: 404 }) : new Response(bytes)
      }
    }
    if (method === 'POST' && ['/api/v1/restrictions', '/api/v1/availability'].includes(url.pathname)) return json({ data: [{ id: crypto.randomUUID(), type: 'task' }], meta: { message: 'Success', warnings: [] } })
    if (method === 'GET' && url.pathname === '/api/v1/message_threads') return json({ data: this.empty ? [] : [this.thread()], meta: { total: this.empty ? 0 : 1 } })
    if (method === 'GET' && url.pathname === `/api/v1/message_threads/${this.threadId}`) return json({ data: this.thread() })
    // Bookings reach Blawby as revisions only; a booking read by id is not answered.
    if (method === 'GET' && url.pathname === '/api/v1/booking_revisions/feed') {
      assert.equal(url.searchParams.get('filter[property_id]'), this.propertyId)
      const pending = this.pendingRevisions.filter(revision => !this.acked.includes(revision.id))
      return json({ data: pending.map(revision => ({ ...revision, type: 'booking_revision' })), meta: { total: pending.length } })
    }
    const ack = url.pathname.match(/^\/api\/v1\/booking_revisions\/([^/]+)\/ack$/)
    if (method === 'POST' && ack) { this.acked.push(ack[1]!); return json({ meta: { message: 'Success' } }) }
    if (method === 'GET' && url.pathname === `/api/v1/message_threads/${this.threadId}/messages`) {
      this.historyReads += 1
      assert.equal(url.searchParams.get('order[inserted_at]'), 'asc')
      return json({ data: this.messages, meta: { total: this.messages.length } })
    }
    if (method === 'POST' && url.pathname === '/api/v1/attachments') {
      const body = JSON.parse(String(init.body)) as { attachment: { file: string; file_name: string; file_type: string } }
      this.uploads.push(body.attachment)
      if (!this.refuseAttachment && !this.attachmentNetworkFailure) this.files.set(`/api/v1/attachments/photo-${this.uploads.length}`, Uint8Array.from(Buffer.from(body.attachment.file, 'base64')))
      if (this.refuseAttachment) return Response.json({ errors: { code: 'not_supported', title: 'Attachment refused' } }, { status: 422 })
      if (this.attachmentNetworkFailure) throw new TypeError('The attachment upload connection ended without an answer')
      return json({ data: { id: `photo-${this.uploads.length}`, type: 'attachment' } })
    }
    // An attachment link answers with the file itself once Channex's redirect to its signed download is followed.
    const file = method === 'GET' && url.hostname === 'channex.test' ? this.files.get(url.pathname) : undefined
    if (file) { this.fileReads.push(url.pathname); return new Response(file, { headers: { 'content-type': 'application/octet-stream' } }) }
    if (method === 'POST' && url.pathname === `/api/v1/message_threads/${this.threadId}/messages`) {
      this.sends += 1
      if (this.refuseMessage) return Response.json({ errors: { code: 'not_supported', title: 'Message refused' } }, { status: 422 })
      const body = JSON.parse(String(init.body)) as { message: { message?: string; attachment_id?: string } }
      if (body.message.attachment_id) assert.deepEqual(Object.keys(body.message), ['attachment_id'])
      const sent = this.message(`accepted-${this.sends}`, 'property', body.message.message ?? null, body.message.attachment_id ? [`attachments/${body.message.attachment_id}`] : [], this.replyAt)
      this.messages.push(sent)
      this.onSend?.()
      if (this.holdReply) await this.holdReply
      if (this.uncertain) throw new TypeError('The connection ended after the provider accepted the write')
      if (this.airbnbUnavailable) return Response.json({ errors: { error_code: 500, error_message: 'Airbnb could not complete the request' } }, { status: 422 })
      return json({ data: sent })
    }
    throw new Error(`Unexpected provider boundary: ${method} ${url.pathname}`)
  }
}

async function boot() {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'channel-messages-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, AI: { type: 'ai' }, ORGANIZATION_CACHE: { type: 'kv' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'channel-messages-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Org', 'org', 'org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', ?, 'America/Denver')`).bind(ORG, NOW).run()
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Owner', 'owner@example.test', 1, 0, 0)").bind(OWNER).run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('owner-member', ?, ?, 'owner', 0)").bind(ORG, OWNER).run()
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
      VALUES ('location', ?, 'cabin', 'Cabin', 'active', 'America/Denver', ?, ?)`).bind(ORG, NOW, NOW).run()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: captureEvents().binding, MEDIA_BASE_URL: 'https://media.example.test', CHANNEX_BASE_URL: 'https://channex.test/api/v1', CHANNEX_API_KEY: 'test-provider-key', BETTER_AUTH_SECRET: 'stay-billing-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_no_provider_requests', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'member-reply-proof', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } as CloudflareEnv
    const home = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Cabin', variants: [{ name: 'Cabin', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'location', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'owner-member' },
    } })
    await db.prepare(`INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES (?, ?, 'channex', 'property', 'room', 'rate', 'complete', 1)`).bind(ORG, home.id).run()
    await db.prepare(`INSERT INTO product_airbnb_listings (organization_id, product_id, listing_id, channel_id, import_stage, enabled)
      VALUES (?, ?, 'listing', 'channel', 'complete', 1)`).bind(ORG, home.id).run()
    return { runtime, db, env, productId: home.id }
  } catch (error) { await runtime.dispose(); throw error }
}

function booking(id = 'booking'): ChannelBooking {
  return { provider: 'channex', external_booking_id: id, channel_booking_id: 'Airbnb-booking', channel: 'airbnb', revision_id: 'revision', provider_updated_at: '2026-10-16T00:00:00Z',
    cancelled: false, check_in_date: '2027-01-01', check_out_date: '2027-01-03', adults: 2, children: 0, infants: 0,
    guest_name: 'Actual', guest_surname: 'Guest', guest_email: null, guest_phone: null, total_minor: 30_000, currency: 'USD' }
}

/** A member reply these tests expect to complete reports nothing; a report fails the test with its error. */

test('empty greenfield collections are valid; inquiries mirror into the canonical inbox without invented guest contact or clock', async () => {
  const { runtime, db, env, productId } = await boot()
  const provider = new Provider(), realFetch = globalThis.fetch
  globalThis.fetch = provider.fetch as typeof fetch
  try {
    provider.empty = true
    assert.deepEqual(await backfillChannexMessages(db, env, 'property', ORG), { threads: 0 })
    assert.equal(await db.prepare('SELECT count(*) FROM conversations').first('count(*)'), 0)
    provider.empty = false
    const app = new H3()
    app.post('/api/integrations/channex/webhook', webhookRoute)
    const webhookSecret = 'fixture-webhook-secret'
    const receive = (event: object) => app.request(Object.assign(new Request('https://proof.example/api/integrations/channex/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-channex-webhook-secret': webhookSecret },
      body: JSON.stringify(event),
    }), { runtime: { name: 'cloudflare', cloudflare: { env: { ...env, CHANNEX_WEBHOOK_SECRET: webhookSecret } } } }))
    const [guest, photoMessage] = provider.messages
    // A verified webhook already carries the guest’s words. The thread listing has no messages yet.
    provider.messages = []
    const historyReads = provider.historyReads
    const event = provider.messageWebhook(guest!)
    const mismatched = await receive({ ...event, payload: { ...event.payload, property_id: 'another-property' } })
    assert.equal(mismatched.status, 400)
    const disconnected = await receive({ ...event, property_id: 'unmapped-property', payload: { ...event.payload, property_id: 'unmapped-property' } })
    assert.equal(disconnected.status, 200)
    assert.deepEqual(await disconnected.json(), { status: 'ignored_disconnected' })
    assert.equal(await db.prepare('SELECT count(*) FROM channel_threads').first('count(*)'), 0)
    const imported = await receive(event)
    assert.equal(imported.status, 200)
    assert.equal((await imported.json() as { status: string }).status, 'mirrored')
    assert.equal((await receive(event)).status, 200)
    assert.equal(await db.prepare("SELECT count(*) FROM messages WHERE dedupe_key = 'channex-message:first'").first('count(*)'), 1)
    assert.equal(provider.historyReads, historyReads)
    const photoEvent = provider.messageWebhook(photoMessage!)
    assert.equal((await receive(photoEvent)).status, 200)
    assert.equal(provider.historyReads, historyReads)
    provider.messages = [guest!, photoMessage!]
    const rows = await listConversations(db, ORG, { userId: OWNER, type: 'stay', mailbox: 'current' })
    assert.equal(rows.length, 1)
    // An unbooked Airbnb conversation with no guest name reads as the title Airbnb gave it, on the home it was asked about, with no dates invented.
    // The guest's mirrored words are from someone else, so the conversation is unread until the owner opens it.
    assert.deepEqual({ ...rows[0]!, time: undefined }, { id: rows[0]!.id, kind: 'guest', title: 'Conversation supplied by Airbnb', avatar_initial: 'C', image_url: null, channel: 'airbnb', home: 'Cabin', when: null,
      preview: 'Sent a photo', preview_from: 'Airbnb Support', time: undefined, unread: true, markable: true })
    assert.deepEqual(await listConversations(db, ORG, { userId: OWNER, type: 'stay', mailbox: 'past' }), [])
    assert.equal(await db.prepare('SELECT product_id FROM channel_threads WHERE conversation_id = ?').bind(rows[0]!.id).first('product_id'), productId)
    const thread = (await getGuestRequest(db, rows[0]!.id, ORG))!
    assert(thread.kind === 'booking')
    assert.deepEqual([thread.booking_id, thread.payload.guest.email, thread.payload.guest.phone, thread.payload.guest.name, thread.payload.participant?.title], [null, null, null, null, 'Conversation supplied by Airbnb'])
    const entries = await recordedMessages(db, rows[0]!.id)
    assert.deepEqual(entries.map(entry => [entry.body, entry.author_kind, JSON.parse(entry.payload_json).provider_inserted_at]), [['Hello', 'guest', RAW], [null, PLATFORM_MESSAGE_AUTHOR_KIND, RAW]])
    const detail = await hostConversation(db, env, rows[0]!.id)
    assert(detail.conversation.kind === 'guest')
    assert.deepEqual([detail.conversation.booking_id, detail.conversation.composer, detail.conversation.title], [null, { channel: 'airbnb' }, 'Cabin'])
    const visible = detail.entries.filter(entry => entry.type === 'message')
    // Airbnb's photo is read once when the message lands and kept as the business's own media, placed on that message, privately.
    assert.deepEqual(provider.fileReads, ['/attachment/file'])
    const stored = await db.prepare(`SELECT ma.id, ma.r2_key, ma.public_url FROM media_assets ma JOIN media_placements mp ON mp.asset_id = ma.id AND mp.organization_id = ma.organization_id
      WHERE mp.owner_type = 'message' AND mp.owner_id = ? AND mp.slot = 'attachments' AND mp.status = 'active' AND ma.status = 'active'`).bind(entries[1]!.id).all<{ id: string; r2_key: string; public_url: string | null }>()
    assert.equal(stored.results.length, 1)
    const photo = stored.results[0]!
    // A conversation's photo has no public URL and nothing in the public bucket, whose domain serves anyone.
    assert.equal(photo.public_url, null)
    assert.equal(await (await runtime.getR2Bucket('MEDIA_BUCKET')).get(photo.r2_key), null)
    const kept = await (await runtime.getR2Bucket('PRIVATE_MEDIA_BUCKET')).get(photo.r2_key)
    assert.ok(kept)
    assert.deepEqual(new Uint8Array(await kept.arrayBuffer()), GUEST_PHOTO)
    // The thread gives its reader a link the media route accepts for this photo only.
    const [shown] = visible.find(entry => entry.id === entries[1]!.id)!.photos
    const link = new URL(shown!.url)
    assert.deepEqual([shown!.id, link.origin, link.pathname], [photo.id, 'https://proof.example', `/api/media/${photo.id}`])
    assert.equal(await verifyFileLink(env, photo.id, link.searchParams.get('exp'), link.searchParams.get('sig')), true)
    assert.equal(await verifyFileLink(env, 'another-asset', link.searchParams.get('exp'), link.searchParams.get('sig')), false)
    assert.equal(visible.some(entry => entry.photos.some(item => item.url.startsWith('https://channex.test/'))), false, 'no Channex link reaches the conversation')
    assert.notEqual(entries[0]!.occurred_at, RAW)
    assert.equal(await db.prepare('SELECT count(*) FROM bookings').first('count(*)'), 0)
    // The host has a seat from creation. Another member's booking duties cannot grant one.
    const principal = (userId: string, role: string) => memberAccessPrincipal({ userId, organizationId: ORG, role }, { env })
    await assertConversationAccess(db, principal(OWNER, 'owner'), rows[0]!.id)
    await assertConversationAccess(db, principal(OWNER, 'member'), rows[0]!.id)
    await assert.rejects(assertConversationAccess(db, principal('unassigned-user', 'member'), rows[0]!.id), code('THREAD_NOT_FOUND'))
    await mirrorChannexThread(db, env, 'thread', 'property')
    assert.equal(await db.prepare('SELECT count(*) FROM messages').first('count(*)'), 2)
    // Mirrored again, the message finds its photo already placed: nothing is downloaded or stored twice.
    assert.deepEqual(provider.fileReads, ['/attachment/file'])
    assert.equal(await db.prepare("SELECT count(*) FROM media_placements WHERE owner_type = 'message'").first('count(*)'), 1)
    assert.equal(await db.prepare('SELECT count(*) FROM media_assets').first('count(*)'), 1)
    provider.propertyId = 'another-property'
    await assert.rejects(mirrorChannexThread(db, env, 'thread', 'property'), code('INVALID_PROVIDER_RESPONSE'))
    assert.equal(await db.prepare('SELECT count(*) FROM conversations').first('count(*)'), 1)
    provider.propertyId = 'property'
    // Channex moves a recorded message's updated_at; its id still names the message the conversation has.
    provider.messages[0]!.attributes.updated_at = '2026-12-01T00:00:00.000000'
    await mirrorChannexThread(db, env, 'thread', 'property')
    assert.equal(await db.prepare('SELECT count(*) FROM messages').first('count(*)'), 2)
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('a guest who wrote before booking keeps one conversation: the reservation\'s own joins the inquiry\'s, nothing discarded', async () => {
  const { runtime, db, env, productId } = await boot()
  const provider = new Provider(), realFetch = globalThis.fetch
  globalThis.fetch = provider.fetch as typeof fetch
  try {
    // The inquiry: Airbnb's conversation before any booking.
    await mirrorChannexThread(db, env, 'thread', 'property')
    const inquiry = (await db.prepare('SELECT conversation_id AS conversation_id FROM channel_threads').first<string>('conversation_id'))!
    // The reservation lands with its own conversation, opened by the channel.
    const stay = await applyChannelBooking(db, env, ORG, productId, booking())
    assert.notEqual(stay.conversation_id, inquiry)
    // A receipt the inquiry already holds stays with its message.
    const historical = await appendMessage(db, { conversationId: inquiry, authorKind: 'member', authorUserId: OWNER, body: 'Recorded history', channel: 'email', dedupeKey: 'history' })
    const receipt = await createDeliveryReceipt(db, { subject: { messageId: historical.id }, channel: 'email', provider: 'resend', purpose: 'member_reply', idempotencyKey: 'historical-delivery' })
    const ledger = async (id: string) => (await db.prepare('SELECT event_name, author_kind FROM messages WHERE conversation_id = ? ORDER BY sequence').bind(id).all<{ event_name: string | null; author_kind: string }>()).results
    const before = [...await ledger(inquiry), ...await ledger(stay.conversation_id)]
    // Airbnb assigns the conversation to the booking.
    provider.bookingId = 'booking'
    await mirrorChannexMessageEvent(db, env, { event: 'message_thread_booking_assigned', property_id: 'property', payload: { booking_id: 'booking', message_thread_id: 'thread' } })
    assert.deepEqual(await db.prepare("SELECT c.id AS conversation_id FROM bookings b JOIN conversations c ON c.booking_id = b.id AND c.kind = 'booking' WHERE b.id = ?").bind(stay.id).first(), { conversation_id: inquiry })
    assert.deepEqual(await db.prepare('SELECT id FROM conversations').all().then(rows => rows.results), [{ id: inquiry }])
    // Every entry of both timelines is in the one conversation, the reservation's after the inquiry's.
    assert.deepEqual(await ledger(inquiry), before)
    assert.equal(await db.prepare('SELECT message_id FROM guest_thread_deliveries WHERE id = ?').bind(receipt.id).first('message_id'), historical.id)
    const request = (await getGuestRequest(db, inquiry, ORG))!
    const detail = (await hostConversation(db, env, inquiry)).conversation
    assert(request.kind === 'booking')
    assert(detail.kind === 'guest')
    assert.deepEqual([request.payload.guest.name, request.payload.participant?.title, detail.booking_id], ['Actual Guest', 'Conversation supplied by Airbnb', stay.id])
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('an Airbnb alteration to another listing keeps one confirmed stay and one conversation: the old booking\'s cancellation and replayed history change nothing', async () => {
  const { runtime, db, env, productId } = await boot()
  const provider = new Provider(), realFetch = globalThis.fetch
  globalThis.fetch = provider.fetch as typeof fetch
  try {
    const sky = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Sky', variants: [{ name: 'Sky', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'location', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'owner-member' },
    } })
    await db.prepare(`INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES (?, ?, 'channex', 'property-sky', 'room-sky', 'rate-sky', 'complete', 1)`).bind(ORG, sky.id).run()
    await db.prepare(`INSERT INTO product_airbnb_listings (organization_id, product_id, listing_id, channel_id, import_stage, enabled)
      VALUES (?, ?, 'listing-sky', 'channel', 'complete', 1)`).bind(ORG, sky.id).run()
    const history = () => [provider.message(`${provider.threadId}-1`, 'guest', 'Can we switch homes?', [], '2026-10-15T17:36:13.000000'),
      provider.message(`${provider.threadId}-2`, 'property', 'Yes, I sent the change', [], '2026-10-16T19:48:34.000000')]
    provider.threadId = 'thread-cabin'
    provider.bookingId = 'booking-cabin'
    provider.messages = history()
    const stay = await applyChannelBooking(db, env, ORG, productId, booking('booking-cabin'))
    await mirrorChannexMessageEvent(db, env, { event: 'message_thread_booking_assigned', property_id: 'property', payload: { booking_id: 'booking-cabin', message_thread_id: 'thread-cabin' } })
    const conversation = stay.conversation_id
    // The host answered through Blawby; Channex holds that reply under the id it returned.
    await appendMessage(db, { conversationId: conversation, authorKind: 'member', authorUserId: OWNER, body: 'Sent through Blawby', channel: 'airbnb',
      eventName: MEMBER_REPLY_EVENT, dedupeKey: 'blawby-reply', occurredAt: '2026-10-16T20:00:00.000Z' })
    const before = await recordedMessages(db, conversation)
    assert.equal(before.length, 3)

    // Airbnb moves the reservation: Channex books it on Sky, then cancels the Cabin booking 200 ms later.
    const moved = await applyChannelBooking(db, env, ORG, sky.id, { ...booking('booking-sky'), revision_id: 'revision-sky', provider_updated_at: '2026-10-17T01:08:47.577271Z' })
    assert.deepEqual([moved.id, moved.product_id, moved.status], [stay.id, sky.id, 'confirmed'])
    const cancelled = await applyChannelBooking(db, env, ORG, productId, { ...booking('booking-cabin'), revision_id: 'revision-cabin-cancel', provider_updated_at: '2026-10-17T01:08:47.777520Z', cancelled: true })
    assert.equal(cancelled.applied, false)
    assert.deepEqual(await db.prepare('SELECT product_id, status, external_booking_id FROM bookings WHERE id = ?').bind(stay.id).first(),
      { product_id: sky.id, status: 'confirmed', external_booking_id: 'booking-sky' })

    // Channex opens the same Airbnb conversation again on Sky, its history under new message ids.
    provider.threadId = 'thread-sky'
    provider.propertyId = 'property-sky'
    provider.bookingId = 'booking-sky'
    provider.messages = [...history(), provider.message('thread-sky-3', 'property', 'Sent through Blawby', [], '2026-10-16T20:00:02.000000')]
    await mirrorChannexMessageEvent(db, env, { event: 'message_thread_booking_assigned', property_id: 'property-sky', payload: { booking_id: 'booking-sky', message_thread_id: 'thread-sky' } })
    assert.deepEqual(await db.prepare("SELECT id FROM conversations WHERE kind = 'booking'").all().then(rows => rows.results), [{ id: conversation }])
    assert.deepEqual(await db.prepare('SELECT external_thread_id, product_id, conversation_id, moved_from_thread_id FROM channel_threads').all().then(rows => rows.results),
      [{ external_thread_id: 'thread-sky', product_id: sky.id, conversation_id: conversation, moved_from_thread_id: 'thread-cabin' }])
    assert.deepEqual((await recordedMessages(db, conversation)).map(message => message.id), before.map(message => message.id))
    const ids = (await hostConversation(db, env, conversation)).entries.map(entry => entry.id)
    assert.equal(new Set(ids).size, ids.length)
    // The Cabin thread Channex closed stays listed on its property; mirroring it again opens nothing.
    assert.deepEqual(await mirrorChannexThread(db, env, 'thread-cabin', 'property'), { status: 'moved', conversation_id: conversation })
    assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE kind = 'booking'").first('n'), 1)
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('a transferred Airbnb inquiry keeps one inbox conversation and its original message when Channex replays it under a new ID', async () => {
  const { runtime, db, env, productId } = await boot()
  const provider = new Provider(), realFetch = globalThis.fetch
  const sourceThread = crypto.randomUUID(), sourceChannel = crypto.randomUUID()
  const property = crypto.randomUUID(), channel = crypto.randomUUID(), otherChannel = crypto.randomUUID()
  const otaThread = 'airbnb-inquiry-123'
  const routed = { ...env, CHANNEX_BASE_URL: 'https://staging.channex.io/api/v1', CHANNEX_PRODUCTION_ROUTE: JSON.stringify({
    group_id: crypto.randomUUID(), primary_group_id: crypto.randomUUID(), property_ids: [property], source_channel_id: sourceChannel, channel_id: channel,
    api_key: 'production-test-provider-key', webhook_secret: 'test-destination-webhook-secret',
    inquiries: [{ property_id: property, ota_thread_id: otaThread, source_thread_id: sourceThread }],
  }) }
  let destination = false
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    assert.equal(url.hostname, destination ? 'app.channex.io' : 'staging.channex.io')
    assert.equal(new Headers(init?.headers).get('user-api-key'), destination ? 'production-test-provider-key' : env.CHANNEX_API_KEY)
    return provider.fetch(input, init)
  }
  try {
    await db.prepare('UPDATE product_airbnb_listings SET channel_id = ? WHERE product_id = ?').bind(sourceChannel, productId).run()
    provider.threadId = sourceThread
    provider.channelId = sourceChannel
    provider.otaThreadId = otaThread
    provider.messages = [provider.message('source-opening', 'guest', 'Is the cabin available?')]
    const original = await mirrorChannexThread(db, routed, sourceThread, 'property')
    assert.equal(original.status, 'mirrored')
    if (original.status !== 'mirrored') throw new Error('Expected the source inquiry to mirror')
    const [opening] = await recordedMessages(db, original.conversation_id)
    assert.ok(opening)

    await db.batch([
      db.prepare('UPDATE product_channel_mappings SET property_id = ? WHERE product_id = ?').bind(property, productId),
      db.prepare('UPDATE product_airbnb_listings SET channel_id = ? WHERE product_id = ?').bind(channel, productId),
      db.prepare(`INSERT INTO product_airbnb_listings (organization_id, product_id, listing_id, channel_id, import_stage, enabled)
        VALUES (?, ?, 'another-listing', ?, 'complete', 1)`).bind(ORG, productId, otherChannel),
    ])
    destination = true
    provider.threadId = crypto.randomUUID()
    provider.propertyId = property
    provider.channelId = channel
    provider.messages = [provider.message('destination-opening', 'guest', 'Is the cabin available?'),
      provider.message('destination-followup', 'guest', 'Can we bring a dog?', [], '2026-10-16T09:10:00.000000')]
    provider.otaThreadId = undefined
    await assert.rejects(mirrorChannexThread(db, routed, provider.threadId, property), { data: { code: 'INVALID_PROVIDER_RESPONSE', field: 'attributes.ota_message_thread_id' } })

    provider.otaThreadId = otaThread
    provider.channelId = otherChannel
    await assert.rejects(mirrorChannexThread(db, routed, provider.threadId, property), { data: { code: 'INVALID_PROVIDER_RESPONSE', field: 'relationships.channel' } })
    assert.deepEqual(await db.prepare('SELECT external_thread_id, conversation_id FROM channel_threads').all().then(rows => rows.results),
      [{ external_thread_id: sourceThread, conversation_id: original.conversation_id }])

    provider.channelId = channel
    await mirrorChannexThread(db, routed, provider.threadId, property)
    await mirrorChannexThread(db, routed, provider.threadId, property)
    assert.deepEqual(await db.prepare('SELECT external_thread_id, moved_from_thread_id, conversation_id, external_booking_id FROM channel_threads').all().then(rows => rows.results),
      [{ external_thread_id: provider.threadId, moved_from_thread_id: sourceThread, conversation_id: original.conversation_id, external_booking_id: null }])
    const messages = await recordedMessages(db, original.conversation_id)
    assert.deepEqual(messages.map(message => message.body), ['Is the cabin available?', 'Can we bring a dog?'])
    assert.equal(messages[0]?.id, opening.id)
    const inbox = await listConversations(db, ORG, { userId: OWNER, type: 'stay', mailbox: 'current' })
    assert.deepEqual(inbox.map(row => [row.id, row.preview]), [[original.conversation_id, 'Can we bring a dog?']])
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('guest and Support messages honor the selected delivery channels', async t => {
  const { runtime, db, env } = await boot()
  const provider = new Provider()
  const signingKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const privateKey = Buffer.from(await crypto.subtle.exportKey('pkcs8', signingKey.privateKey)).toString('base64')
  const pushEnv = {
    ...env,
    APNS_KEY_ID: 'PILOTKEY01', APNS_TEAM_ID: 'PROOFTEAM1', APNS_BUNDLE_ID: 'com.krabiclaw.app',
    APNS_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${privateKey}\n-----END PRIVATE KEY-----\n`,
  }
  let pushAvailable = true
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init: RequestInit) => {
    if (String(input).startsWith('https://api.sandbox.push.apple.com/')) {
      return new Response(null, { status: pushAvailable ? 200 : 503 })
    }
    return provider.fetch(input, init)
  })
  try {
    await db.prepare("INSERT INTO session (id, expiresAt, token, userId) VALUES ('pilot-session', unixepoch() + 3600, 'pilot-session-token', ?)").bind(OWNER).run()
    await registerDevice(db, { userId: OWNER, sessionId: 'pilot-session', kind: 'apns', token: 'ab'.repeat(32), environment: 'sandbox' })
    await mirrorChannexThread(db, pushEnv, 'thread', 'property')

    for (const [id, sender, accepted, expected] of [
      ['routine', 'guest', true, [{ channel: 'push', status: 'sent' }]],
      ['support', 'agent', true, [{ channel: 'push', status: 'sent' }]],
      ['no-push', 'guest', false, [{ channel: 'push', status: 'failed' }]],
      ['email-preferred', 'guest', true, [{ channel: 'email', status: 'sent' }, { channel: 'push', status: 'sent' }]],
      ['no-device', 'guest', true, []],
      ['routine-email-off', 'guest', true, []],
      ['support-email-off', 'agent', true, []],
    ] as const) {
      pushAvailable = accepted
      if (id === 'email-preferred') {
        await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES (?, 'messages', 1, 0, 1)").bind(OWNER).run()
      }
      if (id === 'no-device') {
        await db.prepare("DELETE FROM user_notification_preferences WHERE user_id = ? AND category = 'messages'").bind(OWNER).run()
        await db.prepare("DELETE FROM session WHERE id = 'pilot-session'").run()
      }
      if (id === 'routine-email-off') {
        await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES (?, 'messages', 0, 0, 1)").bind(OWNER).run()
      }
      const message = provider.message(id, sender, id)
      if (sender === 'agent') message.attributes.meta = { role: 'AGENT' }
      const historyReads = provider.historyReads
      await mirrorChannexMessageEvent(db, pushEnv, provider.messageWebhook(message))
      assert.equal(provider.historyReads, historyReads)
      const { results } = await db.prepare(`SELECT d.channel, d.status FROM guest_thread_deliveries d JOIN messages m ON m.id = d.message_id
        WHERE m.dedupe_key = ? AND d.purpose = 'owner_alert' ORDER BY d.channel`).bind(`channex-message:${id}`).all()
      assert.deepEqual(results, expected)
    }
  } finally {
    await runtime.dispose()
  }
})

test('a Channex reply sends once and repeated requests read its outcome', async () => {
  const { runtime, db, env, productId } = await boot()
  const provider = new Provider(), realFetch = globalThis.fetch
  let releaseRetry: (() => void) | undefined
  globalThis.fetch = provider.fetch as typeof fetch
  try {
    const result = await mirrorChannexThread(db, env, 'thread', 'property')
    assert.equal(result.status, 'mirrored')
    if (result.status !== 'mirrored') throw new Error('Expected mapped inquiry')
    const input = { threadId: result.conversation_id, organizationId: ORG, body: 'Welcome', idempotencyKey: 'accepted', actorUserId: OWNER, env }
    assert.equal((await sendGuestThreadReply(db, input)).ok, true)
    assert.equal((await sendGuestThreadReply(db, input)).ok, true)
    assert.equal(provider.sends, 1)
    assert.deepEqual(await db.prepare("SELECT channel, provider, status, provider_message_id FROM guest_thread_deliveries").first(), { channel: 'airbnb', provider: 'channex', status: 'accepted', provider_message_id: 'accepted-1' })
    // Airbnb's copy of the reply is the reply: it is not stored twice.
    await mirrorChannexThread(db, env, 'thread', 'property')
    assert.equal(await db.prepare('SELECT count(*) FROM messages').first('count(*)'), 3)
    assert.equal((await hostMessages(db, env, result.conversation_id)).length, 3)
    // A scheduled message and its echo are one message, shown as automatic.
    const instructions = 'Your scheduled check-in instructions'
    const scheduled = await sendScheduledGuestReply(db, { threadId: result.conversation_id, organizationId: ORG, body: instructions, idempotencyKey: 'automatic-instructions', env })
    assert.equal(scheduled.outcome.ok, true)
    await mirrorChannexThread(db, env, 'thread', 'property')
    assert.deepEqual((await hostMessages(db, env, result.conversation_id)).filter(entry => entry.body === instructions).map(entry => [entry.id, entry.author, entry.automatic]),
      [[scheduled.messageId, 'Automatic', true]])
    // The app's send reaches Channex on its first request.
    const sendsBeforeApp = provider.sends
    await sendConversationMessage(env, { ...await resolveConversationAccess(db, OWNER, result.conversation_id), userId: OWNER, senderName: 'Owner', body: 'Sent from the app', photos: [], idempotencyKey: 'app-reply-1' })
    assert.equal(provider.sends, sendsBeforeApp + 1)
    assert.equal(await db.prepare("SELECT d.status FROM guest_thread_deliveries d JOIN messages m ON m.id = d.message_id WHERE m.body = 'Sent from the app'").first('status'), 'accepted')
    await assert.rejects(sendGuestThreadReply(db, { ...input, body: 'Changed text' }), code('IDEMPOTENCY_CONFLICT'))
    await assert.rejects(sendGuestThreadReply(db, { ...input, photos: [{ filename: 'file', bytes: new Uint8Array([1]) }] }), code('CHANNEL_PHOTO_MESSAGE_INVALID'))

    // Each way Channex can answer with an error is a failed reply with Channex's error, shown on the conversation.
    for (const [failure, key] of [['refuseMessage', 'refused'], ['airbnbUnavailable', 'upstream'], ['uncertain', 'connection']] as const) {
      Object.assign(provider, { [failure]: true })
      const failedInput = { ...input, body: `Reply that fails: ${key}`, idempotencyKey: key }
      const failed = await sendGuestThreadReply(db, failedInput)
      if (failed.ok || failed.reason !== 'delivery_failed') throw new Error(`Expected a failed reply for ${key}`)
      assert.deepEqual([failed.status, failed.code, failed.retry_with_same_idempotency_key], [502, 'CHANNEL_REPLY_FAILED', false], key)
      const receipt = await db.prepare(`SELECT d.status, d.provider_message_id, d.error FROM guest_thread_deliveries d JOIN messages a ON a.id = d.message_id
        WHERE a.dedupe_key = ?`).bind(`guest-thread-operation:${result.conversation_id}:${key}`).first<{ status: string; provider_message_id: string | null; error: string | null }>()
      assert.deepEqual([receipt?.status, receipt?.provider_message_id], ['failed', null], key)
      assert.ok(receipt?.error, `${key}: Channex's error is recorded`)
      Object.assign(provider, { [failure]: false })
      const sends = provider.sends
      const replay = await sendGuestThreadReply(db, failedInput)
      if (replay.ok || replay.reason !== 'delivery_failed') throw new Error(`Expected the recorded failure for ${key}`)
      assert.equal(replay.message, receipt!.error)
      assert.equal(provider.sends, sends, `no second provider call for ${key}`)
    }
    const refusedEntry = await db.prepare('SELECT id FROM messages WHERE dedupe_key = ?').bind(`guest-thread-operation:${result.conversation_id}:refused`).first<{ id: string }>()
    assert.ok(refusedEntry)
    assert.equal(await db.prepare("SELECT count(*) AS n FROM guest_thread_deliveries d JOIN messages m ON m.id = d.message_id WHERE m.conversation_id = ? AND d.status = 'failed'").bind(result.conversation_id).first('n'), 3)

    // The existing receipt is readable to the cohost while their messaging grant is active.
    const refusedInput = { ...input, body: 'Reply that fails: refused', idempotencyKey: 'refused' }
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('retry-cohost', 'Cohost', 'retry-cohost@example.test', 1, 0, 0)").run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('retry-cohost-member', ?, 'retry-cohost', 'member', 0)").bind(ORG).run()
    const owner = joinedMemberPrincipal({ userId: OWNER, organizationId: ORG, memberId: 'owner-member', role: 'owner' }, { env })
    const grant = { listingId: productId, memberId: 'retry-cohost-member' }
    await setListingAccess(db, env, owner, { ...grant, access: 'messaging' })
    const cohostRetry = { ...refusedInput, actorUserId: 'retry-cohost' }
    await assert.rejects(sendGuestThreadReply(db, cohostRetry), code('IDEMPOTENCY_CONFLICT'))
    assert.deepEqual(await sendGuestThreadReply(db, { ...cohostRetry, retryMessageId: 'missing-message' }),
      { ok: false, status: 404, reason: 'thread_not_found' })
    const explicitRetry = { ...cohostRetry, retryMessageId: refusedEntry.id }
    const sendsBefore = provider.sends
    const recordedFailure = await sendGuestThreadReply(db, explicitRetry)
    assert.equal(recordedFailure.ok, false)
    assert.equal(provider.sends, sendsBefore)
    assert.equal(await db.prepare('SELECT author_user_id FROM messages WHERE id = ?').bind(refusedEntry.id).first('author_user_id'), OWNER)
    await setListingAccess(db, env, owner, { ...grant, access: null })
    assert.deepEqual(await sendGuestThreadReply(db, explicitRetry), { ok: false, status: 404, reason: 'thread_not_found' })
    assert.equal(provider.sends, sendsBefore)

    // Only the request that creates a new message can send it to Channex.
    const fresh = { ...input, body: 'A new reply', idempotencyKey: 'new-concurrent-reply' }
    const started = new Promise<void>(resolve => { provider.onSend = resolve })
    provider.holdReply = new Promise<void>(resolve => { releaseRetry = resolve })
    const concurrent = [sendGuestThreadReply(db, fresh), sendGuestThreadReply(db, fresh)]
    await started
    const duplicate = await Promise.race(concurrent)
    if (duplicate.ok || duplicate.reason !== 'delivery_failed') throw new Error('Expected the outstanding provider result')
    assert.deepEqual([duplicate.status, duplicate.code, duplicate.retry_with_same_idempotency_key], [409, 'CHANNEL_REPLY_FAILED', false])
    releaseRetry!()
    const accepted = (await Promise.all(concurrent)).find(outcome => outcome.ok)
    assert.ok(accepted)
    assert.equal(provider.sends - sendsBefore, 1)
    assert.deepEqual(await db.prepare('SELECT status, provider_message_id, error FROM guest_thread_deliveries WHERE message_id = ?').bind(accepted.message.id).first(),
      { status: 'accepted', provider_message_id: `accepted-${provider.sends}`, error: null })
  } finally { releaseRetry?.(); globalThis.fetch = realFetch; await runtime.dispose() }
})

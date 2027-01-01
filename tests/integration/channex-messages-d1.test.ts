import { addLocalDays } from '../../shared/calendar-date.ts'
import { PLATFORM_MESSAGE_AUTHOR_KIND } from '../../shared/messages-contract.ts'
import { verifyFileLink } from '../../server/utils/private-media.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3 } from 'h3'
import { hashPassword } from 'better-auth/crypto'
import sharp from 'sharp'
import { captureEvents } from './support/events.ts'
import { createProduct } from '../../server/utils/product-management.ts'
import { applyChannelBooking, moveStay, type ChannelBooking } from '../../server/domain/stays.ts'
import { backfillChannexMessages, mirrorChannexMessageEvent, mirrorChannexThread } from '../../server/domain/guest-threads/channel-messages.ts'
import { sendGuestThreadReply, sendScheduledGuestReply } from '../../server/domain/guest-threads/operations.ts'
import { conversationPageFor } from './support/conversation-page.ts'
import { dismissNotDelivered, listConversations } from '../../server/domain/guest-threads/repository.ts'
import { MEMBER_REPLY_EVENT, appendMessage, assertConversationAccess, resolveConversationAccess, type MessageRow } from '../../server/domain/conversations.ts'
import { sendConversationMessage } from '../../server/domain/send-conversation-message.ts'
import { setListingAccess } from '../../server/domain/conversation-participants.ts'
import { createDeliveryReceipt } from '../../server/domain/guest-threads/deliveries.ts'
import { getGuestRequest } from '../../server/domain/requests.ts'
import { setNotificationPreference } from '../../server/domain/notification-preferences.ts'
import { registerDevice } from '../../server/domain/devices.ts'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import webhookRoute from '../../server/api/integrations/channex/webhook.post.ts'
import moveStayRoute from '../../server/api/dashboard/bookings/[booking_id]/home.post.ts'
import selectNightDatesRoute from '../../server/api/dashboard/stay-homes/nights/dates.post.ts'
import { joinedMemberPrincipal, memberAccessPrincipal } from '../../server/utils/member-access.ts'
import { acceptTask, taskViewer, updateTask } from '../../server/domain/tasks.ts'
import { postJobs } from '../../server/domain/cleaner-jobs.ts'
import submitReviewRoute from '../../server/api/dashboard/bookings/[booking_id]/guest-review.post.ts'
import feedbackRoute from '../../server/api/organizations/[organization_id]/tasks/[task_id]/guest-review-feedback.patch.ts'
import { applySchema } from './support/schema.ts'

import { guestReviewQuery, guestReviewState, mirrorChannexGuestReview, saveGuestReviewFeedback, submitGuestReview, syncChannexReviews, type GuestReviewRow } from '../../server/utils/review-management.ts'
import { bound, executeBatch, queryFirst } from '../../server/db/index.ts'
import { prepareToday } from '../../server/domain/today.ts'
import { listOrganizationReviews, setAirbnbReviewVisibility, setReviewStatus, readPublicLocationReviews } from '../../server/utils/organization-reviews.ts'
import { refreshSocialCard } from '../../server/utils/social-card.ts'
import insightsRoute from '../../server/api/dashboard/insights/[section]/[page].get.ts'
import catalogRoute from '../../server/api/dashboard/catalog.get.ts'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen.ts'
import { contentScreenEndpoint } from '../../shared/catalog-routes.ts'
import { getRequestDataMetrics } from '../../server/utils/request-metrics.ts'
import { insightsPageSchema } from '../../shared/insights-contract.ts'
import { loadPublicProductReviews, type PublicProductDetail } from '../../server/utils/public-products.ts'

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
  photoUnavailable = false
  messages = [this.message('first', 'guest', 'Hello'), this.message('second', 'system', null, ['/attachment/file'])]

  thread() {
    return { id: this.threadId, type: 'message_thread', attributes: { title: 'Conversation supplied by Airbnb', provider: 'AirBNB', is_closed: false, message_count: this.messages.length, inserted_at: RAW, updated_at: RAW, ota_message_thread_id: this.otaThreadId },
      relationships: { property: { data: { type: 'property', id: this.propertyId } }, channel: { data: { type: 'channel', id: this.channelId } }, booking: { data: this.bookingId === null ? null : { type: 'booking', id: this.bookingId } } } }
  }

  message(id: string, sender: string, text: string | null, attachments: string[] = [], at = RAW) {
    const meta: Record<string, unknown> | null = sender === 'system' ? { inquiry: true } : null
    return { id, type: 'message', attributes: { sender, message: text, attachments, inserted_at: at, updated_at: at, meta },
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
    if (file) {
      if (this.photoUnavailable) return new Response(null, { status: 503 })
      this.fileReads.push(url.pathname)
      return new Response(file, { headers: { 'content-type': 'application/octet-stream' } })
    }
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
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { constructor(state) { this.storage = state.storage } async fetch(request) { const heard = await this.storage.get("heard") ?? []; if (request.method === "GET") return Response.json(heard); await this.storage.put("heard", [...heard, { path: new URL(request.url).pathname, body: await request.json() }]); return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, AI: { type: 'ai' }, ORGANIZATION_CACHE: { type: 'kv' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'channel-messages-proof', exportName: 'Hub' } },
  } }] })
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    await db.prepare(`INSERT INTO organization (id, name, slug, subdomain, settings_json, theme_id, default_currency, status, onboarding_status, url_structure, vertical, updated_at, timezone)
      VALUES (?, 'Org', 'org', 'org', '{}', 'tenant-theme-v1', 'USD', 'active', 'active', 'flat', 'lodging', ?, 'America/Denver')`).bind(ORG, NOW).run()
    await db.prepare("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('org-en', ?, 'en', 1, 'published')").bind(ORG).run()
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Owner', 'owner@example.test', 1, 0, 0)").bind(OWNER).run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('owner-member', ?, ?, 'owner', 0)").bind(ORG, OWNER).run()
    await db.prepare(`INSERT INTO business_locations (id, organization_id, slug, title, status, timezone, created_at, updated_at)
      VALUES ('location', ?, 'cabin', 'Cabin', 'active', 'America/Denver', ?, ?)`).bind(ORG, NOW, NOW).run()
    const queue = captureEvents()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), EVENTS: queue.binding, MEDIA_BASE_URL: 'https://media.example.test', CHANNEX_BASE_URL: 'https://channex.test/api/v1', CHANNEX_API_KEY: 'test-provider-key', BETTER_AUTH_SECRET: 'stay-billing-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example', NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_no_provider_requests', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'member-reply-proof', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only' } as CloudflareEnv
    const home = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Cabin', variants: [{ name: 'Cabin', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'location', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'owner-member' },
    } })
    await db.prepare(`INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES (?, ?, 'channex', 'property', 'room', 'rate', 'complete', 1)`).bind(ORG, home.id).run()
    await db.prepare(`INSERT INTO product_airbnb_listings (organization_id, product_id, listing_id, channel_id, import_stage, enabled)
      VALUES (?, ?, 'listing', 'channel', 'complete', 1)`).bind(ORG, home.id).run()
    return { runtime, db, env, queue, productId: home.id }
  } catch (error) { await runtime.dispose(); throw error }
}

function booking(id = 'booking'): ChannelBooking {
  return { provider: 'channex', external_booking_id: id, channel_booking_id: 'Airbnb-booking', channel: 'airbnb', revision_id: 'revision', provider_updated_at: '2026-10-16T00:00:00Z',
    cancelled: false, check_in_date: '2027-01-01', check_out_date: '2027-01-03', adults: 2, children: 0, infants: 0,
    guest_name: 'Actual', guest_surname: 'Guest', guest_email: null, guest_phone: null, total_minor: 30_000, currency: 'USD' }
}

/** A stay still to come: a move keeps the nights already slept where they were, and no channel is told about a past night. */
const today = Date.now()
const ahead = (days: number) => new Date(today + days * 86_400_000).toISOString().slice(0, 10)
const upcomingBooking = (): ChannelBooking => ({ ...booking(), check_in_date: ahead(30), check_out_date: ahead(32) })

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
    provider.photoUnavailable = true
    await assert.rejects(mirrorChannexMessageEvent(db, env, photoEvent), { status: 502, data: { code: 'CHANNEL_ATTACHMENT_UNAVAILABLE', field: 'attachments' } })
    assert.equal(await db.prepare('SELECT count(*) FROM channel_threads').first('count(*)'), 1)
    assert.equal(await db.prepare("SELECT count(*) FROM media_placements WHERE owner_type = 'message'").first('count(*)'), 0)
    provider.photoUnavailable = false
    assert.equal((await receive(photoEvent)).status, 200)
    assert.equal(provider.historyReads, historyReads)
    provider.messages = [guest!, photoMessage!]
    const rows = await listConversations(db, ORG, { userId: OWNER, type: 'stay', mailbox: 'current' })
    assert.equal(rows.length, 1)
    // An unbooked Airbnb conversation with no guest name reads as the title Airbnb gave it, on the home it was asked about, with no dates invented.
    // The guest's mirrored words are from someone else, so the conversation is unread until the owner opens it.
    assert.deepEqual({ ...rows[0]!, time: undefined }, { id: rows[0]!.id, kind: 'guest', title: 'Conversation supplied by Airbnb', avatar_initial: 'C', image_url: null, channel: 'airbnb', home: 'Cabin', when: null,
      preview: 'Sent a photo', preview_from: 'Airbnb Support', preview_notice: false, time: undefined, unread: true, markable: true, muted_at: null })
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
    assert.deepEqual(await backfillChannexMessages(db, env, 'property', ORG), { threads: 1 })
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

    await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES (?, 'messages', 1, 0, 0)").bind(OWNER).run()
    // The inquiry can arrive with an older guest message already present. Its own system entry must establish its provenance.
    const bookingDetails = { property_id: 'property', checkin_date: '2027-01-10', checkout_date: '2027-01-13', nights: 3,
      number_of_adults: 2, number_of_children: 0, number_of_infants: 0, number_of_pets: 0,
      guest_name: 'Guest', non_response_at: '2027-01-09T12:00:00Z' }
    const inquiry = { event: 'inquiry', property_id: 'property', payload: {
      property_id: 'property', message_thread_id: 'thread', live_feed_event_id: 'inquiry',
      booking_details: { ...bookingDetails, number_of_adults: 3 },
    } }
    await assert.rejects(mirrorChannexMessageEvent(db, env, inquiry),
      { status: 503, data: { code: 'CHANNEL_MESSAGE_NOT_READY', field: 'payload.live_feed_event_id' } })
    const withoutInquiry = await getGuestRequest(db, thread.id, ORG)
    assert(withoutInquiry?.kind === 'booking')
    assert.equal(withoutInquiry.payload.inquiry, undefined)
    const entry = provider.message('inquiry-message', 'system', 'inquiry')
    provider.messages.push({ ...entry, attributes: { ...entry.attributes,
      meta: { live_feed_event_id: 'inquiry', booking_details: bookingDetails },
    } })
    await mirrorChannexMessageEvent(db, env, inquiry)
    await mirrorChannexMessageEvent(db, env, inquiry)
    const updated = await getGuestRequest(db, thread.id, ORG)
    assert(updated?.kind === 'booking')
    assert.deepEqual(updated.payload.inquiry, { live_feed_event_id: 'inquiry', check_in_date: '2027-01-10', check_out_date: '2027-01-13',
      nights: 3, adults: 2, children: 0, infants: 0, pets: 0, respond_by: '2027-01-09T12:00:00.000Z' })
    assert.equal(await db.prepare('SELECT count(*) FROM messages').first('count(*)'), 3)
    const inquiryReceipts = await db.prepare(`SELECT m.dedupe_key, d.channel FROM guest_thread_deliveries d
      JOIN messages m ON m.id = d.message_id WHERE m.conversation_id = ? AND d.purpose = 'owner_alert'
        AND json_extract(m.payload_json, '$.meta.live_feed_event_id') = ?`).bind(thread.id, 'inquiry').all()
    assert.deepEqual(inquiryReceipts.results, [{ dedupe_key: 'channex-message:inquiry-message', channel: 'email' }])
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('a guest who wrote before booking keeps one conversation: the reservation\'s own joins the inquiry\'s, nothing discarded', async () => {
  const { runtime, db, env, queue, productId } = await boot()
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
    // The reservation's change, queued while it still had its own conversation, tells open inboxes about the one it joined.
    await queue.drain(env, 'stay.changed')
    const heard = await (await env.GUEST_INBOX_HUBS!.get(env.GUEST_INBOX_HUBS!.idFromName(ORG)).fetch('https://guest-inbox.internal/heard')).json() as Array<{ path: string; body: { type: string; conversation_id?: string } }>
    assert.deepEqual(heard.filter(entry => entry.path === '/broadcast' && entry.body.type === 'MESSAGE_UPDATE').map(entry => entry.body.conversation_id), [inquiry])
    // Every entry of both timelines is in the one conversation, the reservation's after the inquiry's.
    assert.deepEqual(await ledger(inquiry), before)
    assert.equal(await db.prepare('SELECT message_id FROM guest_thread_deliveries WHERE id = ?').bind(receipt.id).first('message_id'), historical.id)
    const request = (await getGuestRequest(db, inquiry, ORG))!
    const detail = (await hostConversation(db, env, inquiry)).conversation
    assert(request.kind === 'booking')
    assert(detail.kind === 'guest')
    assert.deepEqual([request.payload.guest.name, request.payload.participant?.title, detail.booking_id], ['Actual Guest', 'Conversation supplied by Airbnb', stay.id])
    // The guest has no account here and is listed all the same, under the name the conversation gives them.
    assert.deepEqual(detail.participants.filter(person => person.role === 'guest'), [{ id: null, name: detail.customer_name, image: null, role: 'guest', title: 'Booker', can_remove: false }])
    assert.deepEqual(detail.participants.filter(person => person.id === OWNER).map(person => person.title), ['Host'])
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
    // The guest's mirrored words are theirs, not Blawby's notice.
    assert.deepEqual(inbox.map(row => [row.id, row.preview, row.preview_notice]), [[original.conversation_id, 'Can we bring a dog?', false]])
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('an Airbnb reservation moved to another home keeps its listing: both stay closed, and its conversation and reservation still find each other', async () => {
  const { runtime, db, env, productId } = await boot()
  const provider = new Provider(), realFetch = globalThis.fetch
  globalThis.fetch = provider.fetch as typeof fetch
  try {
    const lake = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Lake', variants: [{ name: 'Lake', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'location', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'owner-member' },
    } })
    await db.prepare(`INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES (?, ?, 'channex', 'lake-property', 'lake-room', 'lake-rate', 'complete', 1)`).bind(ORG, lake.id).run()
    const stay = await applyChannelBooking(db, env, ORG, productId, upcomingBooking())
    provider.bookingId = 'booking'
    await mirrorChannexThread(db, env, 'thread', 'property')
    const conversation = await db.prepare('SELECT conversation_id FROM channel_threads').first<string>('conversation_id')
    assert.equal(conversation, stay.conversation_id)

    // The host moves the channel's reservation from the dashboard, signed in, as the reservation screen does.
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('owner-credential', ?, 'credential', ?, ?, 0, 0)").bind(OWNER, OWNER, await hashPassword('MoveStayProof123!')).run()
    const login = await createAuth(env).api.signInEmail({ body: { email: 'owner@example.test', password: 'MoveStayProof123!' }, asResponse: true })
    assert.equal(login.status, 200)
    const app = new H3()
    app.post('/api/dashboard/bookings/:booking_id/home', moveStayRoute)
    app.post('/api/dashboard/stay-homes/nights/dates', selectNightDatesRoute)
    const post = (path: string, body: Record<string, unknown>, signedIn = true) => app.request(Object.assign(new Request(`https://proof.example${path}?org=org`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'accept-language': 'en', ...(signedIn ? { authorization: `Bearer ${login.headers.get('set-auth-token')}` } : {}) },
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    // Choosing nights by dates is a member's: someone signed out is refused, the host is sent to the selection.
    const dates = { product_ids: [productId], ranges: [[ahead(60), ahead(61)], [ahead(70), ahead(71)]] }
    assert.equal((await post('/api/dashboard/stay-homes/nights/dates', dates, false)).status, 401)
    const chosen = await post('/api/dashboard/stay-homes/nights/dates', dates)
    assert.equal(chosen.status, 200, await chosen.clone().text())
    // Each start and last night chosen is a range of nights, its end the morning after the last.
    assert.deepEqual(JSON.parse(new URL((await chosen.json() as { to: string }).to, 'https://proof.example').searchParams.get('ranges')!), [[ahead(60), ahead(62)], [ahead(70), ahead(72)]])
    const response = await post(`/api/dashboard/bookings/${stay.id}/home`, { version: stay.version, product_id: lake.id })
    assert.equal(response.status, 200, await response.clone().text())
    assert.equal((await response.json() as { booking: { booking_id: string } }).booking.booking_id, stay.id)
    const moved = (await db.prepare('SELECT product_id, booked_product_id FROM bookings WHERE id = ?').bind(stay.id).first<{ product_id: string; booked_product_id: string | null }>())!
    // The guest sleeps at the lake; the reservation stays on the cabin's listing, which Airbnb booked.
    assert.deepEqual([moved.product_id, moved.booked_product_id], [lake.id, productId])
    const nights = [ahead(30), ahead(31)]
    for (const home of [productId, lake.id]) {
      assert.deepEqual((await db.prepare('SELECT date FROM occupied_stay_nights WHERE organization_id = ? AND product_id = ? ORDER BY date').bind(ORG, home).all()).results.map(row => row.date), nights)
      // Each home's channel is sent those nights again: the cabin's stay closed, the lake's close.
      assert.deepEqual((await db.prepare("SELECT date FROM channel_night_pushes WHERE product_id = ? AND state = 'pending' ORDER BY date").bind(home).all()).results.map(row => row.date), nights)
    }
    // The reservation still opens from its conversation, which records the move and sends the guest nothing.
    const request = (await getGuestRequest(db, stay.conversation_id, ORG))!
    assert(request.kind === 'booking')
    assert.equal(request.booking_id, stay.id)
    const detail = await hostConversation(db, env, stay.conversation_id)
    assert(detail.conversation.kind === 'guest')
    assert.equal(detail.conversation.booking_id, stay.id)
    assert.equal(provider.sends, 0)
    assert.ok(detail.entries.some(entry => entry.type === 'event' && entry.text === 'Moved to Lake'))
    // The guest writes again on Airbnb: the message lands in the same conversation.
    provider.messages.push(provider.message('third', 'guest', 'Is there parking at the lake?'))
    await mirrorChannexThread(db, env, 'thread', 'property')
    assert.ok((await recordedMessages(db, stay.conversation_id)).some(entry => entry.body === 'Is there parking at the lake?'))
    assert.equal(await db.prepare('SELECT count(*) FROM conversations').first('count(*)'), 1)
  } finally { globalThis.fetch = realFetch; await runtime.dispose() }
})

test('Airbnb\'s revisions of a moved reservation reach the listing it was booked on: new dates close both homes, a cancellation frees both', async () => {
  const { runtime, db, env, queue, productId } = await boot()
  const provider = new Provider(), realFetch = globalThis.fetch
  globalThis.fetch = provider.fetch as typeof fetch
  try {
    const lake = await createProduct(db, { env, organizationId: ORG, actor: { actorId: OWNER }, product: {
      kind: 'stay', name: 'Lake', variants: [{ name: 'Lake', prices: [{ unit_amount: 15_000, currency: 'USD' }] }],
      stay: { location_id: 'location', check_in_time: '16:00', check_out_time: '10:00', max_guests: 4, min_nights: 1, assigned_member_id: 'owner-member' },
    } })
    await db.prepare(`INSERT INTO product_channel_mappings (organization_id, product_id, provider, property_id, room_type_id, rate_plan_id, import_stage, enabled)
      VALUES (?, ?, 'channex', 'lake-property', 'lake-room', 'lake-rate', 'complete', 1)`).bind(ORG, lake.id).run()
    const stay = await applyChannelBooking(db, env, ORG, productId, upcomingBooking())
    await moveStay(db, env, { organizationId: ORG, actorId: OWNER, manage: true }, stay.id, { version: stay.version, product_id: lake.id }, 'en')
    await queue.drain(env, 'stay.changed')
    const occupied = async (home: string) => (await db.prepare('SELECT date FROM occupied_stay_nights WHERE organization_id = ? AND product_id = ? ORDER BY date').bind(ORG, home).all()).results.map(row => row.date)
    // What each home's channel was last told about each night, once the revision's change is delivered.
    const told = async (home: string) => Object.fromEntries((await db.prepare("SELECT date, state, json_extract(sent_json, '$.availability') AS availability FROM channel_night_pushes WHERE product_id = ? AND date BETWEEN ? AND ? ORDER BY date")
      .bind(home, ahead(30), ahead(34)).all<{ date: string; state: string; availability: number }>()).results.map(row => [row.date, `${row.state}:${row.availability}`]))

    // Airbnb moves the reservation a night later and lengthens it on the cabin's listing: the guest stays at the lake, and both homes hold the new nights and free the first.
    const changed = await applyChannelBooking(db, env, ORG, productId, { ...upcomingBooking(), revision_id: 'revision-2', provider_updated_at: '2026-10-17T00:00:00Z', check_in_date: ahead(31), check_out_date: ahead(34) })
    assert.deepEqual([changed.product_id, changed.booked_product_id], [lake.id, productId])
    const event = queue.pending.find(item => item.body.type === 'stay.changed')?.body
    assert(event?.type === 'stay.changed')
    assert.deepEqual([event.product_id, event.prior_homes?.map(home => home.product_id)], [lake.id, [productId]])
    await queue.drain(env, 'stay.changed')
    const held = [ahead(31), ahead(32), ahead(33)]
    for (const home of [productId, lake.id]) {
      assert.deepEqual(await occupied(home), held, home)
      assert.deepEqual(await told(home), { [ahead(30)]: 'pushed:1', [ahead(31)]: 'pushed:0', [ahead(32)]: 'pushed:0', [ahead(33)]: 'pushed:0' }, home)
    }

    // The guest cancels on Airbnb: both the lake and the cabin's listing are free again and told so.
    await applyChannelBooking(db, env, ORG, productId, { ...upcomingBooking(), revision_id: 'revision-3', provider_updated_at: '2026-10-18T00:00:00Z', check_in_date: ahead(31), check_out_date: ahead(34), cancelled: true })
    await queue.drain(env, 'stay.changed')
    for (const home of [productId, lake.id]) {
      assert.deepEqual(await occupied(home), [], home)
      assert.deepEqual(await told(home), { [ahead(30)]: 'pushed:1', [ahead(31)]: 'pushed:1', [ahead(32)]: 'pushed:1', [ahead(33)]: 'pushed:1' }, home)
    }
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
      ['email-preferred', 'guest', false, [{ channel: 'email', status: 'sent' }, { channel: 'push', status: 'failed' }]],
      ['email-and-push', 'guest', true, [{ channel: 'email', status: 'sent' }, { channel: 'push', status: 'sent' }]],
      ['no-device', 'guest', true, []],
      ['routine-email-off', 'guest', true, []],
      ['support-email-off', 'agent', true, []],
      // The host's own reply on Airbnb arrives as its own message event and alerts nobody.
      ['host-on-airbnb', 'property', true, []],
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
    assert.deepEqual(await db.prepare("SELECT author_kind, event_name FROM messages WHERE dedupe_key = 'channex-message:host-on-airbnb'").first(), { author_kind: 'member', event_name: 'channel.message_mirrored' })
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
    await dismissNotDelivered(db, { organizationId: ORG, conversationId: result.conversation_id, guard: { sql: '1', params: [] } })
    assert.equal((await hostConversation(db, env, result.conversation_id)).not_delivered, false)
    provider.refuseMessage = true
    assert.partialDeepStrictEqual(await sendGuestThreadReply(db, explicitRetry), { ok: false, code: 'CHANNEL_REPLY_FAILED' })
    assert.equal((await hostConversation(db, env, result.conversation_id)).not_delivered, true)
    provider.refuseMessage = false
    const sendsBefore = provider.sends
    // Try again sends the refused reply to Channex once more, still its author's, and its receipt reads accepted.
    assert.equal((await sendGuestThreadReply(db, explicitRetry)).ok, true)
    assert.equal(provider.sends, sendsBefore + 1)
    assert.deepEqual(await db.prepare('SELECT status, error FROM guest_thread_deliveries WHERE message_id = ?').bind(refusedEntry.id).first(), { status: 'accepted', error: null })
    assert.equal(await db.prepare('SELECT author_user_id FROM messages WHERE id = ?').bind(refusedEntry.id).first('author_user_id'), OWNER)
    await setListingAccess(db, env, owner, { ...grant, access: null })
    assert.deepEqual(await sendGuestThreadReply(db, explicitRetry), { ok: false, status: 404, reason: 'thread_not_found' })
    assert.equal(provider.sends, sendsBefore + 1)

    // Only the request that creates a new message can send it to Channex.
    const sendsBeforeFresh = provider.sends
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
    assert.equal(provider.sends - sendsBeforeFresh, 1)
    assert.deepEqual(await db.prepare('SELECT status, provider_message_id, error FROM guest_thread_deliveries WHERE message_id = ?').bind(accepted.message.id).first(),
      { status: 'accepted', provider_message_id: `accepted-${provider.sends}`, error: null })

    const automatic = { threadId: result.conversation_id, organizationId: ORG, body: 'These are your check-in instructions.', idempotencyKey: 'automatic-refused', env }
    provider.refuseMessage = true
    const refusedAutomatic = await sendScheduledGuestReply(db, automatic)
    assert.equal(refusedAutomatic.outcome.ok, false)
    assert.ok(refusedAutomatic.messageId)
    const failedAutomatic = (await hostMessages(db, env, result.conversation_id)).find(entry => entry.id === refusedAutomatic.messageId)
    assert.deepEqual([failedAutomatic?.automatic, failedAutomatic?.receipt, failedAutomatic?.retryable], [true, 'Not delivered', true])
    provider.refuseMessage = false
    const sendsBeforeAutomaticRetry = provider.sends
    const acceptedAutomatic = await sendScheduledGuestReply(db, { ...automatic, retryMessageId: refusedAutomatic.messageId })
    assert.deepEqual([acceptedAutomatic.outcome.ok, acceptedAutomatic.messageId, provider.sends], [true, refusedAutomatic.messageId, sendsBeforeAutomaticRetry + 1])
    const readBack = (await hostMessages(db, env, result.conversation_id)).filter(entry => entry.body === automatic.body)
    assert.deepEqual(readBack.map(entry => [entry.id, entry.automatic, entry.receipt, entry.retryable]), [[refusedAutomatic.messageId, true, 'Sent', false]])

    await dismissNotDelivered(db, { organizationId: ORG, conversationId: result.conversation_id, guard: { sql: '1', params: [] } })
    const photo = { threadId: result.conversation_id, organizationId: ORG, body: '', idempotencyKey: 'photo-refused', actorUserId: OWNER, env }
    provider.refuseAttachment = true
    assert.equal((await sendGuestThreadReply(db, { ...photo, photos: [{ filename: 'entry.avif', bytes: GUEST_PHOTO }] })).ok, false)
    const failedPhoto = (await hostMessages(db, env, result.conversation_id)).at(-1)!
    assert.deepEqual([failedPhoto.photos.length, failedPhoto.receipt, failedPhoto.retryable], [1, 'Not delivered', true])
    provider.refuseAttachment = false
    const photoStarted = new Promise<void>(resolve => { provider.onSend = resolve })
    provider.holdReply = new Promise<void>(resolve => { releaseRetry = resolve })
    const photoRetry = sendGuestThreadReply(db, { ...photo, retryMessageId: failedPhoto.id, retryPhotoCount: failedPhoto.photos.length })
    await Promise.race([photoStarted, photoRetry.then(outcome => {
      throw new Error(outcome.ok ? 'Photo retry completed without the provider wait' : `Photo retry stopped before dispatch: ${outcome.reason}`)
    })])
    assert.equal((await hostConversation(db, env, result.conversation_id)).not_delivered, true)
    releaseRetry!()
    const acceptedPhoto = await photoRetry
    assert.ok(acceptedPhoto.ok)
    assert.equal((await hostConversation(db, env, result.conversation_id)).not_delivered, false)
    assert.equal(acceptedPhoto.message.id, failedPhoto.id)
    const sentPhoto = (await hostMessages(db, env, result.conversation_id)).at(-1)!
    assert.deepEqual([sentPhoto.id, sentPhoto.photos.map(item => item.id), sentPhoto.receipt], [failedPhoto.id, failedPhoto.photos.map(item => item.id), 'Sent'])
    assert.equal(provider.uploads.at(-1)?.file, Buffer.from(GUEST_PHOTO).toString('base64'))

    // The host answering on Airbnb itself answers the failure: no delivery row, only the mirrored message.
    provider.refuseMessage = true
    assert.equal((await sendGuestThreadReply(db, { ...input, body: 'Refused, then answered on Airbnb', idempotencyKey: 'answered-elsewhere' })).ok, false)
    assert.equal((await hostConversation(db, env, result.conversation_id)).not_delivered, true)
    // One that failed before it was posted is answered by the same reply.
    const failedAt = new Date().toISOString()
    await db.prepare(`INSERT INTO scheduled_guest_messages (id, organization_id, conversation_id, author_user_id, body, due_at, status, reason, error_code, error_field, started_at, created_at, updated_at)
      VALUES ('never-posted', ?, ?, ?, 'Sent later', ?, 'failed', 'The provider failed.', 'DELIVERY_FAILED', 'delivery', ?, ?, ?)`).bind(ORG, result.conversation_id, OWNER, failedAt, failedAt, failedAt, failedAt).run()
    provider.messages.push(provider.message('host-answers', 'property', 'Answered on Airbnb', [], new Date(Date.now() + 60_000).toISOString().slice(0, -1)))
    await mirrorChannexThread(db, env, 'thread', 'property')
    const answered = await hostConversation(db, env, result.conversation_id)
    assert.deepEqual([answered.not_delivered, answered.failed_sends?.map(send => [send.id, send.not_delivered])], [false, [['never-posted', undefined]]])
  } finally { releaseRetry?.(); globalThis.fetch = realFetch; await runtime.dispose() }
})

const airbnbReviewResource = (id: string, attributes: Record<string, unknown>, bookingId: string | null = null) => ({
  id, type: 'review', relationships: {
    property: { data: { id: 'property', type: 'property' } },
    channel: { data: { id: 'channel', type: 'channel' } },
    booking: { data: bookingId === null ? null : { id: bookingId, type: 'booking' } },
  },
  attributes: {
    id, ota: 'AirBNB', ota_reservation_id: id, meta: { listing_id: 'listing' },
    is_submitted: false, is_expired: false, overall_score: 0, scores: [], content: null,
    guest_name: 'Sample Guest', received_at: NOW, updated_at: NOW, expired_at: '2027-02-04T17:00:00.000Z', reply: null,
    ...attributes,
  },
})

test('Airbnb review webhooks open one scoped action that closes when Channex accepts or expires it', async t => {
  const { runtime, db, env, productId } = await boot()
  const realFetch = globalThis.fetch
  const now = new Date('2027-01-05T17:00:00.000Z')
  let webhookNow = now
  const webhookSecret = 'fixture-webhook-secret'
  const review = {
    scores: [
      { category: 'respect_house_rules', rating: 5 },
      { category: 'communication', rating: 4 },
      { category: 'cleanliness', rating: 5 },
    ],
    public_review: 'The cabin was left tidy.',
    private_review: 'Thanks for taking care of the cabin.',
    is_reviewee_recommended: true,
    tags: ['host_review_guest_positive_neat_and_tidy'],
  }
  const reviews = new Map<string, ReturnType<typeof airbnbReviewResource>>()
  let status = 422, accepted = false, calls = 0, reads = 0
  let reimportedStayId: string | undefined
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith('https://channex.test/')) return realFetch(input, init)
    const path = new URL(String(input)).pathname
    if (init?.method === 'GET') {
      reads++
      const record = reviews.get(path.split('/').at(-1)!)
      assert.ok(record, path)
      return Response.json({ data: record })
    }
    calls++
    assert.equal(path, status === 410 ? '/api/v1/reviews/review-soon/guest_review' : '/api/v1/reviews/airbnb-review/guest_review')
    assert.equal(init?.method, 'POST')
    assert.equal(new Headers(init?.headers).get('user-api-key'), 'test-provider-key')
    assert.deepEqual(JSON.parse(String(init?.body)), { review })
    const errors: Record<number, { code: string; title: string; details?: Record<string, string[] | number> }> = {
      401: { code: 'unauthorized', title: 'Unauthorized' },
      410: { code: 'review_expired', title: 'Review window closed' },
      422: { code: 'validation_error', title: 'Validation Error', details: { public_review: ['contains a link'] } },
      429: { code: 'http_too_many_requests', title: 'Too Many Requests', details: { retry_after: 0 } },
      500: { code: 'internal_error', title: 'Airbnb did not respond' },
    }
    if (status === 200 && accepted) {
      const reimported = await applyChannelBooking(db, env, ORG, productId, {
        ...booking('after-submit-transfer'), revision_id: 'submit-transfer-revision', provider_updated_at: '2026-10-18T00:00:00Z',
      })
      reimportedStayId = reimported.id
    }
    return Response.json(status === 200 ? { success: accepted } : { errors: errors[status] }, { status })
  })
  try {
    const stay = await applyChannelBooking(db, env, ORG, productId, booking('before-transfer'))
    const app = new H3()
    app.get('/api/dashboard/catalog', event => {
      event.context.__requestNow = webhookNow
      return catalogRoute(event)
    })
    app.post('/api/integrations/channex/webhook', event => {
      event.context.__requestNow = webhookNow
      return webhookRoute(event)
    })
    app.post('/api/dashboard/bookings/:booking_id/guest-review', event => {
      event.context.__requestNow = webhookNow
      return submitReviewRoute(event)
    })
    app.patch('/api/organizations/:organization_id/tasks/:task_id/guest-review-feedback', event => {
      event.context.__requestNow = webhookNow
      return feedbackRoute(event)
    })
    let draftCalls = 0
    const ai = { run: async (_model: string, input: { messages: { content: string }[] }) => {
      draftCalls++
      assert.deepEqual(JSON.parse(input.messages[1]!.content).observations, ['The bins were empty and the dishes had been washed.'])
      return { response: { public_review: 'The guest took care of the dishes and emptied the bins.' } }
    } }
    const request = (path: string, body: object, headers: Record<string, string>, method = 'POST') => app.request(Object.assign(new Request(`https://proof.example${path}`, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    }), { runtime: { name: 'cloudflare', cloudflare: { env: { ...env, AI: ai, CHANNEX_WEBHOOK_SECRET: webhookSecret } } } }))
    const providerReview = { id: 'airbnb-review', ota_reservation_id: 'Airbnb-booking', updated_at: NOW, submission_expires_at: '2027-01-17T17:00:00.000Z' }
    const mirror = async (record: ReturnType<typeof airbnbReviewResource>, event = 'review', expected = 200) => {
      reviews.set(record.id, record)
      const response = await request('/api/integrations/channex/webhook', { event, property_id: 'property', payload: { id: record.id } },
        { 'x-channex-webhook-secret': webhookSecret })
      assert.equal(response.status, expected, await response.clone().text())
      return response
    }
    const read = async (at = now, bookingId = stay.id) => {
      const query = guestReviewQuery(bound(ORG), OWNER, bookingId)
      return guestReviewState(await queryFirst<GuestReviewRow>(db, query.query, query.params) ?? undefined, at)
    }
    const today = async (at = now) => {
      const plan = prepareToday({ slug: ORG, userId: OWNER, range: 'today', now: at, document: true })
      return plan.read(await executeBatch(db, plan.queries))
    }
    const reviewCards = async (at = now) => (await today(at)).cards.filter(card => card.id.startsWith('guest-review:'))
    const principal = memberAccessPrincipal({ organizationId: ORG, userId: OWNER, role: 'owner', memberId: 'owner-member' }, { env })
    await setNotificationPreference(db, env, OWNER, 'tasks', { email: true, whatsapp: false, push: false })
    const wrongProperty = airbnbReviewResource(providerReview.id, providerReview, 'booking')
    wrongProperty.relationships.property.data.id = 'other-property'
    await mirror(wrongProperty, 'review', 422)
    assert.equal(await read(), null)
    const beforeTransfer = await mirror(airbnbReviewResource(providerReview.id, providerReview, 'booking'), 'review', 503)
    assert.deepEqual((await beforeTransfer.json() as { data: unknown }).data, { code: 'CHANNEX_REVIEW_BOOKING_NOT_READY', field: 'payload.id' })
    assert.equal(await read(), null)
    const transferred = await applyChannelBooking(db, env, ORG, productId, {
      ...booking(), revision_id: 'transfer-revision', provider_updated_at: '2026-10-17T00:00:00Z',
    })
    assert.equal(transferred.id, stay.id)
    await mirror(airbnbReviewResource(providerReview.id, { ...providerReview, is_submitted: null }, 'booking'))
    assert.equal((await read())?.days_left, null)
    assert.deepEqual(await reviewCards(), [])
    // Emulate a booking written by the importer before it saved the review property.
    await db.prepare('UPDATE bookings SET channex_review_property_id = NULL, channex_review_updated_at = ? WHERE id = ?')
      .bind(NOW.replace('.000Z', 'Z'), stay.id).run()
    await mirror(airbnbReviewResource(providerReview.id, providerReview, 'booking'), 'updated_review')
    await mirror(airbnbReviewResource(providerReview.id, providerReview, 'booking'))
    await mirror(airbnbReviewResource('another-review', providerReview, 'booking'))
    assert.equal((await read())?.days_left, 12)
    assert.equal((await read())?.channex_review_id, providerReview.id)
    assert.equal(await db.prepare("SELECT count(*) FROM activity_entries WHERE dedupe_key LIKE 'alert:airbnb_guest_review:%'").first('count(*)'), 1)
    const { results: alerts } = await db.prepare(`SELECT delivery.status, json_extract(alert.payload_json, '$.metadata.deep_link') AS url
      FROM activity_entries alert JOIN guest_thread_deliveries delivery ON delivery.activity_entry_id = alert.id
      WHERE alert.dedupe_key LIKE 'alert:airbnb_guest_review:%' AND delivery.channel = 'email'`).all()
    assert.deepEqual(alerts, [{ status: 'sent', url: `https://proof.example/dashboard/org/bookings/${stay.id}/guest-review` }])
    assert.deepEqual((await reviewCards()).map(card => [card.id, card.when, card.action.title]), [[`guest-review:${stay.id}`, '12 days left', 'Leave Actual Guest a review']])
    const soon = await applyChannelBooking(db, env, ORG, productId, {
      ...booking('soon'), channel_booking_id: 'Airbnb-soon', revision_id: 'revision-soon',
      check_in_date: '2026-12-29', check_out_date: '2027-01-01', guest_name: 'Earlier',
    })
    const soonDeadline = new Date('2027-01-05T17:00:10.000Z')
    const soonReview = { ...providerReview, id: 'review-soon', ota_reservation_id: 'Airbnb-soon', submission_expires_at: soonDeadline.toISOString() }
    await mirror(airbnbReviewResource(soonReview.id, soonReview, 'soon'))
    const agenda = await today()
    assert.equal(agenda.document?.screen.stale_at, soonDeadline.toISOString())
    assert.deepEqual(agenda.cards.filter(card => card.id.startsWith('guest-review:')).map(card => [card.id, card.when]), [
      [`guest-review:${soon.id}`, '1 day left'], [`guest-review:${stay.id}`, '12 days left'],
    ])
    assert.deepEqual((await reviewCards(soonDeadline)).map(card => card.id), [`guest-review:${stay.id}`])
    const deadline = new Date('2027-01-17T17:00:00.000Z')
    assert.deepEqual(await reviewCards(deadline), [])
    await assert.rejects(submitGuestReview(db, principal, stay.id, review, false, deadline), code('GUEST_REVIEW_EXPIRED'))
    await assert.rejects(submitGuestReview(db, { ...principal, userId: 'other-user', role: 'cleaner' }, stay.id, review, false, now), code('GUEST_REVIEW_UNAVAILABLE'))

    const password = 'AirbnbReviewFixture123!'
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('owner-credential', ?, 'credential', ?, ?, 0, 0)")
      .bind(OWNER, OWNER, await hashPassword(password)).run()
    const login = await createAuth(env).api.signInEmail({ body: { email: 'owner@example.test', password }, asResponse: true })
    assert.equal(login.status, 200)
    const token = login.headers.get('set-auth-token')
    assert.ok(token)
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('review-host', 'Host', 'review-host@example.test', 1, 0, 0)").run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('review-host-member', ?, 'review-host', 'host', 0)").bind(ORG).run()
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('review-host-credential', 'review-host', 'credential', 'review-host', ?, 0, 0)")
      .bind(await hashPassword(password)).run()
    await setListingAccess(db, env, principal, { listingId: productId, memberId: 'review-host-member', access: 'operations' })
    const hostLogin = await createAuth(env).api.signInEmail({ body: { email: 'review-host@example.test', password }, asResponse: true })
    assert.equal(hostLogin.status, 200)
    const hostToken = hostLogin.headers.get('set-auth-token')
    assert.ok(hostToken)
    const send = (body: object) => request(`/api/dashboard/bookings/${stay.id}/guest-review?org=${ORG}`, body, { authorization: `Bearer ${hostToken}` })
    const form = await request(`/api/dashboard/catalog?${new URLSearchParams({
      org: ORG, document: 'true', view: 'booking', booking: stay.id, leaf: 'guest-review',
    })}`, {}, { authorization: `Bearer ${hostToken}` }, 'GET')
    assert.equal(form.status, 200, await form.clone().text())
    const reviewDocument = catalogScreenDocumentSchema.parse(await form.json())
    const reviewStep = reviewDocument.steps?.[1]
    assert.ok(reviewStep?.fields.includes('tags'))
    assert.deepEqual(reviewStep.controls?.find(control => control.key === 'tags')?.values, [])
    const noEvidence = await send({ step: 'draft', draft: 'suggest' })
    assert.equal(noEvidence.status, 200, await noEvidence.clone().text())
    assert.deepEqual(await noEvidence.json(), { next: 'review', public_review: '' })
    assert.equal(draftCalls, 0)

    const before = reads
    assert.equal((await send({ ...review, tags: ['host_review_guest_negative_damage'] })).status, 422)
    assert.equal(calls, 0)
    const rejected = await send(review)
    assert.equal(rejected.status, 422)
    assert.equal((await rejected.json() as { message?: string }).message, 'Validation Error · public review: contains a link')
    for (const [providerStatus, expectedStatus, message] of [
      [401, 424, 'Unauthorized. Check the home’s Airbnb connection.'],
      [429, 429, 'Too Many Requests. Try again later.'],
      [500, 424, 'Airbnb did not respond. Check whether your review appears on Airbnb before trying again.'],
    ] as const) {
      status = providerStatus
      const refused = await send(review)
      assert.equal(refused.status, expectedStatus)
      assert.deepEqual(await refused.json().then(({ message, data }) => ({ message, data })), {
        message, data: { code: 'CHANNEX_REQUEST_FAILED', field: 'provider_response', provider_status: providerStatus },
      })
    }
    assert.equal((await read())?.guest_review, null)
    assert.equal(reads, before)
    status = 200
    const unaccepted = await send(review)
    assert.equal(unaccepted.status, 502)
    assert.deepEqual((await unaccepted.json() as { data: unknown }).data, { code: 'CHANNEX_REQUEST_FAILED', field: 'provider_response', provider_status: 502 })
    assert.equal((await read())?.guest_review_submitted_at, null)
    assert.equal(reads, before)
    accepted = true
    const sent = await send({ ...review, public_review: review.public_review.padEnd(1001), private_review: review.private_review.padEnd(1001) })
    assert.equal(sent.status, 200, await sent.clone().text())
    assert.deepEqual(await sent.json(), { booking_id: stay.id, guest_review: review })
    assert.equal(reimportedStayId, stay.id)
    assert.equal((await read())?.external_booking_id, 'after-submit-transfer')
    assert.equal((await read())?.channex_review_id, null)
    assert.deepEqual((await read())?.guest_review, review)
    assert.equal((await read())?.guest_review_submitted_at, now.toISOString())
    assert.deepEqual((await reviewCards()).map(card => card.id), [`guest-review:${soon.id}`])
    await mirror(airbnbReviewResource('reimported-review', providerReview, 'after-submit-transfer'), 'updated_review')
    assert.equal((await read())?.channex_review_id, 'reimported-review')
    assert.deepEqual((await reviewCards()).map(card => card.id), [`guest-review:${soon.id}`])
    assert.equal((await send(review)).status, 409)
    // The 429 is sent three times: once, then Channex's two rate-limit retries.
    assert.equal(calls, 8)
    status = 410
    const readsBeforeExpiry = reads
    const closedAtProvider = await request(`/api/dashboard/bookings/${soon.id}/guest-review?org=${ORG}`, review, { authorization: `Bearer ${hostToken}` })
    assert.equal(closedAtProvider.status, 409)
    assert.deepEqual(await closedAtProvider.json().then(({ message, data }) => ({ message, data })), {
      message: 'Review window closed', data: { code: 'GUEST_REVIEW_EXPIRED', field: 'booking_id' },
    })
    assert.equal(reads, readsBeforeExpiry)
    const closedForm = await request(`/api/dashboard/catalog?${new URLSearchParams({
      org: ORG, document: 'true', view: 'booking', booking: soon.id, leaf: 'guest-review',
    })}`, {}, { authorization: `Bearer ${hostToken}` }, 'GET')
    assert.equal(closedForm.status, 200, await closedForm.clone().text())
    const closedDocument = catalogScreenDocumentSchema.parse(await closedForm.json())
    assert.equal(closedDocument.commit, undefined)
    const closedStay = await request(`/api/dashboard/catalog?${new URLSearchParams({
      org: ORG, document: 'true', view: 'booking', booking: soon.id, leaf: 'detail',
    })}`, {}, { authorization: `Bearer ${hostToken}` }, 'GET')
    assert.equal(closedStay.status, 200, await closedStay.clone().text())
    const stayDocument = catalogScreenDocumentSchema.parse(await closedStay.json())
    assert.equal(stayDocument.rows.some(row => row.id === 'guest-review'), false)
    assert.equal((await read(now, soon.id))?.expired, true)
    assert.deepEqual(await reviewCards(), [])
    await mirror(airbnbReviewResource(soonReview.id, soonReview, 'soon'), 'updated_review')
    assert.deepEqual(await reviewCards(), [])
    await mirror(airbnbReviewResource(soonReview.id, { ...soonReview, is_expired: true }, 'soon'), 'updated_review')
    assert.deepEqual(await reviewCards(), [])
    assert.equal((await read(now, soon.id))?.expired, true)
    assert.equal(calls, 9)
    await db.prepare("UPDATE product_channel_mappings SET enabled = 0 WHERE provider = 'channex' AND organization_id = ?").bind(ORG).run()
    await db.prepare('UPDATE bookings SET channex_review_property_id = NULL WHERE id = ?').bind(stay.id).run()
    assert.deepEqual((await read())?.guest_review, review)
    await db.prepare("UPDATE product_channel_mappings SET enabled = 1 WHERE provider = 'channex' AND organization_id = ?").bind(ORG).run()

    const at = new Date()
    const checkIn = addLocalDays(at.toISOString().slice(0, 10), 10)
    const checkout = addLocalDays(checkIn, 1)
    webhookNow = new Date(`${addLocalDays(checkout, 1)}T17:00:00.000Z`)
    const cleaned = await applyChannelBooking(db, env, ORG, productId, {
      ...booking('cleaned'), revision_id: 'revision-cleaned', channel_booking_id: 'Airbnb-cleaned',
      check_in_date: checkIn, check_out_date: checkout,
    })
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('cleaner', 'Cleaner', 'cleaner@example.test', 1, 0, 0)").run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('cleaner-member', ?, 'cleaner', 'cleaner', 0)").bind(ORG).run()
    const cleaner = memberAccessPrincipal({ organizationId: ORG, userId: 'cleaner', role: 'cleaner', memberId: 'cleaner-member' }, { env })
    const task = await db.prepare('SELECT id, version FROM tasks WHERE organization_id = ? AND dedupe_key = ?').bind(ORG, `turnover:${cleaned.id}`).first<{ id: string; version: number }>()
    assert.ok(task)
    const assigned = await updateTask(db, await taskViewer(principal), task.id, { version: task.version, assigned_member_id: 'cleaner-member' })
    await postJobs(env, db, ORG, [task.id], true, null)
    const note = { guest_review_feedback: 'The bins were empty and the dishes had been washed.' }
    const cleanReview = { ...providerReview, id: 'cleaned-review', ota_reservation_id: 'Airbnb-cleaned',
      submission_expires_at: `${addLocalDays(checkout, 14)}T17:00:00.000Z` }
    await mirror(airbnbReviewResource(cleanReview.id, cleanReview, 'cleaned'))
    await assert.rejects(saveGuestReviewFeedback(db, cleaner, task.id, note, webhookNow), code('GUEST_REVIEW_FEEDBACK_UNAVAILABLE'))
    await acceptTask(db, await taskViewer(cleaner), task.id, { version: assigned.version })
    await mirror(airbnbReviewResource(cleanReview.id, cleanReview, 'cleaned'), 'updated_review')
    assert.equal(await db.prepare("SELECT count(*) FROM activity_entries WHERE dedupe_key LIKE 'alert:airbnb_guest_review_feedback:%'").first('count(*)'), 1)
    const cleanerToday = async () => {
      const plan = prepareToday({ slug: ORG, userId: cleaner.userId, range: 'today', now: webhookNow, document: true })
      return (await plan.read(await executeBatch(db, plan.queries))).cards.filter(card => card.id.startsWith('guest-review'))
    }
    assert.deepEqual((await cleanerToday()).map(card => [card.id, card.action.title]), [[`guest-review-feedback:${task.id}`, 'Turnover feedback']])
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('cleaner-credential', 'cleaner', 'credential', 'cleaner', ?, 0, 0)")
      .bind(await hashPassword(password)).run()
    const cleanerLogin = await createAuth(env).api.signInEmail({ body: { email: 'cleaner@example.test', password }, asResponse: true })
    assert.equal(cleanerLogin.status, 200)
    const cleanerToken = cleanerLogin.headers.get('set-auth-token')
    assert.ok(cleanerToken)
    const feedback = await request(`/api/organizations/${ORG}/tasks/${task.id}/guest-review-feedback`, note, { authorization: `Bearer ${cleanerToken}` }, 'PATCH')
    assert.equal(feedback.status, 200, await feedback.clone().text())
    assert.deepEqual(await cleanerToday(), [])
    const otherFeedback = await request(`/api/organizations/${ORG}/tasks/${task.id}/guest-review-feedback`,
      { guest_review_feedback: 'A different observation.' }, { authorization: `Bearer ${hostToken}` }, 'PATCH')
    assert.equal(otherFeedback.status, 404)
    assert.deepEqual(await otherFeedback.json().then(({ data }) => data), { code: 'GUEST_REVIEW_FEEDBACK_UNAVAILABLE', field: 'task_id' })
    assert.equal((await read(webhookNow, cleaned.id))?.guest_review_feedback, note.guest_review_feedback)
    const suggested = await request(`/api/dashboard/bookings/${cleaned.id}/guest-review?org=${ORG}`, { step: 'draft', draft: 'suggest' }, { authorization: `Bearer ${token}` })
    assert.equal(suggested.status, 200, await suggested.clone().text())
    assert.deepEqual(await suggested.json(), { next: 'review', public_review: 'The guest took care of the dishes and emptied the bins.' })
    assert.equal(draftCalls, 1)
    await db.prepare("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('relief', 'Relief', 'relief@example.test', 1, 0, 0)").run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES ('relief-member', ?, 'relief', 'cleaner', 0)").bind(ORG).run()
    const relief = memberAccessPrincipal({ organizationId: ORG, userId: 'relief', role: 'cleaner', memberId: 'relief-member' }, { env })
    const { version } = (await db.prepare('SELECT version FROM tasks WHERE id = ?').bind(task.id).first<{ version: number }>())!
    const reassigned = await updateTask(db, await taskViewer(principal), task.id, { version, assigned_member_id: 'relief-member' })
    await postJobs(env, db, ORG, [task.id], true, null)
    await acceptTask(db, await taskViewer(relief), task.id, { version: reassigned.version })
    const reliefPlan = prepareToday({ slug: ORG, userId: relief.userId, range: 'today', now: webhookNow, document: true })
    assert.deepEqual((await reliefPlan.read(await executeBatch(db, reliefPlan.queries))).cards.filter(card => card.id.startsWith('guest-review')).map(card => card.id),
      [`guest-review-feedback:${task.id}`])
    await db.prepare("DELETE FROM member WHERE id = 'cleaner-member'").run()
    await assert.rejects(saveGuestReviewFeedback(db, cleaner, task.id, note, webhookNow), code('GUEST_REVIEW_FEEDBACK_UNAVAILABLE'))

    await mirror(airbnbReviewResource(cleanReview.id, { ...cleanReview, is_expired: true }, 'cleaned'), 'updated_review')
    await mirror(airbnbReviewResource(cleanReview.id, cleanReview, 'cleaned'))
    assert.equal((await read(webhookNow, cleaned.id))?.expired, true)
    const external = { ...cleanReview, is_submitted: true, is_expired: true }
    // A rating Blawby cannot read is refused, and Airbnb's submission is still recorded.
    await mirror(airbnbReviewResource(external.id, { ...external, is_hidden: false, overall_score: 8, scores: [{ category: 'unknown', score: 8 }] }, 'cleaned'), 'updated_review', 422)
    assert.equal((await read(webhookNow, cleaned.id))?.guest_review_submitted_at, webhookNow.toISOString())
    await mirror(airbnbReviewResource(external.id, external, 'cleaned'), 'updated_review')
    assert.deepEqual([(await read(webhookNow, cleaned.id))?.guest_review, (await read(webhookNow, cleaned.id))?.guest_review_submitted_at], [null, webhookNow.toISOString()])
  } finally { await runtime.dispose() }
})

test('Airbnb review sync and update feed the same rated reviews to Quality and the public home', async t => {
  const { runtime, db, env, productId } = await boot()
  const realFetch = globalThis.fetch
  const received_at = new Date(Date.now() - 3 * 86_400_000).toISOString()
  const old = new Date(Date.now() - 90 * 86_400_000).toISOString()
  const older = new Date(Date.now() - 45 * 86_400_000).toISOString()
  const scores = [
    { category: 'clean', score: 8 }, { category: 'checkin', score: 10 }, { category: 'accuracy', score: 10 },
    { category: 'communication', score: 6 }, { category: 'location', score: 10 }, { category: 'value', score: 10 },
  ]
  const revealed = airbnbReviewResource('revealed', {
    ota_reservation_id: 'Airbnb-booking', is_hidden: false, is_submitted: true, is_expired: true,
    overall_score: 8, scores, received_at, content: 'A lovely stay.', guest_name: '',
  }, 'booking')
  const historical = airbnbReviewResource('historical', {
    is_hidden: false, is_submitted: true, is_expired: true, overall_score: 10, scores,
    received_at: old, content: null, guest_name: '',
  })
  const updated = airbnbReviewResource('revealed', {
    ...revealed.attributes, updated_at: '2027-02-03T00:00:00Z', content: 'Edited review.', overall_score: 8, reply: 'Thanks for visiting.', scores: [{ category: 'clean', score: 8 }, { category: 'value', score: 0 }],
  }, 'booking')
  let oldReviewChanged = false
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith('https://channex.test/')) return realFetch(input, init)
    assert.equal(init?.method, 'GET')
    assert.equal(new Headers(init?.headers).get('user-api-key'), 'test-provider-key')
    const url = new URL(String(input))
    requests.push(url.pathname + url.search)
    if (url.pathname === '/api/v1/reviews/revealed') return Response.json({ data: updated })
    if (url.pathname === '/api/v1/reviews/pending-delivery') return Response.json({ errors: { code: 'resource_not_found' } }, { status: 404 })
    if (url.pathname === '/api/v1/reviews/odd-score') return Response.json({ data: airbnbReviewResource('odd-score', { overall_score: 9, scores }) })
    assert.equal(url.pathname, '/api/v1/reviews')
    const page = Number(url.searchParams.get('pagination[page]'))
    assert.ok(page >= 1 && page <= 16)
    assert.equal(url.searchParams.get('filter[property_id]'), 'property')
    assert.equal(url.searchParams.get('pagination[limit]'), '100')
    const rows = Array.from({ length: page === 16 ? 60 : 100 }, (_, i) =>
      airbnbReviewResource(`pending-${page}-${i}`, { ...(i % 2 === 0 ? { is_hidden: true } : {}), received_at }))
    assert.equal(url.searchParams.get('order[received_at]'), 'desc')
    if (page === 1) {
      for (let i = 0; i < rows.length; i++) rows[i] = airbnbReviewResource(`old-${i}`, {
        overall_score: 10, is_submitted: true, scores, received_at: older, content: 'Another visit.',
      })
      rows[0] = revealed
      rows[1] = airbnbReviewResource('unknown-category', { is_hidden: false, overall_score: 8,
        scores: [{ category: 'unexpected', score: 8 }], received_at })
    }
    if (page === 2) {
      rows[1] = airbnbReviewResource('zero-with-scores', { is_hidden: false, scores, received_at })
      rows[2] = airbnbReviewResource('score-without-categories', { is_hidden: false, overall_score: 10, received_at })
      rows[3] = airbnbReviewResource('odd-score', { is_hidden: false, overall_score: 9, scores, received_at })
    }
    if (page === 16) {
      rows[58] = oldReviewChanged ? airbnbReviewResource('later-import', { overall_score: 10, scores, received_at: old, content: 'Another historical review.' }) : rows[58]!
      rows[59] = oldReviewChanged ? airbnbReviewResource('historical', {
        ...historical.attributes, updated_at: '2027-02-03T00:00:00Z', reply: 'Recovered old reply.',
      }) : historical
    }
    return Response.json({ data: rows, meta: { total: 1560 } })
  })
  try {
    const stay = await applyChannelBooking(db, env, ORG, productId, booking())
    const password = 'InsightsReviewFixture123!'
    await db.prepare("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('owner-credential', ?, 'credential', ?, ?, 0, 0)")
      .bind(OWNER, OWNER, await hashPassword(password)).run()
    const login = await createAuth(env).api.signInEmail({ body: { email: 'owner@example.test', password }, asResponse: true })
    assert.equal(login.status, 200)
    const token = login.headers.get('set-auth-token')
    assert.ok(token)
    const app = new H3()
    app.post('/api/integrations/channex/webhook', webhookRoute)
    app.get('/api/dashboard/catalog', catalogRoute)
    app.get('/api/dashboard/insights/:section/:page', async event => {
      const response = await insightsRoute(event)
      const { batchRoundTrips, singleStatementRoundTrips } = getRequestDataMetrics(event)
      assert.deepEqual([batchRoundTrips, singleStatementRoundTrips], [1, 0])
      return response
    })
    const readQuality = async (page = 'overall-rating', end = new Date().toISOString()) => {
      const filters = new URLSearchParams({ org: ORG, start_date: addLocalDays(end.slice(0, 10), -29), end_date: end.slice(0, 10) })
      const response = await app.request(Object.assign(new Request(`https://proof.example/api/dashboard/insights/quality/${page}?${filters}`, {
        headers: { authorization: `Bearer ${token}`, 'accept-language': 'en' },
      }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
      assert.equal(response.status, 200, await response.clone().text())
      return insightsPageSchema.parse(await response.json())
    }
    const before = await readQuality()
    assert.equal(before.list?.kind, 'reviews')
    assert.deepEqual(before.list.reviews, [])
    const scope = { organization_id: ORG, product_id: productId, property_id: 'property' }
    await db.prepare(`INSERT INTO airbnb_sync_jobs (id, organization_id, product_id, listing_id, action, state, created_at, updated_at)
      VALUES ('fixture-sync', ?, ?, 'fixture-listing', 'sync', 'done', ?, ?)`).bind(ORG, productId, NOW, NOW).run()
    const first = await syncChannexReviews(db, env, scope, true)
    assert.deepEqual([first.imported, first.updated, first.could_not_import], [100, 0, 3])
    assert.match(first.reasons.join(' '), /whole-star/)
    assert.match(first.reasons.join(' '), /unknown review category: unexpected/)
    assert.equal(first.failed_reviews?.['unknown-category'], NOW)
    const unchanged = () => db.prepare("SELECT updated_at FROM reviews WHERE id = 'channex:revealed'").first('updated_at')
    const unchangedAt = await unchanged()
    const invalidations = () => db.prepare('SELECT count(*) AS count FROM public_resource_cache_invalidations').first('count')
    const cacheBefore = await invalidations()
    const repeat = await syncChannexReviews(db, env, scope)
    assert.deepEqual([repeat.imported, repeat.updated, repeat.could_not_import, repeat.reasons], [0, 0, 0, []])
    assert.deepEqual(repeat.failed_reviews, first.failed_reviews)
    assert.equal(await unchanged(), unchangedAt)
    assert.equal(await invalidations(), cacheBefore)
    assert.equal(requests.length, 17)
    const webhookSecret = 'fixture-webhook-secret'
    const unavailable = await app.request(Object.assign(new Request('https://proof.example/api/integrations/channex/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-channex-webhook-secret': webhookSecret },
      body: JSON.stringify({ event: 'review', property_id: 'property', payload: { id: 'pending-delivery' } }),
    }), { runtime: { name: 'cloudflare', cloudflare: { env: { ...env, CHANNEX_WEBHOOK_SECRET: webhookSecret } } } }))
    assert.equal(unavailable.status, 502)
    assert.deepEqual(await unavailable.json(), { error: 'Blawby could not complete a Channex request for this event.', code: 'CHANNEX_REQUEST_FAILED', provider_status: 404 })
    assert.equal(requests.at(-1), '/api/v1/reviews/pending-delivery')
    assert.equal(await db.prepare("SELECT id FROM reviews WHERE id = 'channex:pending-delivery'").first(), null)
    // An invalid rating is terminal and never becomes a stored review.
    await assert.rejects(mirrorChannexGuestReview(db, env, 'property', { id: 'odd-score' }, new Date()), { status: 422, data: { code: 'REVIEW_NOT_IMPORTED', field: 'payload.id' } })
    assert.equal(await db.prepare("SELECT id FROM reviews WHERE id = 'channex:odd-score'").first(), null)

    // Insights counts what the site shows: an imported review awaiting approval is in neither.
    const awaiting = await readQuality()
    assert.equal(awaiting.list?.kind, 'reviews')
    assert.deepEqual(awaiting.list.reviews, [])
    assert.equal((await db.prepare('SELECT count(*) AS count FROM reviews').first<{ count: number }>())?.count, 100)
    assert.deepEqual(await db.prepare('SELECT booking_id, product_id FROM reviews WHERE id = ?').bind('channex:historical').first(),
      { booking_id: null, product_id: productId })
    const persisted = await db.prepare('SELECT booking_id, product_id, google_review_id, status, original_review_date, rating FROM reviews WHERE id = ?')
      .bind('channex:revealed').first()
    assert.deepEqual(persisted, { booking_id: stay.id, product_id: productId, google_review_id: 'revealed', status: 'pending', original_review_date: received_at, rating: 4 })

    await mirrorChannexGuestReview(db, env, 'property', { id: 'revealed' }, new Date())
    const managed = await listOrganizationReviews(db, ORG)
    assert.equal(managed.find(review => review.id === 'channex:revealed')?.owner_reply, 'Thanks for visiting.')
    assert.equal(managed.find(review => review.id === 'channex:historical')?.author_name, 'Airbnb guest')
    const productPage = () => loadPublicProductReviews(db, {
      organization: { id: ORG, vertical: 'lodging' }, product: { id: productId, kind: 'stay' }, location: null,
    } as PublicProductDetail)
    const publicReviews = async () => (await productPage()).reviews
    assert.deepEqual(await publicReviews(), [])
    assert.deepEqual(await listOrganizationReviews(db, ORG, { publishedOnly: true }), [])
    const beforeVisibility = Number(await invalidations())
    await setAirbnbReviewVisibility(db, ORG, true)
    assert.equal(Number(await invalidations()), beforeVisibility + 1)
    const overall = await readQuality()
    assert.deepEqual(overall.metrics.map(({ key, display }) => [key, display]), [['five_star', '0%'], ['overall_rating', '4.0'], ['reviews', '1']])
    assert.deepEqual(overall.category_averages?.map(({ key }) => key), ['cleanliness'])
    assert.equal(overall.list?.kind, 'reviews')
    assert.deepEqual(overall.list.reviews.map(({ id, author, rating }) => [id, author, rating]), [['channex:revealed', 'Actual', 4]])
    const prior = await readQuality('overall-rating', old)
    assert.equal(prior.list?.kind, 'reviews')
    assert.deepEqual(prior.list.reviews.map(({ id }) => id), ['channex:historical'])
    const cleanliness = await readQuality('cleanliness')
    assert.equal(cleanliness.list?.kind, 'reviews')
    assert.deepEqual(cleanliness.list.reviews.map(({ id, rating, category_rating, content }) => [id, rating, category_rating, content]),
      [['channex:revealed', 4, '4', 'Edited review.']])
    await db.prepare("INSERT INTO reviews (id, organization_id, rating, status) VALUES ('anonymous-direct', ?, 5, 'pending')").bind(ORG).run()
    const reviewDocument = await app.request(Object.assign(new Request(`https://proof.example${contentScreenEndpoint(ORG, 'reviews')}`, {
      headers: { authorization: `Bearer ${token}`, 'accept-language': 'en' },
    }), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    assert.equal(reviewDocument.status, 200, await reviewDocument.clone().text())
    const reviewsScreen = catalogScreenDocumentSchema.parse(await reviewDocument.json())
    assert.equal(reviewsScreen.fields.find(field => field.key === 'show_airbnb_reviews')?.value, 'true')
    assert.equal(reviewsScreen.rows.find(row => row.id === 'anonymous-direct')?.label, 'Guest')
    const publishedHistory = await listOrganizationReviews(db, ORG, { publishedOnly: true })
    assert.equal(publishedHistory.length, 100)
    assert.equal(publishedHistory.find(review => review.id === 'channex:historical')?.content, null)
    // The home's rating counts every approved review, not the 50 its page lists.
    const shown = await productPage()
    assert.deepEqual([shown.reviews.length, shown.aggregate?.review_count], [50, 100])
    assert.equal((await publicReviews())[0]?.content, 'Edited review.')
    const locationReviews = await readPublicLocationReviews(db, ORG, 'location', false)
    assert.equal(locationReviews.reviews[0]?.content, 'Edited review.')
    await setReviewStatus(db, ORG, 'channex:revealed', 'rejected')
    assert.ok((await publicReviews()).every(({ id }) => id !== 'channex:revealed'))
    const owner = { owner_type: 'review' as const, owner_id: 'channex:revealed' }
    assert.deepEqual(await refreshSocialCard({ db, env, owner }), { kind: 'skipped', owner, reason: 'owner_not_found' })
    const hiddenOnSite = await readQuality()
    assert.equal(hiddenOnSite.list?.kind, 'reviews')
    assert.deepEqual(hiddenOnSite.list.reviews, [])
    await setAirbnbReviewVisibility(db, ORG, false)
    assert.deepEqual(await publicReviews(), [])
    await setAirbnbReviewVisibility(db, ORG, true)
    assert.ok((await publicReviews()).every(({ id }) => id !== 'channex:revealed'))
    assert.equal((await listOrganizationReviews(db, ORG, { publishedOnly: true })).length, 99)
    oldReviewChanged = true
    const repaired = await syncChannexReviews(db, env, scope, true)
    assert.deepEqual([repaired.imported, repaired.updated], [1, 1])
    const published = await listOrganizationReviews(db, ORG, { publishedOnly: true })
    assert.equal(published.find(review => review.id === 'channex:historical')?.owner_reply, 'Recovered old reply.')
    assert.equal(published.find(review => review.id === 'channex:later-import')?.status, 'approved')
    const pages = Array.from({ length: 16 }, (_, i) => i + 1)
    const path = (page: number) => `/api/v1/reviews?filter%5Bproperty_id%5D=property&order%5Breceived_at%5D=desc&pagination%5Bpage%5D=${page}&pagination%5Blimit%5D=100`
    assert.deepEqual(requests, [...pages.map(path), path(1), '/api/v1/reviews/pending-delivery', '/api/v1/reviews/odd-score', '/api/v1/reviews/revealed', ...pages.map(path)])
  } finally { await runtime.dispose() }
})

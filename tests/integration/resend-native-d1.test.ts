import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Miniflare } from 'miniflare'
import { requestInsertQueries } from '../../server/domain/requests.ts'
import { appendMessage } from '../../server/domain/conversations.ts'
import { setConversationSeat } from '../../server/domain/guest-threads/repository.ts'
import { sendEmail } from '../../server/utils/email-delivery.ts'
import { applyResendEmailEvent, compareDeliveryStatus, createDeliveryReceipt, deliverGuestThreadEmail, deliverReceiptEmail, getDeliveryById, isDeliverySent } from '../../server/domain/guest-threads/deliveries.ts'
import { renderNotificationEmail } from '../../server/emails/render.ts'
import { domainUpdateMessage } from '../../server/notifications/events.ts'
import { buildDashboardUrl } from '../../server/utils/dashboard-links.ts'
import { guestContactReceivedMessage, guestThreadReplyMessage } from '../../server/notifications/guest-events.ts'
import { receiveGuestEmail, receiveMemberEmail } from '../../server/domain/guest-threads/inbound-email.ts'
import { buildReplyToken, InboundEmailRejection, parseReplyToAddress } from '../../server/utils/reply-address.ts'
import { notifyGuestThreadReply, notifyOrganizationInvitationAccepted, notifyOwner } from '../../server/utils/notifications.ts'
import { registerDevice } from '../../server/domain/devices.ts'
import type { CloudflareEnv } from '../../server/utils/auth.ts'
import { reconcileProductNewsContacts, reconcileProductNewsFromProvider, syncProductNewsContact } from '../../server/domain/product-news-contacts.ts'
import { setCategoryEmail, getNotificationPreferences, setNotificationPreference } from '../../server/domain/notification-preferences.ts'
import { sendArticleBroadcast } from '../../server/domain/article-broadcast.ts'
import { buildUnsubscribeUrls } from '../../server/utils/unsubscribe.ts'
import { applySchema } from './support/schema.ts'

const SEGMENT = 'segment-product-news'
const TOPIC = 'topic-product-news'
const PROVIDER_ENV = {
  EMAIL_DELIVERY_MODE: 'provider',
  RESEND_API_KEY: 're_controlled_fake_resend',
  EMAIL_FROM: 'Blawby <hello@blawby.com>',
  RESEND_PRODUCT_NEWS_SEGMENT_ID: SEGMENT,
  RESEND_PRODUCT_NEWS_TOPIC_ID: TOPIC,
  NUXT_PUBLIC_PLATFORM_DOMAIN: 'https://proof.example',
}

interface FakeContact { id: string; email: string; unsubscribed: boolean; segments: Set<string>; topics: Map<string, 'opt_in' | 'opt_out'> }
interface FakeCall { method: string; path: string; body: unknown; idempotencyKey: string | null }

/**
 * Resend's HTTP API as the SDK calls it, held in memory. The SDK under test
 * is the real one; only the network below it is replaced.
 */
function fakeResend(t: TestContext) {
  const contacts = new Map<string, FakeContact>()
  const broadcasts = new Map<string, { status: 'draft' | 'sent'; body: Record<string, unknown> }>()
  const emails = new Map<string, Record<string, unknown>>()
  const emailIdempotencyKeys = new Map<string, string>()
  const calls: FakeCall[] = []
  const failures = new Map<string, number>()
  let sequence = 0
  let loseEmailResponse = false
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  const notFound = () => json({ statusCode: 404, name: 'not_found', message: 'Not found' }, 404)
  const find = (key: string) => contacts.get(key) ?? [...contacts.values()].find(contact => contact.id === key)

  t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://api.resend.com')
    const method = init.method ?? 'GET'
    const path = decodeURIComponent(url.pathname)
    const body = init.body ? JSON.parse(String(init.body)) : null
    const idempotencyKey = new Headers(init.headers).get('Idempotency-Key')
    calls.push({ method, path, body, idempotencyKey })
    const route = `${method} ${path}`
    const remaining = [...failures.keys()].find(prefix => route.startsWith(prefix))
    if (remaining) {
      const count = failures.get(remaining)!
      if (count <= 1) failures.delete(remaining)
      else failures.set(remaining, count - 1)
      return json({ statusCode: 500, name: 'internal_server_error', message: `injected failure for ${route}` }, 500)
    }
    let match: RegExpMatchArray | null
    if (route === 'POST /emails') {
      const existing = idempotencyKey ? emailIdempotencyKeys.get(idempotencyKey) : null
      if (existing) {
        const { id: _id, object: _object, message_id: _messageId, last_event: _event, ...original } = emails.get(existing)!
        if (JSON.stringify(original) !== JSON.stringify(body)) return json({ statusCode: 409, name: 'invalid_idempotent_request', message: 'Idempotency key already used for a different request' }, 409)
        return json({ id: existing })
      }
      const id = `email-${++sequence}`
      emails.set(id, { ...body, id, object: 'email', message_id: `<${id}@resend.provider-proof.com>`, last_event: 'delivered' })
      if (idempotencyKey) emailIdempotencyKeys.set(idempotencyKey, id)
      if (loseEmailResponse) {
        loseEmailResponse = false
        throw new TypeError('injected connection loss after provider acceptance')
      }
      return json({ id })
    }
    if ((match = path.match(/^\/emails\/([^/]+)$/)) && method === 'GET') {
      const email = emails.get(match[1]!)
      if (!email) return notFound()
      const { headers: _headers, ...retrieved } = email
      return json(retrieved)
    }
    if (route === 'POST /contacts') {
      const contact: FakeContact = {
        id: `contact-${++sequence}`, email: body.email, unsubscribed: body.unsubscribed ?? false,
        segments: new Set((body.segments ?? []).map((segment: { id: string }) => segment.id)),
        topics: new Map((body.topics ?? []).map((topic: { id: string; subscription: 'opt_in' | 'opt_out' }) => [topic.id, topic.subscription])),
      }
      contacts.set(contact.email, contact)
      return json({ object: 'contact', id: contact.id })
    }
    if ((match = path.match(/^\/segments\/([^/]+)\/contacts$/)) && method === 'GET') {
      const members = [...contacts.values()].filter(contact => contact.segments.has(match![1]!))
      return json({ object: 'list', has_more: false, data: members.map(({ id, email, unsubscribed }) => ({ id, email, unsubscribed })) })
    }
    if ((match = path.match(/^\/contacts\/([^/]+)\/segments\/([^/]+)$/))) {
      const contact = find(match[1]!)
      if (!contact) return notFound()
      if (method === 'POST') contact.segments.add(match[2]!)
      else contact.segments.delete(match[2]!)
      return json({ id: match[2] })
    }
    if ((match = path.match(/^\/contacts\/([^/]+)\/segments$/))) {
      const contact = find(match[1]!)
      if (!contact) return notFound()
      return json({ object: 'list', has_more: false, data: [...contact.segments].map(id => ({ id, name: id, created_at: '' })) })
    }
    if ((match = path.match(/^\/contacts\/([^/]+)\/topics$/))) {
      const contact = find(match[1]!)
      if (!contact) return notFound()
      if (method === 'PATCH') {
        for (const topic of body) contact.topics.set(topic.id, topic.subscription)
        return json({ id: contact.id })
      }
      return json({ object: 'list', has_more: false, data: [{ id: TOPIC, name: 'Product News', description: null, subscription: contact.topics.get(TOPIC) ?? 'opt_in' }] })
    }
    if ((match = path.match(/^\/contacts\/([^/]+)$/))) {
      const contact = find(match[1]!)
      if (!contact) return notFound()
      if (method === 'PATCH') {
        if (typeof body.unsubscribed === 'boolean') contact.unsubscribed = body.unsubscribed
        return json({ object: 'contact', id: contact.id })
      }
      return json({ object: 'contact', id: contact.id, email: contact.email, unsubscribed: contact.unsubscribed, created_at: '', first_name: null, last_name: null, properties: {} })
    }
    if (route === 'POST /broadcasts') {
      const id = `broadcast-${++sequence}`
      broadcasts.set(id, { status: body.send ? 'sent' : 'draft', body })
      return json({ id })
    }
    if ((match = path.match(/^\/broadcasts\/([^/]+)\/send$/))) {
      const broadcast = broadcasts.get(match[1]!)
      if (!broadcast) return notFound()
      if (broadcast.status !== 'draft') return json({ statusCode: 422, name: 'validation_error', message: 'Broadcast already sent' }, 422)
      broadcast.status = 'sent'
      return json({ id: match[1] })
    }
    if ((match = path.match(/^\/broadcasts\/([^/]+)$/))) {
      const broadcast = broadcasts.get(match[1]!)
      if (!broadcast) return notFound()
      if (method === 'DELETE') { broadcasts.delete(match[1]!); return json({ object: 'broadcast', id: match[1], deleted: true }) }
      return json({ object: 'broadcast', id: match[1], status: broadcast.status })
    }
    throw new Error(`Unhandled fake Resend route ${route}`)
  })

  return {
    contacts, broadcasts, calls, emails,
    failNext(routePrefix: string, times = 1) { failures.set(routePrefix, times) },
    loseNextEmailResponse() { loseEmailResponse = true },
    addContact(email: string, state: { unsubscribed?: boolean; segments?: string[]; topic?: 'opt_in' | 'opt_out' }) {
      contacts.set(email, { id: `contact-${++sequence}`, email, unsubscribed: state.unsubscribed ?? false, segments: new Set(state.segments ?? []), topics: new Map(state.topic ? [[TOPIC, state.topic]] : []) })
    },
    writes() { return calls.filter(call => call.method !== 'GET') },
  }
}

async function runtimeWithSchema() {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'resend-native-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: `
      export class Hub {
        constructor(ctx) { this.ctx = ctx }
        async fetch(request) {
          if (new URL(request.url).pathname === '/observed') return Response.json((await this.ctx.storage.get('observed')) ?? [])
          const observed = (await this.ctx.storage.get('observed')) ?? []
          observed.push(await request.json())
          await this.ctx.storage.put('observed', observed)
          return new Response(null, { status: 204 })
        }
      }
      export default { fetch() { return new Response('ok') } }
    ` } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'resend-native-proof', exportName: 'Hub' } },
  } }] })
  const db = await runtime.getD1Database('DB')
  await applySchema(db)
  const bindings = await runtime.getBindings<{ GUEST_INBOX_HUBS: DurableObjectNamespace }>()
  return { runtime, db, hubs: bindings.GUEST_INBOX_HUBS }
}

const emailEvent = (type: string, emailId: string, extra: Record<string, unknown> = {}) => ({
  type, created_at: '2026-09-27T00:00:00.000Z',
  data: { email_id: emailId, created_at: '2026-09-27T00:00:00.000Z', from: 'hello@blawby.com', to: ['guest@provider-proof.com'], subject: 'Proof', message_id: '<proof@resend.provider-proof.com>', ...extra },
}) as Parameters<typeof applyResendEmailEvent>[2]

/** A member reply these tests expect to complete reports nothing; a report fails the test with its error. */
const unexpectedReport = async (error: unknown) => { throw error }

test('email purpose controls Resend unsubscribe headers and invalid required state never reaches the provider', async (t) => {
  const resend = fakeResend(t)
  const localUnsubscribe = await buildUnsubscribeUrls({
    NUXT_PUBLIC_PLATFORM_DOMAIN: 'http://localhost:3000', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-unsubscribe-proof',
  }, { userId: 'user-proof', category: 'reviews' }, 'subscribed')
  assert(localUnsubscribe)
  const footerUrl = new URL(localUnsubscribe.pageUrl)
  const oneClickUrl = new URL(localUnsubscribe.oneClickUrl)
  assert.equal(footerUrl.origin, 'http://localhost:3000')
  assert.equal(oneClickUrl.origin, 'http://localhost:3000')
  assert.equal(footerUrl.pathname, '/unsubscribe')
  assert.equal(oneClickUrl.pathname, '/api/public/notifications/unsubscribe')
  assert.equal(footerUrl.search, oneClickUrl.search)
  assert.equal(footerUrl.searchParams.get('user'), 'user-proof')
  assert.equal(footerUrl.searchParams.get('category'), 'reviews')
  assert.match(footerUrl.searchParams.get('token')!, /^[a-f0-9]{32}$/)
  const input = {
    to: 'guest@provider-proof.com', subject: 'Proof subject', html: '<p>Proof</p>', text: 'Proof', replyTo: 'reply@proof.example', emailPurpose: 'transactional' as const,
    fromName: 'Proof Cafe', idempotencyKey: 'guest-thread-email:proof', unsubscribeOneClickUrl: 'https://proof.example/api/public/notifications/unsubscribe?token=t',
  }

  assert.deepEqual(await sendEmail({ ...PROVIDER_ENV }, input), { status: 'sent', messageId: 'email-1' })
  const [sent] = resend.calls
  assert.equal(sent!.idempotencyKey, 'guest-thread-email:proof')
  assert.deepEqual(sent!.body, {
    from: 'Proof Cafe <hello@blawby.com>', to: ['guest@provider-proof.com'], reply_to: 'reply@proof.example',
    subject: 'Proof subject', html: '<p>Proof</p>', text: 'Proof',
  })

  for (const emailPurpose of [undefined, 'digest']) {
    assert.deepEqual(await sendEmail(PROVIDER_ENV, { ...input, emailPurpose } as unknown as Parameters<typeof sendEmail>[1]), {
      status: 'failed', code: 'EMAIL_PURPOSE_REQUIRED', error: 'EMAIL_PURPOSE_REQUIRED: a valid email purpose is required',
    })
  }
  for (const emailPurpose of ['subscribed', 'promotional'] as const) {
    assert.deepEqual(await sendEmail(PROVIDER_ENV, { ...input, emailPurpose, unsubscribeOneClickUrl: null }), {
      status: 'failed', code: 'EMAIL_UNSUBSCRIBE_REQUIRED', error: 'EMAIL_UNSUBSCRIBE_REQUIRED: subscribed and promotional email require one-click unsubscribe',
    })
  }
  assert.equal(resend.calls.length, 1, 'invalid email purpose or missing opt-out must not contact Resend')

  for (const emailPurpose of ['subscribed', 'promotional'] as const) {
    const messageId = `email-${resend.calls.length + 1}`
    assert.deepEqual(await sendEmail(PROVIDER_ENV, { ...input, emailPurpose, idempotencyKey: `guest-thread-email:${emailPurpose}` }), { status: 'sent', messageId })
    assert.deepEqual(resend.calls.at(-1)!.body, {
      from: 'Proof Cafe <hello@blawby.com>', to: ['guest@provider-proof.com'], reply_to: 'reply@proof.example',
      subject: 'Proof subject', html: '<p>Proof</p>', text: 'Proof',
      headers: { 'List-Unsubscribe': '<https://proof.example/api/public/notifications/unsubscribe?token=t>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    })
  }

  // log_only and the RFC 2606 domains never reach Resend; provider mode refuses
  // a reserved address with a coded failure rather than reporting it sent.
  const logOnly = await sendEmail({ ...PROVIDER_ENV, EMAIL_DELIVERY_MODE: 'log_only' }, input)
  assert.equal(logOnly.status, 'sent')
  assert.match((logOnly as { messageId: string }).messageId, /^log-only:email:/)
  assert.deepEqual(await sendEmail({ ...PROVIDER_ENV }, { ...input, to: 'fixture@example.test' }),
    { status: 'failed', code: 'RESERVED_TEST_EMAIL_DOMAIN', error: 'RESERVED_TEST_EMAIL_DOMAIN: the recipient is on a reserved test domain that cannot receive mail' })
  // The sender and the delivery mode are required configuration, never defaulted.
  const { EMAIL_FROM: _from, ...withoutSender } = PROVIDER_ENV
  assert.deepEqual(await sendEmail(withoutSender, input), { status: 'failed', code: 'EMAIL_FROM_REQUIRED', error: 'EMAIL_FROM_REQUIRED: EMAIL_FROM is not configured' })
  await assert.rejects(sendEmail({ ...PROVIDER_ENV, EMAIL_DELIVERY_MODE: undefined }, input), { status: 503, data: { code: 'EMAIL_DELIVERY_MODE_REQUIRED', field: 'EMAIL_DELIVERY_MODE' } })
  await assert.rejects(sendEmail({ ...PROVIDER_ENV, EMAIL_DELIVERY_MODE: 'log-only' }, input), { status: 503, data: { code: 'INVALID_EMAIL_DELIVERY_MODE', field: 'EMAIL_DELIVERY_MODE' } })
  assert.equal(resend.calls.length, 3)

  for (const invalid of [
    { inReplyTo: 'resend-api-uuid' },
    { inReplyTo: '<missing-domain>' },
    { inReplyTo: '<valid@proof.example>\r\nBcc: victim@proof.example' },
    { references: ['<root@proof.example>', 'content-sha256:dedupe-only'] },
  ]) {
    assert.deepEqual(await sendEmail(PROVIDER_ENV, { ...input, ...invalid }), {
      status: 'failed', code: 'EMAIL_THREAD_HEADERS_INVALID', error: 'EMAIL_THREAD_HEADERS_INVALID: email reply references must be genuine RFC Message-IDs',
    })
  }
  assert.equal(resend.calls.length, 3, 'invalid threading headers must not contact Resend')
  assert.deepEqual(await sendEmail(PROVIDER_ENV, {
    ...input, idempotencyKey: 'guest-thread-email:threaded', inReplyTo: '<parent@proof.example>', references: ['<root@proof.example>', '<parent@proof.example>'],
  }), { status: 'sent', messageId: 'email-4' })
  assert.deepEqual(resend.calls.at(-1)!.body, {
    from: 'Proof Cafe <hello@blawby.com>', to: ['guest@provider-proof.com'], reply_to: 'reply@proof.example',
    subject: 'Proof subject', html: '<p>Proof</p>', text: 'Proof',
    headers: { 'In-Reply-To': '<parent@proof.example>', References: '<root@proof.example> <parent@proof.example>' },
  })

  // A rejection Resend answered and a request it never answered both fail, with the reason.
  resend.failNext('POST /emails')
  const rejected = await sendEmail({ ...PROVIDER_ENV }, input)
  assert.equal(rejected.status, 'failed')
  assert.match((rejected as { error: string }).error, /^RESEND_REJECTED: 500 internal_server_error: injected failure/)
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('network down') })
  const unanswered = await sendEmail({ ...PROVIDER_ENV }, input)
  assert.equal(unanswered.status, 'failed')
  assert.match((unanswered as { error: string }).error, /^RESEND_REJECTED: no response /)
})

test('demo email receipts are logged without calling Resend in provider mode', async (t) => {
  const resend = fakeResend(t)
  const { runtime, db } = await runtimeWithSchema()
  try {
    const email = { to: 'guest@provider-proof.com', subject: 'Demo acknowledgement', text: 'Demo', html: '<p>Demo</p>', emailPurpose: 'transactional' as const }
    for (const subdomain of ['demo', 'saltleaf-stays-demo', 'cedar-legal', 'live-business']) {
      await db.prepare('INSERT INTO organization (id,name,slug,subdomain,default_currency,timezone) VALUES (?,?,?,?,?,?)')
        .bind(subdomain, subdomain, subdomain, subdomain, 'USD', 'UTC').run()
      const conversationId = `contact-${subdomain}`
      await db.batch(requestInsertQueries({ id: conversationId, kind: 'contact', organization_id: subdomain, location_id: null, booking_id: null, user_id: null,
        payload: { guest: { name: 'Guest', email: email.to, phone: null }, subject: 'Question', consent_at: null, ip_hash: null },
        created_at: new Date().toISOString() }).map(write => db.prepare(write.query).bind(...write.params)))
      const message = await appendMessage(db, { conversationId, authorKind: 'guest', authorUserId: null, channel: 'web', body: 'Question' })
      const receipt = await createDeliveryReceipt(db, { subject: { messageId: message.id }, channel: 'email', provider: 'resend', purpose: 'guest_acknowledgement', idempotencyKey: `message-${subdomain}` })
      const input = { env: PROVIDER_ENV, delivery: receipt, threadId: conversationId, email }
      const sent = await deliverReceiptEmail(db, input)
      assert.equal(sent.status, 'sent')
      const stored = await getDeliveryById(db, receipt.id)
      assert.equal(stored?.provider, subdomain === 'live-business' ? 'resend' : 'log_only')
      assert.match(stored?.provider_message_id ?? '', subdomain === 'live-business' ? /^email-/ : /^log-only:email:/)
      assert.equal(await deliverReceiptEmail(db, input).then(row => row.provider_message_id), stored?.provider_message_id)
    }
    assert.deepEqual(resend.calls.map(call => [call.method, call.path]), [['POST', '/emails']])
  } finally {
    await runtime.dispose()
  }
})

test('demo delivery records a selected email and a skipped push independently', async t => {
  const resend = fakeResend(t)
  const { runtime, db } = await runtimeWithSchema()
  try {
    await db.prepare("INSERT INTO organization (id, name, slug, subdomain, default_currency, timezone) VALUES ('demo-org', 'Demo', 'demo-org', 'demo', 'USD', 'UTC')").run()
    await db.prepare("INSERT INTO user (id, name, email) VALUES ('demo-owner', 'Owner', 'owner@provider-proof.com')").run()
    await db.prepare("INSERT INTO member (id, organizationId, userId, role) VALUES ('demo-member', 'demo-org', 'demo-owner', 'owner')").run()
    await db.prepare("INSERT INTO session (id, expiresAt, token, userId) VALUES ('demo-session', unixepoch() + 3600, 'demo-token', 'demo-owner')").run()
    await registerDevice(db, { kind: 'web', userId: 'demo-owner', sessionId: 'demo-session',
      endpoint: 'https://fcm.googleapis.com/push/demo', p256dh: 'proof-key', auth: 'proof-auth' })
    await setNotificationPreference(db, PROVIDER_ENV, 'demo-owner', 'organization_and_billing', { email: true, whatsapp: false, push: true })

    const invitation = { organizationId: 'demo-org', organizationName: 'Demo', organizationSlug: 'demo-org', inviterUserId: 'demo-owner',
      invitationId: 'demo-invitation', inviteeEmail: 'invitee@provider-proof.com' }
    await notifyOrganizationInvitationAccepted(PROVIDER_ENV, db, invitation)
    await notifyOrganizationInvitationAccepted(PROVIDER_ENV, db, invitation)
    const outcomes = await db.prepare("SELECT provider, status, provider_message_id FROM guest_thread_deliveries WHERE channel = 'push'").all()
    assert.deepEqual(outcomes.results, [{ provider: 'web_push', status: 'skipped', provider_message_id: null }])

    const dashboardUrl = buildDashboardUrl({ env: PROVIDER_ENV, organizationId: invitation.organizationId, organizationSlug: invitation.organizationSlug }, 'organization.domains')
    const message = domainUpdateMessage({ domain: 'demo.proof.example', hostnames: ['demo.proof.example'], status: 'active',
      error: null, records: [], apexNote: null, dashboardUrl })
    assert.equal(message.primaryAction?.url, 'https://proof.example/dashboard/demo-org/website/preferences/domains')
    const env = { ...PROVIDER_ENV, DB: db, BETTER_AUTH_SECRET: 'demo-alert-proof-secret-long-enough-for-auth',
      BETTER_AUTH_URL: 'https://proof.example', STRIPE_SECRET_KEY: 'sk_test_demo_alert_no_stripe_requests' } as unknown as CloudflareEnv
    await notifyOwner(env, db, {
      organizationId: 'demo-org', template: 'domain_update', title: message.title, payload: {}, message,
      idempotencyKey: 'demo-domain-active', entity: { type: 'domain', id: 'demo-domain' },
    })
    const alerts = await db.prepare("SELECT channel, provider, status FROM guest_thread_deliveries WHERE purpose = 'owner_alert' ORDER BY channel").all()
    assert.deepEqual(alerts.results, [
      { channel: 'email', provider: 'log_only', status: 'sent' },
      { channel: 'push', provider: 'web_push', status: 'skipped' },
    ])
    assert.deepEqual(resend.calls, [])
  } finally {
    await runtime.dispose()
  }
})

test('conversation email uses provider-assigned ancestry and freezes each delivery across replies, brand edits and retry', async (t) => {
  const resend = fakeResend(t)
  const { runtime, db, hubs } = await runtimeWithSchema()
  const guestEmail = 'guest@provider-proof.com'
  try {
    for (const organization of ['thread-owner', 'other-owner']) {
      await db.prepare('INSERT INTO organization (id,name,slug,subdomain,default_currency,timezone) VALUES (?,?,?,?,?,?)')
        .bind(organization, organization, organization, organization, 'USD', 'UTC').run()
    }
    const now = new Date().toISOString()
    for (const [id, organizationId] of [['conversation', 'thread-owner'], ['other-conversation', 'other-owner']]) {
      await db.batch(requestInsertQueries({ id: id!, kind: 'contact', organization_id: organizationId!, location_id: null, booking_id: null, user_id: null,
        payload: { guest: { name: 'Guest', email: guestEmail, phone: null }, subject: 'Question', consent_at: null, ip_hash: null },
        created_at: now }).map(write => db.prepare(write.query).bind(...write.params)))
    }
    const message = guestContactReceivedMessage({ guestName: 'Guest', organizationName: 'Original brand', organizationLogoUrl: null,
      subject: 'Question', productTitle: null, message: 'Is there parking?', consentAcknowledged: false })
    const rootEmail = { to: guestEmail, fromName: 'Original brand', ...await renderNotificationEmail(message, { platformDomain: 'proof.example' }) }
    const foreignEntry = await appendMessage(db, { conversationId: 'other-conversation', authorKind: 'guest', authorUserId: null, channel: 'web', body: 'Other business question' })
    const foreignReceipt = await createDeliveryReceipt(db, { subject: { messageId: foreignEntry.id }, channel: 'email', provider: 'resend', purpose: 'guest_acknowledgement', idempotencyKey: 'email:foreign-root' })
    const webhookEnv = { ...await runtime.getBindings<CloudflareEnv>(), ...PROVIDER_ENV, GUEST_INBOX_HUBS: hubs }
    // Resend's send answer carries no RFC Message-ID; its webhook records it, and later email answers what is recorded.
    const delivered = async (row: Awaited<ReturnType<typeof deliverReceiptEmail>>) => {
      const messageId = resend.emails.get(row.provider_message_id!)!.message_id
      await applyResendEmailEvent(db, webhookEnv, emailEvent('email.sent', row.provider_message_id!, { message_id: messageId }))
      const recorded = (await getDeliveryById(db, row.id))!
      assert.equal(recorded.email_message_id, messageId)
      return recorded
    }
    const foreign = await delivered(await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: foreignReceipt, threadId: 'other-conversation', email: { ...rootEmail, subject: 'Other business confirmation' } }))
    const opening = await appendMessage(db, { conversationId: 'conversation', authorKind: 'guest', authorUserId: null, channel: 'web', body: 'Is there parking?' })
    const rootReceipt = await createDeliveryReceipt(db, { subject: { messageId: opening.id }, channel: 'email', provider: 'resend', purpose: 'guest_acknowledgement', idempotencyKey: 'email:conversation-root' })
    const sentRoot = await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: rootReceipt, threadId: 'conversation', email: rootEmail })
    assert.equal(isDeliverySent(sentRoot), true, 'Resend\'s answer with the email id is a sent email')
    assert.equal(sentRoot.email_message_id, null)
    assert.equal(resend.calls.filter(call => call.method === 'GET').length, 0, 'nothing polls Resend for the Message-ID')
    const root = await delivered(sentRoot)
    assert.equal(root.email_message_id, resend.emails.get(root.provider_message_id!)!.message_id)
    assert.equal(resend.emails.get(root.provider_message_id!)!.headers, undefined, 'another tenant cannot supply this confirmation ancestry')
    const ownerReceipt = await createDeliveryReceipt(db, { subject: { messageId: opening.id }, channel: 'email', provider: 'resend', purpose: 'owner_alert', idempotencyKey: 'email:owner-alert' })
    const owner = await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: ownerReceipt, threadId: 'conversation', email: { ...rootEmail, subject: 'Staff-only alert', to: 'owner@provider-proof.com' } })

    const guestMessageId = '<guest-first@provider-proof.com>'
    const inboundEnv = { ...PROVIDER_ENV, DB: db, GUEST_INBOX_HUBS: hubs, BETTER_AUTH_SECRET: 'threading-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example',
      STRIPE_SECRET_KEY: 'sk_test_threading_no_stripe_requests', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'threading-proof' } as unknown as CloudflareEnv
    const incoming = { from: guestEmail, subject: `Re: ${rootEmail.subject}`, messageId: guestMessageId, inReplyTo: root.email_message_id, references: root.email_message_id }
    await receiveGuestEmail(inboundEnv, { entryId: opening.id, token: await buildReplyToken(inboundEnv.EMAIL_REPLY_SECRET!, opening.id, { kind: 'guest' }),
      body: 'Thanks. Is parking free?', files: [], messageId: guestMessageId, headers: incoming })
    const ingested = await db.prepare("SELECT payload_json FROM messages WHERE conversation_id='conversation' AND author_kind='guest' AND channel='email'").first<string>('payload_json')
    assert.deepEqual(JSON.parse(ingested!).email, incoming, 'the actual inbound pipeline retains the parsed RFC identity and subject')
    const replyMessage = guestThreadReplyMessage({ organizationName: 'Original brand', organizationLogoUrl: null, body: 'Yes, parking is free.' })
    const replyEmail = { to: guestEmail, fromName: 'Original brand', ...await renderNotificationEmail(replyMessage, { platformDomain: 'proof.example' }) }
    const firstEntry = await appendMessage(db, { conversationId: 'conversation', authorKind: 'member', authorUserId: null, channel: 'email', body: 'Yes, parking is free.' })
    const firstReceipt = await createDeliveryReceipt(db, { subject: { messageId: firstEntry.id }, channel: 'email', provider: 'resend', purpose: 'member_reply', idempotencyKey: 'email:first-staff' })
    const first = await delivered(await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: firstReceipt, threadId: 'conversation', email: replyEmail }))
    assert.deepEqual(resend.emails.get(first.provider_message_id!)!.headers, { 'In-Reply-To': guestMessageId, References: `${root.email_message_id} ${guestMessageId}` })
    assert.equal(resend.emails.get(first.provider_message_id!)!.subject, `Re: ${rootEmail.subject}`)
    const secondEntry = await appendMessage(db, { conversationId: 'conversation', authorKind: 'member', authorUserId: null, channel: 'email', body: 'The entrance is on the left.' })
    const secondReceipt = await createDeliveryReceipt(db, { subject: { messageId: secondEntry.id }, channel: 'email', provider: 'resend', purpose: 'member_reply', idempotencyKey: 'email:second-staff' })
    const second = await delivered(await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: secondReceipt, threadId: 'conversation', email: { ...replyEmail, text: secondEntry.body! } }))
    const secondPayload = resend.emails.get(second.provider_message_id!)!
    assert.deepEqual(secondPayload.headers, { 'In-Reply-To': first.email_message_id, References: `${root.email_message_id} ${guestMessageId} ${first.email_message_id}` })
    assert.equal(secondPayload.subject, `Re: ${rootEmail.subject}`)
    assert.ok(!JSON.stringify(secondPayload.headers).includes(String(foreign.email_message_id)))
    assert.ok(!JSON.stringify(secondPayload.headers).includes(String(resend.emails.get(owner.provider_message_id!)!.message_id)))

    const pendingEntry = await appendMessage(db, { conversationId: 'conversation', authorKind: 'member', authorUserId: null, channel: 'email', body: 'We close at six.' })
    const pendingReceipt = await createDeliveryReceipt(db, { subject: { messageId: pendingEntry.id }, channel: 'email', provider: 'resend', purpose: 'member_reply', idempotencyKey: 'email:pending-staff' })
    const pending = await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: pendingReceipt, threadId: 'conversation', email: { ...replyEmail, text: pendingEntry.body! } })
    assert.equal(isDeliverySent(pending), true, 'sent before its delivered webhook arrives')
    assert.equal(pending.email_message_id, null)
    const pendingPayload = resend.emails.get(pending.provider_message_id!)!
    assert.equal(pendingPayload.subject, `Re: ${rootEmail.subject}`)
    assert.deepEqual(pendingPayload.headers, { 'In-Reply-To': second.email_message_id, References: `${root.email_message_id} ${guestMessageId} ${first.email_message_id} ${second.email_message_id}` })
    // Sending it again, even with an edited brand and draft, returns the sent email and sends nothing.
    const outboundCount = resend.calls.filter(call => call.path === '/emails' && call.method === 'POST').length
    await db.prepare("UPDATE organization SET name='Edited brand' WHERE id='thread-owner'").run()
    const editedReply = { ...replyEmail, subject: 'Edited subject', fromName: 'Edited brand', html: '<p>Changed draft</p>', text: 'Changed draft' }
    assert.deepEqual(await deliverReceiptEmail(db, { env: { ...PROVIDER_ENV, EMAIL_FROM: 'Edited sender <edited@provider-proof.com>' }, delivery: pending, threadId: 'conversation', email: editedReply }), pending)
    assert.equal(resend.calls.filter(call => call.path === '/emails' && call.method === 'POST').length, outboundCount)

    const failedEntry = await appendMessage(db, { conversationId: 'conversation', authorKind: 'member', authorUserId: null, channel: 'email', body: 'Arriving at five is fine.' })
    const failedReceipt = await createDeliveryReceipt(db, { subject: { messageId: failedEntry.id }, channel: 'email', provider: 'resend', purpose: 'member_reply', idempotencyKey: 'email:failed-staff' })
    resend.failNext('POST /emails')
    const failed = await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: failedReceipt, threadId: 'conversation', email: replyEmail })
    assert.equal(failed.status, 'failed')
    assert.equal(failed.provider_message_id, null)
    const failedRequest = resend.calls.at(-1)!
    await appendMessage(db, { conversationId: 'conversation', authorKind: 'guest', authorUserId: null, channel: 'email', body: 'We will bring a car.',
      payload: { email: { from: guestEmail, subject: 'Latest guest subject', messageId: '<guest-latest@provider-proof.com>', inReplyTo: second.email_message_id, references: second.email_message_id } } })
    await assert.rejects(deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: failed, threadId: 'conversation', email: { ...editedReply, to: 'different@provider-proof.com' } }), /recipient differs from its recorded delivery/)
    const retried = await deliverReceiptEmail(db, { env: { ...PROVIDER_ENV, EMAIL_FROM: 'Edited sender <edited@provider-proof.com>' }, delivery: failed, threadId: 'conversation', email: editedReply })
    assert.equal(isDeliverySent(retried), true)
    assert.equal(retried.email_json, failed.email_json)
    const retriedRequest = resend.calls.findLast(call => call.path === '/emails' && call.method === 'POST')!
    assert.deepEqual(retriedRequest, failedRequest, 'retry sends exactly the frozen request and provider idempotency key')

    const changedEntry = await appendMessage(db, { conversationId: 'conversation', authorKind: 'member', authorUserId: null, channel: 'email', body: 'Contact changed.' })
    const changedReceipt = await createDeliveryReceipt(db, { subject: { messageId: changedEntry.id }, channel: 'email', provider: 'resend', purpose: 'member_reply', idempotencyKey: 'email:changed-recipient' })
    const changed = await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: changedReceipt, threadId: 'conversation', email: { ...replyEmail, to: 'different@provider-proof.com' } })
    assert.equal(resend.emails.get(changed.provider_message_id!)!.headers, undefined, 'a changed recipient cannot inherit another person\'s email history')
    await assert.rejects(deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: changedReceipt, threadId: 'other-conversation', email: replyEmail }), /does not belong to the targeted conversation/)

    // A missing Subject is valid mail. The genuine inbound identity remains
    // the parent; with no subject of the guest's to answer, the reply states
    // its own message rather than reusing the earlier confirmation's.
    const subjectlessMessageId = '<guest-without-subject@provider-proof.com>'
    await receiveGuestEmail(inboundEnv, { entryId: foreignEntry.id,
      token: await buildReplyToken(inboundEnv.EMAIL_REPLY_SECRET!, foreignEntry.id, { kind: 'guest' }),
      body: 'I have one more question.', files: [], messageId: subjectlessMessageId,
      headers: { from: guestEmail, subject: null, messageId: subjectlessMessageId, inReplyTo: foreign.email_message_id, references: foreign.email_message_id } })
    const subjectlessEntry = await appendMessage(db, { conversationId: 'other-conversation', authorKind: 'member', authorUserId: null, channel: 'email', body: 'Please ask.' })
    const subjectlessReceipt = await createDeliveryReceipt(db, { subject: { messageId: subjectlessEntry.id }, channel: 'email', provider: 'resend', purpose: 'member_reply', idempotencyKey: 'email:subjectless-parent' })
    const subjectlessReply = await delivered(await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: subjectlessReceipt, threadId: 'other-conversation', email: replyEmail }))
    assert.equal(isDeliverySent(subjectlessReply), true)
    const subjectlessPayload = resend.emails.get(subjectlessReply.provider_message_id!)!
    assert.equal(subjectlessPayload.subject, replyEmail.subject)
    assert.deepEqual(subjectlessPayload.headers, { 'In-Reply-To': subjectlessMessageId, References: `${foreign.email_message_id} ${subjectlessMessageId}` })

    // The domain also supports a caller with a content-hash dedupe identity
    // and no genuine RFC ID. The hash identifies ingestion, never ancestry.
    const hashIdentity = `content-sha256:${'b7'.repeat(32)}`
    const withoutRfcId = {
      entryId: foreignEntry.id,
      token: await buildReplyToken(inboundEnv.EMAIL_REPLY_SECRET!, foreignEntry.id, { kind: 'guest' }),
      body: 'This message has no RFC Message-ID.', files: [], messageId: hashIdentity,
      headers: { from: guestEmail, subject: 'Re: Other business confirmation', messageId: null,
        inReplyTo: subjectlessReply.email_message_id, references: subjectlessReply.email_message_id },
    }
    await receiveGuestEmail(inboundEnv, withoutRfcId)
    await receiveGuestEmail(inboundEnv, withoutRfcId)
    const ingestedWithoutId = (await db.prepare('SELECT payload_json FROM messages WHERE conversation_id = ? AND dedupe_key = ?')
      .bind('other-conversation', `email:${hashIdentity}`).all<{ payload_json: string }>()).results
    assert.equal(ingestedWithoutId.length, 1, 'repeating a content-hash identity records exactly one inbound entry')
    assert.deepEqual(JSON.parse(ingestedWithoutId[0]!.payload_json).email, withoutRfcId.headers)
    const hashReplyEntry = await appendMessage(db, { conversationId: 'other-conversation', authorKind: 'member', authorUserId: null, channel: 'email', body: 'Your message arrived.' })
    const hashReplyReceipt = await createDeliveryReceipt(db, { subject: { messageId: hashReplyEntry.id }, channel: 'email', provider: 'resend', purpose: 'member_reply', idempotencyKey: 'email:missing-rfc-parent' })
    const hashReply = await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: hashReplyReceipt, threadId: 'other-conversation', email: replyEmail })
    const hashReplyPayload = resend.emails.get(hashReply.provider_message_id!)!
    assert.equal(hashReplyPayload.subject, 'Re: Other business confirmation')
    assert.deepEqual(hashReplyPayload.headers, {
      'In-Reply-To': subjectlessReply.email_message_id,
      References: `${foreign.email_message_id} ${subjectlessMessageId} ${subjectlessReply.email_message_id}`,
    })
    assert.doesNotMatch(JSON.stringify(hashReplyPayload.headers), /content-sha256|(?:b7){32}/u, 'no dedupe hash becomes an RFC reply reference')

    const bounce = 'Resend bounced (Permanent): mailbox unavailable'
    assert.equal(await applyResendEmailEvent(db, webhookEnv, emailEvent('email.bounced', subjectlessReply.provider_message_id!, {
      message_id: subjectlessReply.email_message_id, bounce: { type: 'Permanent', subType: 'General', message: 'mailbox unavailable' },
    })), 'advanced')
    const bounced = (await getDeliveryById(db, subjectlessReply.id))!
    assert.deepEqual([bounced.status, bounced.error], ['failed', bounce])
    const beforeBounceRetry = resend.calls.filter(call => call.path === '/emails' && call.method === 'POST').length
    const bouncedRetry = await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: bounced, threadId: 'other-conversation', email: replyEmail })
    assert.deepEqual([bouncedRetry.status, bouncedRetry.error], ['failed', bounce])
    assert.equal((await getDeliveryById(db, bounced.id))!.error, bounce, 'the persisted terminal failure retains its actual bounce reason')
    assert.equal(resend.calls.filter(call => call.path === '/emails' && call.method === 'POST').length, beforeBounceRetry, 'a bounced provider identity is never sent again')

    const attempts = []
    for (const failure of ['rejected', 'ambiguous'] as const) {
      const entry = await appendMessage(db, { conversationId: 'other-conversation', authorKind: 'member', authorUserId: null, channel: 'email', body: `Retry boundary: ${failure}` })
      const receipt = await createDeliveryReceipt(db, { subject: { messageId: entry.id }, channel: 'email', provider: 'resend', purpose: 'member_reply', idempotencyKey: `email:expired-${failure}` })
      const acceptedBefore = resend.emails.size
      if (failure === 'rejected') resend.failNext('POST /emails')
      else resend.loseNextEmailResponse()
      const attempt = await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: receipt, threadId: 'other-conversation', email: { ...replyEmail, text: entry.body! } })
      assert.equal(attempt.status, 'failed')
      assert.equal(attempt.provider_message_id, null)
      assert.ok(attempt.email_json, 'the dispatcher itself persisted the frozen request before the failed send')
      assert.equal(resend.emails.size, acceptedBefore + Number(failure === 'ambiguous'), 'a lost response may conceal provider acceptance')
      attempts.push(attempt)
    }
    // A failed send, whether Resend refused it or its answer was lost, is sent again under the receipt's
    // id, Resend's idempotency key: the refused one is sent once, the lost one is the email Resend already took.
    const emailsBefore = resend.emails.size
    for (const attempt of attempts) {
      const retried = await deliverReceiptEmail(db, { env: PROVIDER_ENV, delivery: attempt, threadId: 'other-conversation', email: replyEmail })
      assert.equal(isDeliverySent(retried), true)
      assert.equal(retried.email_json, attempt.email_json, 'the retry sends the recorded request')
    }
    assert.equal(resend.emails.size, emailsBefore + 1, 'only the refused email is created by its retry')

    const explicit = await deliverGuestThreadEmail(db, { delivery: bounced, env: { ...PROVIDER_ENV,
      EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'local-reply-proof' }, to: guestEmail, fromName: replyEmail.fromName,
      email: replyEmail, conversationId: 'other-conversation', resend: true })
    assert.equal(explicit.status, 'sent')
    assert.equal(explicit.message_id, bounced.message_id)
    assert.notEqual(explicit.provider_message_id, bounced.provider_message_id)
    assert.equal(resend.emails.size, emailsBefore + 2)
    assert.equal(await applyResendEmailEvent(db, webhookEnv, emailEvent('email.delivered', bounced.provider_message_id!, {
      message_id: bounced.email_message_id,
    })), 'unchanged')
    assert.deepEqual([(await getDeliveryById(db, bounced.id))?.status, (await getDeliveryById(db, explicit.id))?.status], ['failed', 'sent'])
  } finally { await runtime.dispose() }
})

// A member's alerts about one conversation answer the alert before it by the
// RFC Message-ID Resend assigned, and each subject states its own message, so
// nobody opens an email to learn what the guest wrote. Its reply-to answers the
// guest as that member.
test('message alerts thread per recipient and replying to one answers the guest as the member', async (t) => {
  const resend = fakeResend(t)
  const { runtime, db, hubs } = await runtimeWithSchema()
  try {
    const env = { ...PROVIDER_ENV, DB: db, GUEST_INBOX_HUBS: hubs, BETTER_AUTH_SECRET: 'alert-thread-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: 'https://proof.example',
      STRIPE_SECRET_KEY: 'sk_test_alert_thread_no_stripe_requests', EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'alert-thread-proof', WHATSAPP_DELIVERY_MODE: 'log_only' } as unknown as CloudflareEnv
    await db.prepare("INSERT INTO organization (id,name,slug,subdomain,default_currency,timezone) VALUES ('inn','Harbor Inn','harbor','harbor','USD','UTC')").run()
    await db.prepare("INSERT INTO organization_locales (id,organization_id,locale,is_source,status) VALUES ('inn-en','inn','en',1,'published')").run()
    await db.prepare("INSERT INTO user (id,name,email,emailVerified) VALUES ('owner','Owner','owner@provider-proof.com',1)").run()
    await db.prepare("INSERT INTO member (id,organizationId,userId,role) VALUES ('owner-member','inn','owner','owner')").run()
    await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES ('owner', 'messages', 1, 0, 1)").run()
    const now = new Date().toISOString()
    const asked = crypto.randomUUID()
    await db.batch(requestInsertQueries({ id: asked, kind: 'contact', organization_id: 'inn', location_id: null, booking_id: null, user_id: null,
      payload: { guest: { name: 'Jamie Rivera', email: 'guest@provider-proof.com', phone: null }, subject: 'Parking', consent_at: null, ip_hash: null },
      created_at: now }).map(write => db.prepare(write.query).bind(...write.params)))
    for (const body of ['Is parking free?', 'Can I park a van?', 'Thanks!']) {
      const entry = await appendMessage(db, { conversationId: asked, authorKind: 'guest', authorUserId: null, channel: 'email', body, dedupeKey: `guest:${body}` })
      await notifyGuestThreadReply(env, db, { organizationId: 'inn', threadId: asked, messageId: entry.id, submissionType: 'contact', submissionId: asked,
        participantLabel: 'Jamie Rivera', guestEmail: 'guest@provider-proof.com', inboundChannel: 'email' })
      // Resend's delivered webhook records the alert's Message-ID, which the next alert answers.
      const sent = [...resend.emails.values()].filter(email => (email.to as string[])[0] === 'owner@provider-proof.com').at(-1)!
      assert.equal(await applyResendEmailEvent(db, env, emailEvent('email.delivered', sent.id as string, { message_id: sent.message_id })), 'advanced')
    }
    const alerts = [...resend.emails.values()].filter(email => (email.to as string[])[0] === 'owner@provider-proof.com')
    assert.equal(alerts.length, 3)
    const ids = alerts.map(email => email.message_id as string)
    assert.deepEqual(alerts.map(email => email.subject), ['Message from Jamie Rivera: Is parking free?', 'Message from Jamie Rivera: Can I park a van?', 'Message from Jamie Rivera: Thanks!'])
    assert.equal(alerts[0]!.headers, undefined, 'the first alert starts the thread')
    assert.deepEqual(alerts[1]!.headers, { 'In-Reply-To': ids[0], References: ids[0] })
    assert.deepEqual(alerts[2]!.headers, { 'In-Reply-To': ids[1], References: `${ids[0]} ${ids[1]}` })
    // Each alert reads in its conversation: the new words lead, the earlier ones follow quietly.
    assert.match(alerts[2]!.text as string, /Thanks![\s\S]*Earlier in this conversation[\s\S]*Jamie Rivera: Is parking free\?[\s\S]*Jamie Rivera: Can I park a van\?/u)
    // An alert whose send threw is failed with its error on the delivery, where the conversation shows
    // it, and the guest's message still stands.
    resend.loseNextEmailResponse()
    const lost = await appendMessage(db, { conversationId: asked, authorKind: 'guest', authorUserId: null, channel: 'email', body: 'One more thing', dedupeKey: 'guest:one-more' })
    await notifyGuestThreadReply(env, db, { organizationId: 'inn', threadId: asked, messageId: lost.id, submissionType: 'contact', submissionId: asked,
      participantLabel: 'Jamie Rivera', guestEmail: 'guest@provider-proof.com', inboundChannel: 'email' })
    const lostAlert = await db.prepare("SELECT status, provider_message_id, error FROM guest_thread_deliveries WHERE message_id = ? AND channel = 'email' AND purpose = 'owner_alert'")
      .bind(lost.id).first<{ status: string; provider_message_id: string | null; error: string | null }>()
    assert.deepEqual([lostAlert?.status, lostAlert?.provider_message_id], ['failed', null])
    assert.ok(lostAlert?.error)
    const replyTo = [alerts[0]!.reply_to].flat()[0] as string
    const address = parseReplyToAddress(replyTo)
    // Each alert's reply-to names the guest message it was about, and every one answers the same conversation.
    assert.equal(new Set(alerts.map(email => [email.reply_to].flat()[0])).size, 3)

    // The owner answers from their mail client: the guest is emailed as the dashboard would, by the owner.
    assert.ok(address.kind === 'member')
    await receiveMemberEmail(env, { entryId: address.messageId, token: address.token, from: 'Owner@provider-proof.com', body: 'Yes, parking is free.', files: [], messageId: '<owner-1@provider-proof.com>' }, unexpectedReport)
    const toGuest = [...resend.emails.values()].filter(email => (email.to as string[])[0] === 'guest@provider-proof.com')
    assert.equal(toGuest.length, 1)
    assert.match(toGuest[0]!.text as string, /Yes, parking is free\./u)
    assert.deepEqual((await db.prepare("SELECT author_user_id, body FROM messages WHERE conversation_id = ? AND event_name = 'thread.member_reply'").bind(asked).all()).results,
      [{ author_user_id: 'owner', body: 'Yes, parking is free.' }])
    // A forged signature bounces, and nothing more reaches the guest.
    await assert.rejects(receiveMemberEmail(env, { entryId: address.messageId, token: await buildReplyToken('another-secret', address.messageId, { kind: 'member', userId: 'owner' }), from: 'owner@provider-proof.com',
      body: 'Hello', files: [], messageId: '<owner-2@provider-proof.com>' }, unexpectedReport), InboundEmailRejection)
    assert.equal([...resend.emails.values()].filter(email => (email.to as string[])[0] === 'guest@provider-proof.com').length, 1)

    // Muted, the owner hears nothing about the guest's next message: no email and no alert delivery. Unmuted, the next one alerts again.
    const ownerAlerts = () => [...resend.emails.values()].filter(email => (email.to as string[])[0] === 'owner@provider-proof.com').length
    const seat = { organizationId: 'inn', conversationId: asked, userId: 'owner' }
    assert.notEqual((await setConversationSeat(db, { ...seat, muted_at: true })).muted_at, null)
    const before = ownerAlerts()
    const quiet = await appendMessage(db, { conversationId: asked, authorKind: 'guest', authorUserId: null, channel: 'email', body: 'While muted', dedupeKey: 'guest:muted' })
    await notifyGuestThreadReply(env, db, { organizationId: 'inn', threadId: asked, messageId: quiet.id, submissionType: 'contact', submissionId: asked,
      participantLabel: 'Jamie Rivera', guestEmail: 'guest@provider-proof.com', inboundChannel: 'email' })
    assert.equal(ownerAlerts(), before)
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM guest_thread_deliveries WHERE message_id = ? AND purpose = 'owner_alert'").bind(quiet.id).first<{ n: number }>())?.n, 0)
    assert.equal((await setConversationSeat(db, { ...seat, muted_at: false })).muted_at, null)
    const heard = await appendMessage(db, { conversationId: asked, authorKind: 'guest', authorUserId: null, channel: 'email', body: 'After unmuting', dedupeKey: 'guest:unmuted' })
    await notifyGuestThreadReply(env, db, { organizationId: 'inn', threadId: asked, messageId: heard.id, submissionType: 'contact', submissionId: asked,
      participantLabel: 'Jamie Rivera', guestEmail: 'guest@provider-proof.com', inboundChannel: 'email' })
    assert.equal(ownerAlerts(), before + 1)
  } finally {
    await runtime.dispose()
  }
})

test('Resend delivery events move a guest-thread delivery forward only and publish when it moves', async (t) => {
  fakeResend(t)
  const { runtime, db, hubs } = await runtimeWithSchema()
  try {
    await db.prepare("INSERT INTO organization (id, name, slug, subdomain, default_currency, timezone) VALUES ('org-proof', 'Proof', 'proof', 'proof', 'USD', 'UTC')").run()
    const now = new Date().toISOString()
    const opening = requestInsertQueries({ id: 'thread-proof', kind: 'contact', organization_id: 'org-proof', location_id: null, booking_id: null, user_id: null, payload: { guest: { name: 'Guest', email: 'guest@provider-proof.com', phone: null }, subject: null, consent_at: null, ip_hash: null }, created_at: now })
    await db.batch(opening.map(write => db.prepare(write.query).bind(...write.params)))
    await appendMessage(db, { id: 'entry-proof', conversationId: 'thread-proof', authorKind: 'member', authorUserId: null, channel: 'email', body: 'Proof reply' })
    await db.prepare("INSERT INTO guest_thread_deliveries (id, message_id, channel, provider, purpose, status, provider_message_id) VALUES ('delivery-proof', 'entry-proof', 'email', 'resend', 'member_reply', 'sent', 'email-proof')").run()
    const env = { ...await runtime.getBindings<CloudflareEnv>(), GUEST_INBOX_HUBS: hubs }
    const status = async () => (await getDeliveryById(db, 'delivery-proof'))!.status
    const published = async () => (await (await hubs.get(hubs.idFromName('org-proof')).fetch('https://guest-inbox.internal/observed')).json()) as { type: string; conversation_id: string }[]

    assert.equal(await applyResendEmailEvent(db, env, emailEvent('email.sent', 'email-proof')), 'unchanged')
    for (const type of ['email.delivery_delayed', 'email.opened', 'email.clicked']) {
      assert.equal(await applyResendEmailEvent(db, env, emailEvent(type, 'email-proof')), 'ignored')
    }
    assert.equal(await status(), 'sent')
    assert.deepEqual(await published(), [])

    assert.equal(await applyResendEmailEvent(db, env, emailEvent('email.delivered', 'email-proof')), 'advanced')
    assert.equal(await status(), 'delivered')
    assert.deepEqual((await published()).map(event => [event.type, event.conversation_id]), [['MESSAGE_UPDATE', 'thread-proof']])

    // Duplicates, a late `sent`, a complaint and a late failure all leave delivered.
    for (const event of [
      emailEvent('email.delivered', 'email-proof'),
      emailEvent('email.sent', 'email-proof'),
      emailEvent('email.complained', 'email-proof'),
      emailEvent('email.bounced', 'email-proof', { bounce: { type: 'Permanent', subType: 'General', message: 'late' } }),
    ]) assert.equal(await applyResendEmailEvent(db, env, event), 'unchanged')
    assert.equal(await status(), 'delivered')
    assert.equal((await published()).length, 1)

    // Unknown provider ids — every Broadcast recipient's events — change nothing.
    assert.equal(await applyResendEmailEvent(db, env, emailEvent('email.delivered', 'broadcast-recipient-email')), 'no_delivery')

    await db.prepare("UPDATE guest_thread_deliveries SET status = 'sent', error = NULL WHERE id = 'delivery-proof'").run()
    assert.equal(await applyResendEmailEvent(db, env, emailEvent('email.suppressed', 'email-proof', { suppressed: { type: 'OnAccountSuppressionList', message: 'suppressed' } })), 'advanced')
    const failed = (await getDeliveryById(db, 'delivery-proof'))!
    assert.deepEqual([failed.status, failed.error], ['failed', 'Resend suppressed (OnAccountSuppressionList): suppressed'])
    assert.equal(await applyResendEmailEvent(db, env, emailEvent('email.delivered', 'email-proof')), 'unchanged')
    assert.equal(await applyResendEmailEvent(db, env, emailEvent('email.failed', 'email-proof', { failed: { reason: 'again' } })), 'unchanged')
    assert.equal(await status(), 'failed')

    assert.equal(compareDeliveryStatus('sent', 'delivered'), true)
    assert.equal(compareDeliveryStatus('delivered', 'sent'), false)
  } finally {
    await runtime.dispose()
  }
})

async function seedUsers(db: D1Database) {
  for (const statement of [
    "INSERT INTO user (id, name, email, emailVerified) VALUES ('user-on', 'On', 'on@provider-proof.com', 1)",
    "INSERT INTO user (id, name, email, emailVerified) VALUES ('user-off', 'Off', 'off@provider-proof.com', 1)",
    "INSERT INTO user (id, name, email, emailVerified) VALUES ('user-unverified', 'Unverified', 'unverified@provider-proof.com', 0)",
    "INSERT INTO user (id, name, email, emailVerified, banned) VALUES ('user-banned', 'Banned', 'banned@provider-proof.com', 1, 1)",
    "INSERT INTO user (id, name, email, emailVerified, isAnonymous) VALUES ('user-anonymous', 'Anonymous', 'anonymous@provider-proof.com', 1, 1)",
    "INSERT INTO user (id, name, email, emailVerified) VALUES ('user-fixture', 'Fixture', 'fixture@example.test', 1)",
    "INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES ('user-off', 'product_news', 0, 0, 0)",
    "INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES ('user-on', 'product_news', 1, 0, 0)",
  ]) await db.prepare(statement).run()
}

test('Product News reconciliation projects eligible users onto the Segment and Topic, and repeats as a no-op', async (t) => {
  const resend = fakeResend(t)
  const { runtime, db } = await runtimeWithSchema()
  try {
    await seedUsers(db)
    // Already in Resend: a banned person still in the Segment, and a Segment
    // visitor with no Blawby account, confirmed into the provider audience.
    resend.addContact('banned@provider-proof.com', { segments: [SEGMENT], topic: 'opt_in' })
    resend.addContact('gone@provider-proof.com', { segments: [SEGMENT], topic: 'opt_in' })

    const first = await reconcileProductNewsContacts(db, PROVIDER_ENV)
    assert.deepEqual(first.failures, [])
    assert.deepEqual(first.counts, { created: 2, segment_added: 2, segment_removed: 1, topic_subscribed: 1, topic_unsubscribed: 1, local_opted_out: 0 })
    const on = resend.contacts.get('on@provider-proof.com')!
    const off = resend.contacts.get('off@provider-proof.com')!
    assert.deepEqual([on.segments.has(SEGMENT), on.topics.get(TOPIC), on.unsubscribed], [true, 'opt_in', false])
    // A category opt-out is the Topic, never the global unsubscribe.
    assert.deepEqual([off.segments.has(SEGMENT), off.topics.get(TOPIC), off.unsubscribed], [true, 'opt_out', false])
    // Ineligible people leave the Segment but keep their global Contact.
    assert.equal(resend.contacts.get('banned@provider-proof.com')!.segments.has(SEGMENT), false)
    assert.equal(resend.contacts.get('gone@provider-proof.com')!.segments.has(SEGMENT), true)
    for (const email of ['unverified@provider-proof.com', 'anonymous@provider-proof.com', 'fixture@example.test']) {
      assert.equal(resend.contacts.has(email), false, `${email} must not become a Contact`)
    }
    const members = [...resend.contacts.values()].filter(contact => contact.segments.has(SEGMENT)).map(contact => contact.email).sort()
    assert.deepEqual(members, ['gone@provider-proof.com', 'off@provider-proof.com', 'on@provider-proof.com'])

    const writesBefore = resend.writes().length
    const second = await reconcileProductNewsContacts(db, PROVIDER_ENV)
    assert.deepEqual(second.counts, { created: 0, segment_added: 0, segment_removed: 0, topic_subscribed: 0, topic_unsubscribed: 0, local_opted_out: 0 })
    assert.equal(resend.writes().length, writesBefore)

    // A failed Resend operation is reported, not skipped over.
    resend.failNext('PATCH /contacts/on@provider-proof.com/topics')
    await db.prepare("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES ('user-on', 'product_news', 0, 0, 0) ON CONFLICT (user_id, category) DO UPDATE SET email_enabled = excluded.email_enabled").run()
    const failing = await reconcileProductNewsContacts(db, PROVIDER_ENV)
    assert.equal(failing.failures.length, 1)
    assert.match(failing.failures[0]!.error, /contacts\.topics\.update failed \(500 internal_server_error\)/)

    // Nothing reaches the shared Resend account from an environment that does not mail.
    const callsBefore = resend.calls.length
    assert.deepEqual((await reconcileProductNewsContacts(db, { ...PROVIDER_ENV, EMAIL_DELIVERY_MODE: 'log_only' })).mode, 'log_only')
    assert.equal(resend.calls.length, callsBefore)
    assert.equal((await db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE sql LIKE '%resend_contact%'").first<{ n: number }>())!.n, 0)
  } finally {
    await runtime.dispose()
  }
})

test('Product News opt-in, opt-out and provider unsubscribes follow the exact subscription rules', async (t) => {
  const resend = fakeResend(t)
  const { runtime, db } = await runtimeWithSchema()
  try {
    await seedUsers(db)
    await reconcileProductNewsContacts(db, PROVIDER_ENV)
    const on = () => resend.contacts.get('on@provider-proof.com')!

    // Explicit opt-out: Topic off, Segment and global subscription untouched.
    await setNotificationPreference(db, PROVIDER_ENV, 'user-on', 'product_news', { email: false, whatsapp: false, push: false })
    assert.deepEqual([on().topics.get(TOPIC), on().segments.has(SEGMENT), on().unsubscribed], ['opt_out', true, false])

    // Resend-side global unsubscribe: background reconciliation never lifts it.
    on().unsubscribed = true
    await setNotificationPreference(db, PROVIDER_ENV, 'user-on', 'product_news', { email: false, whatsapp: false, push: false })
    await reconcileProductNewsContacts(db, PROVIDER_ENV)
    assert.equal(on().unsubscribed, true)

    // A category opt-in cannot re-enable this address for another business.
    const beforeBlockedOptIn = resend.writes().length
    await assert.rejects(
      setNotificationPreference(db, PROVIDER_ENV, 'user-on', 'product_news', { email: true, whatsapp: false, push: false }),
      (error: unknown) => (error as { data?: { code?: string } }).data?.code === 'GLOBAL_MARKETING_UNSUBSCRIBED',
    )
    assert.equal(on().unsubscribed, true)
    assert.equal((await getNotificationPreferences(db, 'user-on')).product_news.email, false)
    assert.equal(resend.writes().length, beforeBlockedOptIn)

    // The recipient can change their global preference at the provider itself.
    on().unsubscribed = false
    await setNotificationPreference(db, PROVIDER_ENV, 'user-on', 'product_news', { email: true, whatsapp: false, push: false })
    assert.deepEqual([on().unsubscribed, on().topics.get(TOPIC), on().segments.has(SEGMENT)], [false, 'opt_in', true])

    // contact.updated with nothing Product News related changes nothing.
    const writes = resend.writes().length
    assert.equal(await reconcileProductNewsFromProvider(db, PROVIDER_ENV, 'on@provider-proof.com'), 'unchanged')
    assert.equal((await getNotificationPreferences(db, 'user-on')).product_news.email, true)

    // Topic unsubscribed through Resend's page: local off, not echoed back.
    on().topics.set(TOPIC, 'opt_out')
    assert.equal(await reconcileProductNewsFromProvider(db, PROVIDER_ENV, 'on@provider-proof.com'), 'opted_out_topic')
    let preferences = await getNotificationPreferences(db, 'user-on')
    assert.equal(preferences.product_news.email, false)
    // Other categories and WhatsApp are left exactly as they were.
    assert.deepEqual(preferences.messages, { email: false, whatsapp: true, push: true })
    assert.equal(resend.writes().length, writes)

    // Global unsubscribe through Resend: local off, not echoed back.
    await setNotificationPreference(db, PROVIDER_ENV, 'user-on', 'product_news', { email: true, whatsapp: false, push: false })
    const writesAfterOptIn = resend.writes().length
    on().unsubscribed = true
    assert.equal(await reconcileProductNewsFromProvider(db, PROVIDER_ENV, 'ON@provider-proof.com'), 'opted_out_globally')
    preferences = await getNotificationPreferences(db, 'user-on')
    assert.equal(preferences.product_news.email, false)
    assert.equal(resend.writes().length, writesAfterOptIn)
    assert.equal(await reconcileProductNewsFromProvider(db, PROVIDER_ENV, 'on@provider-proof.com'), 'already_off')
    assert.equal(await reconcileProductNewsFromProvider(db, PROVIDER_ENV, 'nobody@provider-proof.com'), 'no_user')

    // A reconciliation that finds a Resend Topic opt-out keeps it.
    on().unsubscribed = false
    await setNotificationPreference(db, PROVIDER_ENV, 'user-on', 'product_news', { email: true, whatsapp: false, push: false })
    on().topics.set(TOPIC, 'opt_out')
    const drift = await reconcileProductNewsContacts(db, PROVIDER_ENV)
    assert.equal(drift.counts.local_opted_out, 1)
    assert.equal(on().topics.get(TOPIC), 'opt_out')
    assert.equal((await getNotificationPreferences(db, 'user-on')).product_news.email, false)

    // The signed footer unsubscribe is the person's own opt-out.
    await syncProductNewsContact(db, PROVIDER_ENV, 'user-on', 'user_opt_in')
    await db.prepare("UPDATE user_notification_preferences SET email_enabled = 1 WHERE user_id = 'user-on' AND category = 'product_news'").run()
    await setCategoryEmail(db, 'user-on', 'product_news', false, { origin: 'user', env: PROVIDER_ENV })
    assert.equal(on().topics.get(TOPIC), 'opt_out')
    assert.equal(on().unsubscribed, false)
  } finally {
    await runtime.dispose()
  }
})

test('a platform article is sent once as a Resend Broadcast, and the stored row refuses every later send', async (t) => {
  const resend = fakeResend(t)
  const { runtime, db } = await runtimeWithSchema()
  try {
    await seedUsers(db)
    const published = new Date(Date.now() - 60_000).toISOString()
    for (const statement of [
      "INSERT INTO organization (id, name, slug, subdomain, theme_id, status, onboarding_status, default_currency, timezone) VALUES ('org-platform', 'Blawby', 'platform', 'blawby', 'blawby-theme-v1', 'active', 'active', 'USD', 'UTC')",
      "INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES ('locale-platform-en', 'org-platform', 'en', 1, 'published')",
      "INSERT INTO organization_domains (id, organization_id, domain, type, role, status) VALUES ('domain-platform', 'org-platform', 'proof.example', 'custom', 'canonical', 'active')",
      `INSERT INTO content_documents (id, organization_id, kind, row_role, locale, title, slug, summary, status, visibility, published_at, first_published_at, metadata_json)
       VALUES ('article-proof', 'org-platform', 'article', 'root', 'en', 'Proof article', 'proof-article', 'Why proof matters', 'published', 'listed', '${published}', '${published}', '{"collection":"blog"}')`,
      // The body as authors write it: a title line repeated from the document,
      // a heading, and prose with a link relative to the site.
      `INSERT INTO content_blocks (id, document_id, type, position, level, data_json) VALUES
       ('block-proof-intro', 'article-proof', 'markdown', 0, NULL, '{"markdown":"# Proof article\\n\\nShow the receipts before the pitch.","editor_mode":"rich"}'),
       ('block-proof-heading', 'article-proof', 'heading', 1, 2, '{"text":"Where to start"}'),
       ('block-proof-body', 'article-proof', 'markdown', 2, NULL, '{"markdown":"Compare the [plans](/pricing) first.","editor_mode":"rich"}')`,
    ]) await db.prepare(statement).run()

    const send = () => sendArticleBroadcast(db, PROVIDER_ENV, { organizationId: 'org-platform', postId: 'article-proof' })
    const rowCount = async () => (await db.prepare("SELECT count(*) AS n FROM broadcasts WHERE content_document_id = 'article-proof'").first<{ n: number }>())!.n

    // Resend refuses the draft: no article record exists, so it can be submitted again.
    resend.failNext('POST /broadcasts')
    await assert.rejects(send, /broadcasts\.create failed/)
    assert.equal(await rowCount(), 0)

    const sent = await send()
    const row = await db.prepare("SELECT provider_broadcast_id FROM broadcasts WHERE content_document_id = 'article-proof'").first<{ provider_broadcast_id: string }>()
    assert.equal(row?.provider_broadcast_id, sent.provider_broadcast_id)
    assert.equal(resend.broadcasts.get(sent.provider_broadcast_id)!.status, 'sent')
    const creates = resend.calls.filter(call => call.method === 'POST' && call.path === '/broadcasts')
    assert.equal(creates.length, 2)
    const draft = creates[1]!.body as Record<string, string | boolean>
    assert.deepEqual([draft.segment_id, draft.topic_id, draft.subject, draft.from, draft.send], [SEGMENT, TOPIC, 'Proof article', 'Blawby <hello@blawby.com>', undefined])
    assert.equal(sent.public_url, 'https://proof.example/blog/proof-article')
    if (typeof draft.html !== 'string' || typeof draft.text !== 'string') throw new Error('Broadcast was created without html and text')
    assert.ok(draft.html.includes('{{{RESEND_UNSUBSCRIBE_URL}}}'))
    // The article's own text is the email, read in the order it was written,
    // with the repeated title dropped and the site link made absolute.
    const body = ['Show the receipts before the pitch.', 'Where to start', 'href="https://proof.example/pricing"'].map(fragment => draft.html.indexOf(fragment))
    assert.ok(body.every((index, i) => index > 0 && (i === 0 || index > body[i - 1]!)), `article body missing or out of order: ${body.join(', ')}`)
    assert.equal(draft.html.split('Proof article').length - 1, 1)
    assert.ok(draft.text.includes('Show the receipts before the pitch.'))
    assert.ok(!draft.html.includes('/api/public/notifications/unsubscribe'))
    // Two more requests — overlapping, or a client retrying a timed-out call —
    // read the same provider Broadcast and never create or send another.
    const again = await Promise.allSettled([send(), send()])
    for (const outcome of again) {
      assert.equal(outcome.status, 'rejected')
      assert.equal((outcome as PromiseRejectedResult).reason?.data?.code, 'ARTICLE_ALREADY_BROADCAST')
    }
    assert.equal(resend.calls.filter(call => call.method === 'POST' && call.path === '/broadcasts').length, 2)
    assert.equal(await rowCount(), 1)
    assert.equal(resend.calls.filter(call => call.path === '/emails').length, 0)
  } finally {
    await runtime.dispose()
  }
})

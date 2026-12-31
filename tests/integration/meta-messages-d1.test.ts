import assert from 'node:assert/strict'
import threadOperationRoute from '../../server/api/dashboard/organizations/[organization_id]/guest-threads/[conversation_id]/operations/[action].post.ts'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { Miniflare } from 'miniflare'
import { H3 } from 'nitro/h3'
import { hashPassword } from 'better-auth/crypto'
import { createAuth, type CloudflareEnv } from '../../server/utils/auth.ts'
import metaWebhook from '../../server/api/integrations/meta/webhook.post.ts'
import readConversationRoute from '../../server/api/messages/[conversation_id].get.ts'
import sendMessageRoute from '../../server/api/messages/[conversation_id].post.ts'
import createTemplateRoute from '../../server/api/dashboard/message-templates/index.post.ts'
import listTemplatesRoute from '../../server/api/dashboard/message-templates/index.get.ts'
import updateTemplateRoute from '../../server/api/dashboard/message-templates/[template_id].put.ts'
import showTemplateRoute from '../../server/api/dashboard/message-templates/[template_id].get.ts'
import deleteTemplateRoute from '../../server/api/dashboard/message-templates/[template_id].delete.ts'
import { catalogScreenDocumentSchema } from '../../shared/catalog-screen.ts'
import appVersion from '../../server/middleware/00.app-version.ts'
import disconnectFacebookRoute from '../../server/api/organizations/[organization_id]/integrations/facebook/disconnect.post.ts'
import { integrationScreenPane } from '../../server/utils/integration-screen.ts'
import integrationRowsRoute from '../../server/api/dashboard/integrations/rows.get.ts'
import { readMemberPane } from '../../server/utils/dashboard-context.ts'
import { defineHandler } from 'nitro'
import selectFacebookRoute from '../../server/api/organizations/[organization_id]/integrations/facebook/select.post.ts'
import deauthorizeRoute from '../../server/api/integrations/meta/deauthorize.post.ts'
import { applySchema } from './support/schema.ts'

/**
 * Instagram comments and direct messages, from Meta's signed webhook to the
 * conversation the inbox reads and the host's replies, against real local D1.
 * Only Graph is replaced, at `fetch`.
 */
const BASE = 'https://proof.example'
const IG = '17841400000000001', PERSON = '7000000000000001', STRANGER = '7000000000000002', NEWCOMER = '7000000000000003', CONTACTED = '7000000000000004', COMMENTER = '7000000000000005'
const SECRET = 'instagram-secret', PASSWORD = 'meta-proof-password-1'

test('a signed Instagram webhook lands in Messages, a redelivery completes it once, and the host answers publicly and privately', { timeout: 120_000 }, async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'meta-messages-proof', compatibilityDate: '2024-11-01',
    manifest: { mainModule: 'index.mjs', modules: { 'index.mjs': { type: 'esm', contents: 'export class Hub { fetch() { return new Response(null, { status: 204 }) } } export default { fetch() { return new Response("ok") } }' } } },
    exports: { Hub: { type: 'durable-object', storage: 'sqlite' } },
    env: { DB: { type: 'd1' }, MEDIA_BUCKET: { type: 'r2' }, PRIVATE_MEDIA_BUCKET: { type: 'r2' }, ORGANIZATION_CACHE: { type: 'kv' }, GUEST_INBOX_HUBS: { type: 'durable-object', worker: 'meta-messages-proof', exportName: 'Hub' } },
  } }] })
  const realFetch = globalThis.fetch
  try {
    const db = await runtime.getD1Database('DB')
    await applySchema(db)
    const env = {
      ...await runtime.getBindings<CloudflareEnv>(),
      BETTER_AUTH_SECRET: 'meta-proof-secret-long-enough-for-auth', BETTER_AUTH_URL: BASE, NUXT_PUBLIC_PLATFORM_DOMAIN: BASE,
      STRIPE_SECRET_KEY: 'sk_test_meta_no_provider_requests', EMAIL_DELIVERY_MODE: 'log_only', WHATSAPP_DELIVERY_MODE: 'log_only',
      EMAIL_REPLY_DOMAIN: 'reply.proof.example', EMAIL_REPLY_SECRET: 'meta-reply-proof', INSTAGRAM_APP_ID: 'ig-app', INSTAGRAM_APP_SECRET: SECRET, FACEBOOK_APP_ID: 'fb-app', FACEBOOK_APP_SECRET: 'fb-secret',
    } as unknown as CloudflareEnv
    const run = (sql: string, ...params: unknown[]) => db.prepare(sql).bind(...params).run()
    const later = Math.floor(Date.now() / 1000) + 60 * 24 * 60 * 60
    await run("INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('owner', 'Owner', 'owner@proof.example', 1, 0, 0)")
    // Routine message email is opt-in; this owner chose it, so each Instagram message alerts them by email.
    await run("INSERT INTO user_notification_preferences (user_id, category, email_enabled, whatsapp_enabled, push_enabled) VALUES ('owner', 'messages', 1, 0, 1)")
    for (const organization of ['org-a', 'org-b']) {
      await run("INSERT INTO organization (id, name, slug, subdomain, status, onboarding_status, default_currency, timezone) VALUES (?, ?, ?, ?, 'active', 'active', 'USD', 'UTC')", organization, organization, organization, organization)
      await run("INSERT INTO organization_locales (id, organization_id, locale, is_source, status) VALUES (?, ?, 'en', 1, 'published')", `${organization}-en`, organization)
      await run("INSERT INTO member (id, organizationId, userId, role) VALUES (?, ?, 'owner', 'owner')", `member-${organization}`, organization)
    }
    await run("INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('owner-credential', 'owner', 'credential', 'owner', ?, 0, 0)", await hashPassword(PASSWORD))
    await run("INSERT INTO account (id, accountId, providerId, userId, accessToken, accessTokenExpiresAt) VALUES ('ig-account', 'ig-subject', 'instagram', 'owner', 'ig-token', ?)", later)
    const connect = (organization: string) => run(`INSERT INTO organization_integrations (id, organization_id, provider, account_id, target_id, target_name, revision, created_at, updated_at)
      VALUES (?, ?, 'instagram', 'ig-account', ?, 'blawby', ?, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`, `ig-${organization}`, organization, IG, `ig-rev-${organization}`)
    await connect('org-a')

    // Graph, as the Instagram API answers these calls.
    const sent: Array<{ path: string; body: unknown }> = []
    let replies = 0
    let photoLink = 503
    let refusePrivate = true
    let heldPrivate: Promise<void> | null = null
    const unsubscribed: string[] = [], subscribed: string[] = []
    let unsubscribeRefused = true, subscribeRefused = false
    // Which Pages Meta sends to Blawby, and a write that lands while Meta answers a subscribe.
    const pagesSubscribed = new Set(['page-1'])
    let whileSubscribing: (() => Promise<unknown>) | null = null
    globalThis.fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      // Instagram's attachment CDN: the photo link answers as the test sets it, then expires.
      if (url.hostname === 'lookaside.fbsbx.com') return new Response(null, { status: photoLink })
      // Facebook: the linked account's Pages, and a Page's webhook subscription, added with its Page token and removed with the app's own.
      if (url.hostname === 'graph.facebook.com') {
        const path = url.pathname.replace(/^\/v[\d.]+\//, ''), authorization = new Headers(init.headers).get('authorization')
        if (path === 'me/assigned_pages') {
          assert.equal(authorization, 'Bearer fb-token')
          return Response.json({ data: [{ id: 'page-1', name: 'Blawby', access_token: 'page-1-token' }, { id: 'page-2', name: 'Blawby Two', access_token: 'page-2-token' }] })
        }
        if (path === 'page-comment-1' || path === 'page-post-1') {
          assert.equal(authorization, 'Bearer page-2-token')
          return Response.json(path === 'page-comment-1' ? { message: 'Hours please' } : { permalink_url: 'https://www.facebook.com/page-post-1' })
        }
        if (path === 'page-2/messages' || path === 'page-comment-1/comments') {
          assert.deepEqual([init.method, authorization], ['POST', 'Bearer page-2-token'])
          sent.push({ path, body: path.endsWith('/messages') ? JSON.parse(String(init.body)) : Object.fromEntries(new URLSearchParams(String(init.body))) })
          return Response.json(path.endsWith('/messages') ? { message_id: 'page-reply-private' } : { id: 'page-reply-public' })
        }
        const page = path.replace('/subscribed_apps', '')
        const refusal = () => Response.json({ error: { message: 'An unknown error has occurred.', type: 'OAuthException', code: 1 } }, { status: 500 })
        if ((init.method ?? 'GET') === 'GET') {
          assert.equal(authorization, `Bearer ${page}-token`)
          return Response.json({ data: pagesSubscribed.has(page) ? [{ id: 'fb-app', name: 'Blawby', subscribed_fields: ['feed', 'messages'] }] : [] })
        }
        if (init.method === 'POST') {
          assert.equal(authorization, `Bearer ${page}-token`)
          subscribed.push(page)
          if (subscribeRefused) return refusal()
          pagesSubscribed.add(page)
          await whileSubscribing?.()
          return Response.json({ success: true })
        }
        assert.deepEqual([init.method, path, authorization], ['DELETE', `${page}/subscribed_apps`, 'Bearer fb-app|fb-secret'])
        unsubscribed.push(page)
        if (unsubscribeRefused) return refusal()
        pagesSubscribed.delete(page)
        return Response.json({ success: true })
      }
      if (url.hostname !== 'graph.instagram.com') return realFetch(input, init)
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ig-token')
      const path = url.pathname.replace(/^\/v[\d.]+\//, '')
      if ((init.method ?? 'GET') === 'GET') {
        if (path === 'media-1') return Response.json({ id: 'media-1', permalink: 'https://www.instagram.com/p/media-1/' })
        if (path === PERSON) return Response.json({ id: PERSON, username: 'guest.one' })
        if (path === NEWCOMER) return Response.json({ id: NEWCOMER, username: 'guest.three', name: 'Sam Example' })
        if (path === CONTACTED) return Response.json({ id: CONTACTED, username: 'guest.four' })
        if (path === COMMENTER) return Response.json({ id: COMMENTER, username: 'guest.five' })
        return Response.json({ error: { message: 'Object does not exist', type: 'GraphMethodException', code: 100, error_subcode: 33 } }, { status: 400 })
      }
      const body = new Headers(init.headers).get('content-type')?.startsWith('application/json') ? JSON.parse(String(init.body)) : Object.fromEntries(new URLSearchParams(String(init.body)))
      sent.push({ path, body })
      replies++
      // Meta refuses a public reply to a hidden comment.
      if (path === 'comment-hidden/replies') return Response.json({ error: { message: 'Cannot reply to a hidden comment', type: 'OAuthException', code: 10 } }, { status: 400 })
      if (path.endsWith('/replies')) return Response.json({ id: `reply-${replies}` })
      if (path === `${IG}/messages`) {
        if (heldPrivate) await heldPrivate
        if (body.recipient?.comment_id === 'comment-private-refused' && refusePrivate) return Response.json({ error: { message: 'This person cannot receive this message', code: 551 } }, { status: 400 })
        if (body.message?.text === 'Provider response missing') throw new TypeError('Meta connection ended without a response')
        return Response.json({ recipient_id: PERSON, message_id: `mid-sent-${replies}` })
      }
      return Response.json({ error: { message: 'Unsupported post request', code: 100 } }, { status: 400 })
    }

    const app = new H3()
    app.use(appVersion)
    app.post('/api/integrations/meta/webhook', metaWebhook)
    app.get('/api/messages/:conversation_id', readConversationRoute)
    app.post('/api/messages/:conversation_id', sendMessageRoute)
    app.post('/api/dashboard/message-templates', createTemplateRoute)
    app.get('/api/dashboard/message-templates', listTemplatesRoute)
    app.put('/api/dashboard/message-templates/:template_id', updateTemplateRoute)
    app.get('/api/dashboard/message-templates/:template_id', showTemplateRoute)
    app.delete('/api/dashboard/message-templates/:template_id', deleteTemplateRoute)
    app.post('/api/organizations/:organization_id/integrations/facebook/disconnect', disconnectFacebookRoute)
    app.post('/api/organizations/:organization_id/integrations/facebook/select', selectFacebookRoute)
    app.post('/api/integrations/meta/deauthorize', deauthorizeRoute)
    // The Facebook integration screen's document, as the dashboard catalog serves it.
    app.get('/integration/facebook', defineHandler(event => readMemberPane(event, integrationScreenPane(event, 'org-a', 'facebook', null, null))))
    app.get('/api/dashboard/integrations/rows', integrationRowsRoute)
    app.post('/api/dashboard/organizations/:organization_id/guest-threads/:conversation_id/operations/:action', threadOperationRoute)
    const request = (path: string, init: RequestInit) => app.request(Object.assign(new Request(BASE + path, init), { runtime: { name: 'cloudflare', cloudflare: { env } } }))
    const deliver = async (payload: unknown, signature?: string) => {
      const body = JSON.stringify(payload)
      const response = await request('/api/integrations/meta/webhook', { method: 'POST', headers: { 'content-type': 'application/json',
        'x-hub-signature-256': signature ?? `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}` }, body })
      return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    const signIn = await createAuth(env).api.signInEmail({ body: { email: 'owner@proof.example', password: PASSWORD }, asResponse: true })
    assert.equal(signIn.status, 200)
    const bearer = { authorization: `Bearer ${signIn.headers.get('set-auth-token')}` }
    type Page = { entries: Array<{ type: string; id: string; body: string | null; author_kind: string; author: string; automatic: boolean; sent_at: string; receipt: string | null; unshown_files: number; photos: unknown[]; deliveries: Array<{ status: string; error: string | null }> }> }
    const read = async (conversationId: string) => {
      const response = await request(`/api/messages/${conversationId}`, { headers: bearer })
      assert.equal(response.status, 200)
      return ((await response.json()) as Page).entries.filter(entry => entry.type === 'message')
    }
    const reply = async (conversationId: string, body: Record<string, unknown>) => {
      const response = await request(`/api/messages/${conversationId}`, { method: 'POST', headers: { ...bearer, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: response.status, body: await response.json() as { message?: { id: string; body: string } } }
    }
    const conversationsOf = async (organization: string) => (await db.prepare("SELECT ct.conversation_id, ct.external_thread_id FROM channel_threads ct WHERE ct.provider = 'instagram' AND ct.organization_id = ?").bind(organization).all<{ conversation_id: string; external_thread_id: string }>()).results

    // Two days ago: the person's message is past 24 hours and inside 7 days, so a direct reply is a human agent's.
    const T = Math.floor(Date.now() / 1000) - 2 * 24 * 60 * 60
    const at = (seconds: number) => new Date((T + seconds) * 1000).toISOString()
    const comment = { field: 'comments', value: { from: { id: PERSON, username: 'guest.one' }, id: 'comment-1', text: 'Is Friday open?', media: { id: 'media-1' } } }
    const message = { sender: { id: PERSON }, recipient: { id: IG }, timestamp: (T + 100) * 1000, message: { mid: 'mid-1', text: 'Hi, a question about Friday' } }
    const delivery = { object: 'instagram', entry: [{ id: IG, time: T, changes: [comment], messaging: [message] }] }

    // Only what Meta signed is read.
    assert.deepEqual(await deliver(delivery, 'sha256=' + '0'.repeat(64)), { status: 403, body: { status: 403, message: 'Invalid signature', data: { code: 'INVALID_SIGNATURE', field: 'x-hub-signature-256' } } })
    assert.deepEqual(await conversationsOf('org-a'), [])

    assert.deepEqual(await deliver(delivery), { status: 200, body: { recorded: 2, refused: [] } })
    const [thread] = await conversationsOf('org-a')
    assert.equal(thread!.external_thread_id, `${IG}:${PERSON}:org-a`)
    const landed = await read(thread!.conversation_id)
    // Times are Meta's: the message's timestamp, and the comment's entry time.
    assert.deepEqual(landed.map(entry => [entry.author_kind, entry.author, entry.body, entry.sent_at]), [
      ['guest', '@guest.one', 'Hi, a question about Friday', at(100)],
      ['guest', '@guest.one', 'Is Friday open?', at(0)],
    ])

    // Meta delivers again: the same two messages, completed, not duplicated.
    assert.deepEqual(await deliver(delivery), { status: 200, body: { recorded: 2, refused: [] } })
    assert.equal((await read(thread!.conversation_id)).length, 2)
    const alerts = async () => (await db.prepare("SELECT d.channel, m.body FROM guest_thread_deliveries d JOIN messages m ON m.id = d.message_id WHERE d.purpose = 'owner_alert' ORDER BY m.sequence").all()).results
    assert.deepEqual(await alerts(), [{ channel: 'email', body: 'Hi, a question about Friday' }, { channel: 'email', body: 'Is Friday open?' }])

    // A public reply answers the comment under its post; a direct reply goes to the person.
    const publicReply = await reply(thread!.conversation_id, { body: 'Yes, Friday is open.', idempotency_key: 'public-1', reply_to: landed[1]!.id })
    assert.equal(publicReply.status, 200, JSON.stringify(publicReply.body))
    const directReply = await reply(thread!.conversation_id, { body: 'Sent you the details.', idempotency_key: 'direct-1' })
    assert.equal(directReply.status, 200, JSON.stringify(directReply.body))
    assert.deepEqual(sent, [
      { path: 'comment-1/replies', body: { message: 'Yes, Friday is open.' } },
      // The person's last message is older than 24 hours: a human agent's reply.
      { path: `${IG}/messages`, body: { recipient: { id: PERSON }, message: { text: 'Sent you the details.' }, messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' } },
    ])
    const deliveries = (await db.prepare("SELECT message_id, status, provider_message_id FROM guest_thread_deliveries WHERE provider = 'meta' ORDER BY provider_message_id").all()).results
    assert.deepEqual(deliveries, [
      { message_id: directReply.body.message!.id, status: 'accepted', provider_message_id: 'mid-sent-2' },
      { message_id: publicReply.body.message!.id, status: 'accepted', provider_message_id: 'reply-1' },
    ])

    // The direct reply comes back as Instagram's echo: it is the member's reply already in the conversation.
    const echo = { object: 'instagram', entry: [{ id: IG, time: T + 200, messaging: [{ sender: { id: IG }, recipient: { id: PERSON }, timestamp: (T + 200) * 1000, message: { mid: 'mid-sent-2', text: 'Sent you the details.', is_echo: true } }] }] }
    assert.deepEqual(await deliver(echo), { status: 200, body: { recorded: 0, refused: [] } })
    assert.deepEqual((await read(thread!.conversation_id)).map(entry => [entry.author_kind, entry.body]), [
      ['guest', 'Hi, a question about Friday'], ['guest', 'Is Friday open?'], ['member', 'Yes, Friday is open.'], ['member', 'Sent you the details.'],
    ])

    const repeated = await reply(thread!.conversation_id, { body: 'Sent you the details.', idempotency_key: 'direct-1' })
    assert.deepEqual(repeated, directReply)
    assert.equal(sent.length, 2)

    // A photo whose link fails is retried: the message is recorded, its alert waits, and Meta is told to deliver it again.
    const photo = { object: 'instagram', entry: [{ id: IG, time: T + 1200, messaging: [{ sender: { id: PERSON }, recipient: { id: IG }, timestamp: (T + 1200) * 1000,
      message: { mid: 'mid-photo', attachments: [{ type: 'image', payload: { url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=photo-1' } }] } }] }] }
    const failedPhoto = await deliver(photo)
    assert.equal(failedPhoto.status, 502)
    assert.deepEqual((failedPhoto.body.data as { code: string; failed: Array<{ id: string }> }).code, 'META_WEBHOOK_INCOMPLETE')
    assert.deepEqual((failedPhoto.body.data as { failed: Array<{ id: string }> }).failed.map(failure => failure.id), ['mid-photo'])
    const stored = (await read(thread!.conversation_id)).at(-1)!
    assert.deepEqual([stored.author_kind, stored.body, stored.unshown_files, stored.photos], ['guest', null, 1, []])
    assert.equal((await alerts()).length, 2)
    // By the redelivery the link has expired: the message keeps no photo, says it has a file that can't be shown, and its alert goes out.
    photoLink = 403
    assert.deepEqual(await deliver(photo), { status: 200, body: { recorded: 1, refused: [] } })
    const withPhoto = (await read(thread!.conversation_id)).at(-1)!
    assert.deepEqual([withPhoto.author_kind, withPhoto.body, withPhoto.unshown_files, withPhoto.photos], ['guest', null, 1, []])
    assert.deepEqual((await alerts()).map(alert => alert.body), ['Hi, a question about Friday', 'Is Friday open?', null])

    const interrupted = { body: 'Provider response missing', idempotency_key: 'direct-interrupted' }
    const failed = await reply(thread!.conversation_id, interrupted)
    assert.equal(failed.status, 502)
    const replayed = await reply(thread!.conversation_id, interrupted)
    assert.equal(replayed.status, 502)
    assert.equal(sent.length, 3, 'repeating the request does not resend the reply to Meta')
    const failedDelivery = await db.prepare("SELECT status, error FROM guest_thread_deliveries WHERE provider = 'meta' AND status = 'failed'").first()
    assert.deepEqual(failedDelivery, { status: 'failed', error: 'Meta could not be reached: Meta connection ended without a response' })

    // The account moves to another organization: the returning person starts a conversation there,
    // Items Meta would send the same way every time (a stranger Meta says does not exist, an event with no time)
    // are refused by name so Meta stops sending them, and the other item is recorded.
    await run("DELETE FROM organization_integrations WHERE organization_id = 'org-a'")
    await connect('org-b')
    const moved = { object: 'instagram', entry: [{ id: IG, time: T + 9200, messaging: [
      { sender: { id: STRANGER }, recipient: { id: IG }, timestamp: (T + 9200) * 1000, message: { mid: 'mid-stranger', text: 'Hello?' } },
      { sender: { id: PERSON }, recipient: { id: IG }, message: { mid: 'mid-untimed', text: 'No time' } },
      { sender: { id: PERSON }, recipient: { id: IG }, timestamp: (T + 9201) * 1000, message: { mid: 'mid-2', text: 'Back again' } },
    ] }] }
    const partial = await deliver(moved)
    assert.equal(partial.status, 200)
    assert.equal(partial.body.recorded, 1)
    assert.deepEqual((partial.body.refused as Array<Record<string, string>>).map(({ id, code, field }) => ({ id, code, field })), [
      { id: 'mid-untimed', code: 'INVALID_WEBHOOK', field: 'messaging.timestamp' },
      { id: 'mid-stranger', code: 'META_PERSON_UNAVAILABLE', field: 'messaging.sender.id' },
    ])
    const [movedThread, ...others] = await conversationsOf('org-b')
    assert.deepEqual(others, [])
    assert.equal(movedThread!.external_thread_id, `${IG}:${PERSON}:org-b`)
    assert.deepEqual((await read(movedThread!.conversation_id)).map(entry => [entry.author_kind, entry.body]), [['guest', 'Back again']])
    assert.equal((await read(thread!.conversation_id)).length, 6)
    // Meta delivers the first messages again: they stay in the organization that recorded them, and Meta is told so.
    const again = await deliver(delivery)
    assert.equal(again.status, 200)
    assert.equal(again.body.recorded, 0)
    assert.deepEqual((again.body.refused as Array<Record<string, string>>).map(({ id, code, field }) => ({ id, code, field })), [
      { id: 'mid-1', code: 'META_RECORDED_ELSEWHERE', field: 'message.mid' },
      { id: 'comment-1', code: 'META_RECORDED_ELSEWHERE', field: 'value.id' },
    ])
    // An account no organization has connected is refused by name.
    const unknown = await deliver({ object: 'instagram', entry: [{ id: 'ig-unknown', time: T + 9300, messaging: [{ sender: { id: PERSON }, recipient: { id: 'ig-unknown' }, timestamp: (T + 9300) * 1000, message: { mid: 'mid-unknown', text: 'Hi' } }] }] })
    assert.equal(unknown.status, 200)
    assert.deepEqual((unknown.body.refused as Array<Record<string, string>>).map(({ id, code, field }) => ({ id, code, field })), [{ id: 'mid-unknown', code: 'META_ACCOUNT_NOT_CONNECTED', field: 'entry.id' }])
    assert.equal((await conversationsOf('org-b')).length, 1)
    assert.equal((await read(movedThread!.conversation_id)).length, 1)
    // The old organization's conversation can no longer be answered on Instagram.
    const unreachable = await reply(thread!.conversation_id, { body: 'Still there?', idempotency_key: 'direct-2' })
    assert.equal(unreachable.status, 409)
    assert.equal(sent.length, 3)

    // The business writes its own automatic replies for Instagram: to comments holding its words, and to a person's first message.
    const createTemplate = async (body: Record<string, unknown>) => {
      const response = await request('/api/dashboard/message-templates?org=org-b', { method: 'POST', headers: { ...bearer, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: response.status, body: await response.json() as { template?: { id: string; kind: string; version: number; schedule: unknown }; data?: { code: string; field: string } } }
    }
    // A comment has no booking to fill a detail from, and a Page this workspace has not connected cannot be answered on.
    const withDetail = await createTemplate({ title: 'Menu', body: 'Starts at {{checkin_time}}', schedule: { trigger: 'comment', provider: 'instagram', target_id: IG, keywords: ['menu'] } })
    assert.deepEqual([withDetail.status, withDetail.body.data], [422, { code: 'MESSAGE_VARIABLE_UNAVAILABLE', field: 'body' }])
    const unconnected = await createTemplate({ title: 'Menu', body: 'Our menu', schedule: { trigger: 'comment', provider: 'facebook', target_id: 'page-2', keywords: ['menu'] } })
    assert.deepEqual([unconnected.status, unconnected.body.data], [404, { code: 'SOCIAL_ACCOUNT_NOT_CONNECTED', field: 'schedule.target_id' }])
    await run("INSERT INTO organization_domains (id, organization_id, domain, type, role, status) VALUES ('org-b-domain', 'org-b', 'org-b.proof.example', 'subdomain', 'canonical', 'active')")
    await run(`INSERT INTO content_documents (id, organization_id, kind, row_role, locale, title, path, metadata_json)
      VALUES ('org-b-menu', 'org-b', 'page', 'root', 'en', 'Menu', '/menu', '{"page_type":"custom"}')`)
    const brokenPage = await createTemplate({ title: 'Menu', body: 'Book at https://org-b.proof.example/book.', schedule: { trigger: 'comment', provider: 'instagram', target_id: IG, keywords: ['menu'] } })
    assert.deepEqual([brokenPage.status, brokenPage.body.data], [422, { code: 'MESSAGE_PAGE_NOT_PUBLISHED', field: 'body' }])
    await run(`INSERT INTO content_documents (id, organization_id, kind, row_role, locale, title, path, metadata_json)
      VALUES ('org-b-thai', 'org-b', 'page', 'root', 'en', 'Thai menu', '/เมนู', '{"page_type":"custom"}'),
        ('org-b-period', 'org-b', 'page', 'root', 'en', 'Hours', '/hours.', '{"page_type":"custom"}')`)
    await run(`INSERT INTO content_documents (id, organization_id, kind, row_role, locale, title, summary, slug, status, visibility, published_at, metadata_json)
      VALUES ('org-b-article', 'org-b', 'article', 'root', 'en', 'News', 'Our news', 'news', 'published', 'listed', '2026-12-01T00:00:00.000Z', '{"collection":"blog"}'),
        ('org-b-post', 'org-b', 'social_post', 'root', 'en', NULL, 'A quick update', 'update', 'published', 'unlisted', '2026-12-01T00:00:00.000Z', '{}'),
        ('org-b-draft', 'org-b', 'article', 'root', 'en', 'Draft', 'Unpublished', 'draft', 'draft', 'listed', NULL, '{"collection":"blog"}')`)
    await run("INSERT INTO business_locations (id, organization_id, slug, title, timezone) VALUES ('org-b-location', 'org-b', 'venue', 'Venue', 'UTC')")
    await run("INSERT INTO products (id, organization_id, kind, name, slug, active, created_by, updated_by) VALUES ('org-b-table', 'org-b', 'table', 'Table', 'table', 1, 'owner', 'owner')")
    await run("INSERT INTO product_publications (organization_id, product_id, published, created_by, updated_by) VALUES ('org-b', 'org-b-table', 1, 'owner', 'owner')")
    await run("INSERT INTO product_locations (organization_id, product_id, location_id, active, published, created_by, updated_by) VALUES ('org-b', 'org-b-table', 'org-b-location', 1, 1, 'owner', 'owner')")
    await run(`INSERT INTO product_booking_configs (product_id, organization_id, unit, duration_minutes, default_capacity, scheduling_mode, assigned_member_id, created_by, updated_by)
      VALUES ('org-b-table', 'org-b', 'slot', 60, 4, 'business', 'member-org-b', 'owner', 'owner')`)
    const commentReply = await createTemplate({ title: 'Menu', body: 'Here is our menu: https://org-b.proof.example/menu',
      schedule: { trigger: 'comment', provider: 'instagram', target_id: IG, keywords: ['Menu', 'เมนู', 'メニュー'], public_reply: 'Sent you the menu in a message.' } })
    assert.equal(commentReply.status, 201, JSON.stringify(commentReply.body))
    assert.deepEqual([commentReply.body.template!.kind, commentReply.body.template!.schedule], ['automatic', { trigger: 'comment', provider: 'instagram', target_id: IG, keywords: ['Menu', 'เมนู', 'メニュー'], public_reply: 'Sent you the menu in a message.' }])
    const overlapping = await createTemplate({ title: 'Another menu reply', body: [
      'https://org-b.proof.example/menu。', 'https://org-b.proof.example/เมนู', 'https://org-b.proof.example/hours.',
      'https://org-b.proof.example/blog/news', 'https://org-b.proof.example/posts/update',
      'https://org-b.proof.example/locations/venue', 'https://org-b.proof.example/reservations',
    ].join('\n'), schedule: { trigger: 'comment', provider: 'instagram', target_id: IG, keywords: ['menu', 'เมนู', 'メニュー'] } })
    assert.equal(overlapping.status, 201, JSON.stringify(overlapping.body))
    for (const path of ['/', '/services', '/blog/draft', '/blog/missing', '/posts/missing', '/locations/missing']) {
      const invalidRoute = await createTemplate({ title: 'Unavailable link', body: 'https://org-b.proof.example' + path,
        schedule: { trigger: 'comment', provider: 'instagram', target_id: IG, keywords: ['menu'] } })
      assert.deepEqual([invalidRoute.status, invalidRoute.body.data], [422, { code: 'MESSAGE_PAGE_NOT_PUBLISHED', field: 'body' }], path)
    }
    const welcome = await createTemplate({ title: 'Welcome', body: 'Thanks for writing, {{guest_first_name}}. We answer within a day.', schedule: { trigger: 'first_message', provider: 'instagram', target_id: IG } })
    assert.equal(welcome.status, 201, JSON.stringify(welcome.body))
    const list = '/api/dashboard/message-templates?org=org-b&limit=100&offset=0&kind=automatic'
    const currentList = await request(list, { headers: bearer })
    assert.equal(currentList.status, 200)
    assert.deepEqual(new Set((await currentList.json()).templates.map(({ id }: { id: string }) => id)), new Set([commentReply.body.template!.id, overlapping.body.template!.id, welcome.body.template!.id]))
    const native = { ...bearer, 'x-blawby-app-version': '1.9.8 (76.0.0)' }
    const nativeList = await request('/api/dashboard/message-templates?org=org-b&limit=100&offset=0', { headers: native })
    assert.equal(nativeList.status, 200)
    assert.deepEqual((await nativeList.json()).templates, [])
    const nativeDisable = await request(`/api/dashboard/message-templates/${commentReply.body.template!.id}?org=org-b`, { method: 'PUT',
      headers: { ...native, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Menu', body: 'Hello', schedule: null, version: commentReply.body.template!.version }) })
    assert.equal(nativeDisable.status, 404)

    // Meta stamps these after the replies were switched on.
    const now = Math.floor(Date.now() / 1000) + 5
    const comments = (...items: Array<[string, string]>) => ({ object: 'instagram', entry: [{ id: IG, time: now, changes: items.map(([id, text]) => ({ field: 'comments', value: { from: { id: PERSON, username: 'guest.one' }, id, text, media: { id: 'media-1' } } })) }] })
    // "menus" is not the word "menu": nothing is sent. A Thai comment holding เมนู is answered privately (the person's last message is past 24 hours), then publicly.
    assert.deepEqual(await deliver(comments(['comment-menus', 'Do you have menus for kids?'])), { status: 200, body: { recorded: 1, refused: [] } })
    assert.equal(sent.length, 3)
    const thai = comments(['comment-thai', 'ขอดูเมนูหน่อยครับ'])
    assert.deepEqual(await deliver(thai), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(sent.slice(3), [
      { path: `${IG}/messages`, body: { recipient: { comment_id: 'comment-thai' }, message: { text: 'Here is our menu: https://org-b.proof.example/menu' } } },
      { path: 'comment-thai/replies', body: { message: 'Sent you the menu in a message.' } },
    ])
    // Meta delivers it again: the replies are found sent, and nothing goes to Meta twice.
    assert.deepEqual(await deliver(thai), { status: 200, body: { recorded: 1, refused: [] } })
    assert.equal(sent.length, 5)
    // Meta refuses the public reply to a hidden comment: the refusal is stored on that reply, and the comment and its private reply stand.
    assert.deepEqual(await deliver(comments(['comment-hidden', 'MENU please'])), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(sent.slice(5).map(call => call.path), [`${IG}/messages`, 'comment-hidden/replies'])
    const answered = (await read(movedThread!.conversation_id)).slice(1).map(entry => [entry.author_kind, entry.author, entry.automatic, entry.body, entry.deliveries.map(({ status, error }) => [status, error])])
    assert.deepEqual(answered, [
      ['guest', '@guest.one', false, 'Do you have menus for kids?', []],
      ['guest', '@guest.one', false, 'ขอดูเมนูหน่อยครับ', []],
      ['blawby', 'Automatic', true, 'Here is our menu: https://org-b.proof.example/menu', [['accepted', null]]],
      ['blawby', 'Automatic', true, 'Sent you the menu in a message.', [['accepted', null]]],
      ['guest', '@guest.one', false, 'MENU please', []],
      ['blawby', 'Automatic', true, 'Here is our menu: https://org-b.proof.example/menu', [['accepted', null]]],
      ['blawby', 'Automatic', true, 'Sent you the menu in a message.', [['failed', 'Cannot reply to a hidden comment (Meta code 10)']]],
    ])
    const autoRefusal = await db.prepare("SELECT status, error FROM guest_thread_deliveries WHERE provider = 'meta' AND purpose = 'scheduled_message' AND status = 'failed'").first()
    assert.deepEqual(autoRefusal, { status: 'failed', error: 'Cannot reply to a hidden comment (Meta code 10)' })
    // Instagram echoes the automatic direct reply: it is the reply already in the conversation, and starts nothing.
    const echoAutomatic = { object: 'instagram', entry: [{ id: IG, time: now, messaging: [{ sender: { id: IG }, recipient: { id: PERSON }, timestamp: now * 1000, message: { mid: 'mid-sent-6', text: 'Here is our menu: https://org-b.proof.example/menu', is_echo: true } }] }] }
    assert.deepEqual(await deliver(echoAutomatic), { status: 200, body: { recorded: 0, refused: [] } })
    assert.equal(sent.length, 7)

    assert.deepEqual(await deliver(comments(['comment-ja', 'メニューを見せてください'])), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(sent.slice(7), [
      { path: `${IG}/messages`, body: { recipient: { comment_id: 'comment-ja' }, message: { text: 'Here is our menu: https://org-b.proof.example/menu' } } },
      { path: 'comment-ja/replies', body: { message: 'Sent you the menu in a message.' } },
    ])

    // A newcomer's first message gets the welcome, inside the 24 hours a response is sent in; their next message gets nothing.
    const newcomer = (mid: string, text: string, seconds: number) => ({ object: 'instagram', entry: [{ id: IG, time: now + seconds, messaging: [{ sender: { id: NEWCOMER }, recipient: { id: IG }, timestamp: (now + seconds) * 1000, message: { mid, text } }] }] })
    assert.deepEqual(await deliver(newcomer('mid-newcomer-1', 'Hello there', 1)), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(await deliver(newcomer('mid-newcomer-2', 'Are you open today?', 2)), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(sent.slice(9), [{ path: `${IG}/messages`, body: { recipient: { id: NEWCOMER }, message: { text: 'Thanks for writing, Sam. We answer within a day.' } } }])
    const welcomed = (await conversationsOf('org-b')).find(row => row.external_thread_id === `${IG}:${NEWCOMER}:org-b`)!
    assert.deepEqual((await read(welcomed.conversation_id)).map(entry => [entry.author, entry.automatic, entry.body]), [
      ['@guest.three', false, 'Hello there'], ['Automatic', true, 'Thanks for writing, Sam. We answer within a day.'], ['@guest.three', false, 'Are you open today?'],
    ])

    // A business message from Instagram opens the conversation before the guest's first DM.
    const details = (person: string, mid: string, fromBusiness: boolean) => ({ object: 'instagram', entry: [{ id: IG, time: now,
      messaging: [{ sender: { id: fromBusiness ? IG : person }, recipient: { id: fromBusiness ? person : IG },
        timestamp: now * 1000, message: { mid, text: fromBusiness ? 'Here are the details' : 'Thanks', is_echo: fromBusiness } }] }] })
    for (const [mid, fromBusiness] of [['mid-details', true], ['mid-thanks', false]] as const) {
      assert.deepEqual(await deliver(details(CONTACTED, mid, fromBusiness)), { status: 200, body: { recorded: 1, refused: [] } })
    }
    const contacted = (await conversationsOf('org-b')).find(row => row.external_thread_id === `${IG}:${CONTACTED}:org-b`)!
    assert.deepEqual((await read(contacted.conversation_id)).map(({ author_kind, body }) => [author_kind, body]), [['member', 'Here are the details'], ['guest', 'Thanks']])
    assert.equal(sent.length, 10)

    const beforeUnfinished = sent.length
    const unfinished = comments(['comment-unfinished', 'Could I see the menu?'])
    await run(`CREATE TRIGGER proof_block_public_reply BEFORE INSERT ON messages WHEN NEW.dedupe_key LIKE 'guest-thread-operation:%:automatic-reply:%:public'
      BEGIN SELECT RAISE(ABORT, 'fixture stops the public message write'); END`)
    try {
      const interruptedReply = await deliver(unfinished)
      assert.equal(interruptedReply.status, 502)
      assert.deepEqual(sent.slice(beforeUnfinished).map(call => call.path), [`${IG}/messages`])
    } finally {
      await run('DROP TRIGGER proof_block_public_reply')
    }
    assert.deepEqual(await deliver(unfinished), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(sent.slice(beforeUnfinished).map(call => call.path), [`${IG}/messages`, 'comment-unfinished/replies'])

    const beforeRefusal = sent.length
    const refusedComment = comments(['comment-private-refused', 'Can you send the menu?'])
    for (let attempt = 0; attempt < 2; attempt++) assert.deepEqual(await deliver(refusedComment), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(sent.slice(beforeRefusal).map(call => call.path), [`${IG}/messages`])
    const reason = 'This person cannot receive this message (Meta code 551)'
    const refusedPrivate = (await read(movedThread!.conversation_id)).slice(-2)
    assert.deepEqual(refusedPrivate.map(({ author, automatic, receipt, deliveries }) => [author, automatic, receipt, deliveries.map(({ status, error }) => [status, error])]), [
      ['@guest.one', false, null, []], ['Automatic', true, 'Not delivered', [['failed', reason]]],
    ])
    const refusalAlert = await db.prepare(`SELECT count(*) AS count FROM guest_thread_deliveries d JOIN messages m ON m.id = d.message_id
      WHERE d.purpose = 'owner_alert' AND m.dedupe_key = 'meta-comment:comment-private-refused'`).first()
    assert.deepEqual(refusalAlert, { count: 1 })
    // Try again sends the private reply and then the public comment reply the original send would have sent.
    refusePrivate = false
    const failedReply = (await read(movedThread!.conversation_id)).at(-1)!
    const tryAgain = () => request(`/api/dashboard/organizations/org-b/guest-threads/${movedThread!.conversation_id}/operations/retry`, {
      method: 'POST', headers: { ...bearer, 'content-type': 'application/json' }, body: JSON.stringify({ message_id: failedReply.id, idempotency_key: 'retry-refused-private' }),
    })
    // A second Try again while Meta is still answering the first sends nothing, and the reply stays marked until then.
    let answer!: () => void
    heldPrivate = new Promise<void>(resolve => { answer = resolve })
    const callsBefore = sent.length
    const first = tryAgain()
    while (sent.length === callsBefore) await new Promise(resolve => setImmediate(resolve))
    const second = await tryAgain()
    assert.equal(second.status, 409, await second.clone().text())
    assert.equal((await read(movedThread!.conversation_id)).at(-1)!.receipt, 'Not delivered')
    answer()
    const retried = await first
    heldPrivate = null
    assert.equal(retried.status, 200, await retried.clone().text())
    assert.deepEqual(sent.slice(beforeRefusal).map(call => call.path), [`${IG}/messages`, `${IG}/messages`, 'comment-private-refused/replies'])

    const beforeCommentThread = sent.length
    const commentThread = comments(['comment-first-contact', 'May I see the menu?'])
    commentThread.entry[0]!.changes[0]!.value.from = { id: COMMENTER, username: 'guest.five' }
    assert.deepEqual(await deliver(commentThread), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(await deliver(details(COMMENTER, 'mid-menu-thanks', false)), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(sent.slice(beforeCommentThread).map(call => call.path), [`${IG}/messages`, 'comment-first-contact/replies'])

    await run("DELETE FROM organization_integrations WHERE organization_id = 'org-b' AND provider = 'instagram'")
    const rulePath = `/api/dashboard/message-templates/${commentReply.body.template!.id}?org=org-b`
    const disconnectedForm = await request(`${rulePath}&view=form`, { headers: bearer })
    assert.equal(disconnectedForm.status, 200, await disconnectedForm.clone().text())
    const disconnectedDoc = catalogScreenDocumentSchema.parse(await disconnectedForm.json())
    const disconnectedAccount = disconnectedDoc.fields.find(field => field.key === 'social_account')!
    assert.deepEqual([disconnectedAccount.choices, disconnectedAccount.empty_label], [[], 'Not connected'])
    const disconnectedEvent = await deliver(comments(['comment-after-disconnect', 'Show me the menu']))
    assert.equal(disconnectedEvent.status, 200)
    assert.equal((disconnectedEvent.body.refused as Array<{ code: string }>)[0]?.code, 'META_ACCOUNT_NOT_CONNECTED')
    assert.equal(sent.length, beforeCommentThread + 2)
    const removedRule = await request(rulePath, { method: 'DELETE', headers: { ...bearer, 'content-type': 'application/json' },
      body: JSON.stringify({ version: commentReply.body.template!.version }) })
    assert.equal(removedRule.status, 200, await removedRule.text())
    assert.equal((await request(`${rulePath}&view=form`, { headers: bearer })).status, 404)

    // A Facebook Page, connected through a linked Facebook account on a plan that includes it.
    await run("INSERT INTO subscription (id, plan, referenceId, status, periodEnd) VALUES ('sub-a', 'growth', 'org-a', 'active', ?)", later)
    await run("INSERT INTO account (id, accountId, providerId, userId, accessToken, accessTokenExpiresAt) VALUES ('fb-account', 'fb-subject', 'facebook', 'owner', 'fb-token', ?)", later)
    await run(`INSERT INTO organization_integrations (id, organization_id, provider, account_id, target_id, target_name, revision, created_at, updated_at)
      VALUES ('fb-org-a', 'org-a', 'facebook', 'fb-account', 'page-1', 'Blawby', 'fb-rev', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`)
    const pageRule = (target_id: string, body: string, public_reply?: string) => request('/api/dashboard/message-templates?org=org-a', {
      method: 'POST', headers: { ...bearer, 'content-type': 'application/json' }, body: JSON.stringify({
        title: 'Hours', body, schedule: { trigger: 'comment', provider: 'facebook', target_id, keywords: ['hours'], public_reply },
      }),
    })
    const oldPageTemplate = await pageRule('page-1', 'This rule is for the first Page.')
    assert.equal(oldPageTemplate.status, 201, await oldPageTemplate.text())
    const currentPageRules = await request('/api/dashboard/message-templates?org=org-a&limit=100&offset=0', { headers: bearer })
    assert.equal(currentPageRules.status, 200)
    assert.deepEqual((await currentPageRules.json()).templates.map(({ body, schedule }: { body: string; schedule: unknown }) => [body, schedule]), [
      ['This rule is for the first Page.', { trigger: 'comment', provider: 'facebook', target_id: 'page-1', keywords: ['hours'] }],
    ])
    const page = async () => db.prepare("SELECT target_id, revision FROM organization_integrations WHERE organization_id = 'org-a' AND provider = 'facebook'").first<{ target_id: string; revision: string }>()
    const post = (path: string, body: Record<string, string>) => request(`/api/organizations/org-a/integrations/facebook/${path}`, { method: 'POST', headers: { ...bearer, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const failure = async (response: Response) => [response.status, ((await response.json()) as { data?: { code?: string } }).data?.code]

    // The Facebook screen the owner reads: which Page is connected, and, read after it paints, whether Meta sends its comments and messages.
    const screen = async () => {
      const response = await request('/integration/facebook', { headers: bearer })
      assert.equal(response.status, 200)
      const document = (await response.json()) as { rows: Array<{ id: string; label: string }>; rows_from?: { path: string } }
      assert.equal(document.rows_from?.path, '/api/dashboard/integrations/rows?org=org-a&provider=facebook')
      const provided = await request(document.rows_from.path, { headers: bearer })
      assert.equal(provided.status, 200)
      const rows = [...document.rows, ...((await provided.json()) as { rows: Array<{ id: string; label: string }> }).rows]
      return { connected: rows.find(row => row.id === 'connected')?.label, inbox: rows.find(row => row.id === 'inbox')?.label ?? null }
    }
    const calls = () => ({ subscribed: [...subscribed], unsubscribed: [...unsubscribed] })
    const NOT_RECEIVING = 'Comments and messages don’t reach Messages yet. Connect again.'
    assert.deepEqual(await screen(), { connected: 'Blawby', inbox: null })
    // A Page Meta does not send to Blawby (one connected before Messages carried comments) says so on its screen.
    pagesSubscribed.delete('page-1')
    assert.deepEqual(await screen(), { connected: 'Blawby', inbox: NOT_RECEIVING })
    pagesSubscribed.add('page-1')

    // Choosing another Page: Meta refusing to subscribe it changes nothing.
    subscribeRefused = true
    assert.deepEqual(await failure(await post('select', { account_id: 'fb-account', page_id: 'page-2', revision: 'fb-rev' })), [502, 'META_SUBSCRIBE_FAILED'])
    assert.deepEqual(await screen(), { connected: 'Blawby', inbox: null })
    assert.deepEqual(calls(), { subscribed: ['page-2'], unsubscribed: [] })
    subscribeRefused = false
    // The connection changes while Meta subscribes the new Page: the new Page is subscribed but not chosen, and the old one stays.
    whileSubscribing = () => run("UPDATE organization_integrations SET revision = 'fb-rev-elsewhere' WHERE organization_id = 'org-a' AND provider = 'facebook'")
    assert.deepEqual(await failure(await post('select', { account_id: 'fb-account', page_id: 'page-2', revision: 'fb-rev' })), [409, 'INTEGRATION_CHANGED'])
    whileSubscribing = null
    assert.deepEqual(await screen(), { connected: 'Blawby', inbox: null })
    assert.deepEqual(calls(), { subscribed: ['page-2', 'page-2'], unsubscribed: [] })
    // Meta refuses to stop the replaced Page: the new Page is chosen, the change answers the failure, and the old Page is still subscribed.
    const refusedReplacement = await post('select', { account_id: 'fb-account', page_id: 'page-2', revision: 'fb-rev-elsewhere' })
    assert.equal(refusedReplacement.status, 502)
    const refusedBody = await refusedReplacement.json() as { message: string; data: { code: string; page_id: string } }
    assert.deepEqual([refusedBody.data.code, refusedBody.data.page_id], ['META_UNSUBSCRIBE_FAILED', 'page-2'])
    assert.match(refusedBody.message, /^Blawby Two is now the connected Page, but Facebook did not stop sending Blawby's comments and messages: /)
    assert.deepEqual(await screen(), { connected: 'Blawby Two', inbox: null })
    assert.deepEqual(calls(), { subscribed: ['page-2', 'page-2', 'page-2'], unsubscribed: ['page-1'] })
    assert.deepEqual([...pagesSubscribed].sort(), ['page-1', 'page-2'])
    const switched = (await page())!
    unsubscribeRefused = false

    const pageTemplate = await pageRule('page-2', 'Hi {{guest_first_name}}, we open at nine.', 'Sent you our hours.')
    assert.equal(pageTemplate.status, 201, await pageTemplate.text())
    const feed = { object: 'page', entry: [{ id: 'page-2', changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'page-comment-1', post_id: 'page-post-1', from: { id: 'page-visitor', name: 'Rae Example' }, created_time: now } }] }] }
    const facebookSignature = `sha256=${createHmac('sha256', 'fb-secret').update(JSON.stringify(feed)).digest('hex')}`
    const beforeFacebook = sent.length
    assert.deepEqual(await deliver(feed, facebookSignature), { status: 200, body: { recorded: 1, refused: [] } })
    assert.deepEqual(sent.slice(beforeFacebook), [
      { path: 'page-2/messages', body: { recipient: { comment_id: 'page-comment-1' }, message: { text: 'Hi Rae, we open at nine.' } } },
      { path: 'page-comment-1/comments', body: { message: 'Sent you our hours.' } },
    ])
    const facebookThread = await db.prepare("SELECT conversation_id FROM channel_threads WHERE provider = 'facebook' AND organization_id = 'org-a'").first<{ conversation_id: string }>()
    assert.deepEqual((await read(facebookThread!.conversation_id)).map(entry => [entry.automatic, entry.body]), [
      [false, 'Hours please'], [true, 'Hi Rae, we open at nine.'], [true, 'Sent you our hours.'],
    ])

    // A disconnect naming an older revision changes nothing, at Meta or here.
    assert.equal((await post('disconnect', { revision: 'fb-rev' })).status, 409)
    assert.equal(unsubscribed.length, 1)
    // Disconnecting stops Meta sending the Page's events first: refused by Meta, nothing is disconnected; accepted, the connection goes.
    unsubscribeRefused = true
    assert.deepEqual(await failure(await post('disconnect', { revision: switched.revision })), [502, 'META_UNSUBSCRIBE_FAILED'])
    assert.equal((await page())!.target_id, 'page-2')
    unsubscribeRefused = false
    const disconnected = await post('disconnect', { revision: switched.revision })
    assert.equal(disconnected.status, 200)
    assert.deepEqual(await disconnected.json(), { success: true, product: 'facebook', released: true })
    assert.equal(await page(), null)
    assert.deepEqual(unsubscribed, ['page-1', 'page-2', 'page-2'])
    assert.deepEqual([...pagesSubscribed], ['page-1'])

    // The person removes Blawby on Facebook: the connection and their linked account go, and Meta's callback is answered.
    await run(`INSERT INTO organization_integrations (id, organization_id, provider, account_id, target_id, target_name, revision, created_at, updated_at)
      VALUES ('fb-org-a-2', 'org-a', 'facebook', 'fb-account', 'page-2', 'Blawby Two', 'fb-rev-2', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`)
    const payload = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: 'fb-subject', issued_at: T })).toString('base64url')
    const signedRequest = `${createHmac('sha256', 'fb-secret').update(payload).digest('base64url')}.${payload}`
    const deauthorized = await request('/api/integrations/meta/deauthorize', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ signed_request: signedRequest }).toString() })
    assert.equal(deauthorized.status, 200)
    assert.deepEqual(await deauthorized.json(), { success: true, released: 1 })
    assert.equal(await page(), null)
    assert.equal(await db.prepare("SELECT 1 FROM account WHERE id = 'fb-account'").first(), null)
    assert.equal(unsubscribed.length, 3)
  } finally {
    globalThis.fetch = realFetch
    await runtime.dispose()
  }
})

import { HTTPError } from 'nitro'
import { execute, executeBatch, queryFirst, type DbClient } from '~/server/db'
import { publishConversationEvent, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { MIRRORED_EVENT, MessageDedupeConflictError, appendMessage, assertMessageWriteAccess, findMessageByDedupeKey, parseMessagePayload, type ConversationGuard, type MessageRow } from '~/server/domain/conversations'
import { initialConversationParticipants } from '~/server/domain/conversation-participants'
import { getGuestRequest, requestSummary } from '~/server/domain/requests'
import { notifyGuestThreadReply } from '~/server/utils/notifications'
import { metaGraphRequest, formBody } from '~/server/utils/meta-graph'
import { instagramAccessToken, INSTAGRAM_GRAPH_VERSION } from '~/server/utils/instagram'
import { facebookPageToken, FACEBOOK_GRAPH_VERSION } from '~/server/utils/facebook-pages'
import type { CloudflareEnv } from '~/server/utils/auth'
import type { UploadResolvedMediaInput } from '~/server/utils/media-upload'
import { getDeliveryById, getDeliveryByProviderMessageId, isDeliverySent, recordDeliveryOutcome } from './deliveries'
import { mirrorMessagePhotos } from './channel-messages'
import type { GuestThreadDeliveryRow } from './types'

/**
 * Instagram and Facebook Page conversations: one person's comments and direct
 * messages to the organization's connected Instagram professional account or
 * Facebook Page, kept as one guest conversation in Messages and answered there.
 *
 * Meta's webhooks carry the message itself (Instagram Platform and Messenger
 * Platform webhooks), so they are recorded as sent. A conversation is a channel
 * inquiry, like an Airbnb one before a booking: kind `booking`, no booking, and
 * the person's handle as its participant. Its address is a `channel_threads`
 * row whose provider is the integration's (`instagram` or `facebook`).
 */
export type MetaProvider = 'instagram' | 'facebook'
type MetaEnv = CloudflareEnv & GuestInboxPublicationEnv & UploadResolvedMediaInput['env']

export interface MetaThreadAddress { provider: MetaProvider; external_thread_id: string; organization_id: string; conversation_id: string }
interface MetaConnection { organization_id: string; account_id: string; target_id: string; target_name: string }

const HUMAN_AGENT_WINDOW_MS = 24 * 60 * 60 * 1000

function graphBase(provider: MetaProvider) {
  return provider === 'instagram' ? `https://graph.instagram.com/${INSTAGRAM_GRAPH_VERSION}` : `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}`
}

export function metaThreadParts(address: Pick<MetaThreadAddress, 'external_thread_id'>) {
  const at = address.external_thread_id.indexOf(':')
  if (at < 1 || at === address.external_thread_id.length - 1) throw new Error(`Meta thread address ${address.external_thread_id} is not <account>:<person>`)
  return { accountId: address.external_thread_id.slice(0, at), personId: address.external_thread_id.slice(at + 1) }
}

async function connection(db: DbClient, provider: MetaProvider, accountId: string): Promise<MetaConnection | null> {
  return queryFirst<MetaConnection>(db, 'SELECT organization_id, account_id, target_id, target_name FROM organization_integrations WHERE provider = ? AND target_id = ?', [provider, accountId])
}

async function accessToken(env: CloudflareEnv, provider: MetaProvider, connected: MetaConnection) {
  return provider === 'instagram' ? instagramAccessToken(env, connected.account_id) : facebookPageToken(env, connected)
}

function graph<T>(provider: MetaProvider, path: string, token: string, init: RequestInit = {}) {
  return metaGraphRequest<T>(`${graphBase(provider)}/${path}`, { ...init, headers: { ...init.headers as Record<string, string>, authorization: `Bearer ${token}` } })
}

// ── Subscriptions ─────────────────────────────────────────────────────────

/** The fields each account is subscribed to, so Meta sends its comments and messages to the app's webhook. */
const SUBSCRIBED_FIELDS: Record<MetaProvider, string> = { instagram: 'comments,messages', facebook: 'feed,messages' }

/**
 * Subscribe the account (Instagram) or Page (Facebook) being connected to the
 * app's webhook, before the connection is saved. A disconnected account's
 * events find no connection and are not recorded.
 */
export async function subscribeMetaAccount(env: CloudflareEnv, provider: MetaProvider, connecting: Pick<MetaConnection, 'account_id' | 'target_id' | 'target_name'>) {
  const token = await accessToken(env, provider, { organization_id: '', ...connecting })
  const result = await graph<{ success?: boolean }>(provider, `${connecting.target_id}/subscribed_apps`, token, formBody({ subscribed_fields: SUBSCRIBED_FIELDS[provider] }))
  if (result.success !== true) throw new Error(`Meta did not subscribe ${connecting.target_name} to Blawby's webhook`)
}

// ── Inbound ───────────────────────────────────────────────────────────────

/** One comment or direct message, as Meta's webhook delivered it. */
export interface MetaInboundItem {
  provider: MetaProvider
  accountId: string
  personId: string
  /** The person's name or @handle where the event carried it. */
  personName: string | null
  kind: 'message' | 'comment'
  id: string
  text: string | null
  at: string
  /** Written by the business itself (an echo of a message sent from Instagram or Messenger). */
  fromBusiness: boolean
  attachments: string[]
  comment?: { post_id: string }
}

type Json = Record<string, unknown>
const record = (value: unknown): Json | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Json : null
const text = (value: unknown): string | null => typeof value === 'string' && value.trim() ? value : null
const required = (value: unknown, field: string): string => {
  const read = typeof value === 'number' ? String(value) : text(value)
  if (!read) throw new HTTPError({ statusCode: 400, message: `The webhook needs ${field}`, data: { code: 'INVALID_WEBHOOK', field } })
  return read
}
const instant = (value: unknown, unit: 'ms' | 's'): string => {
  if (typeof value === 'number') return new Date(unit === 'ms' ? value : value * 1000).toISOString()
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString()
  return new Date().toISOString()
}

/**
 * The comments and messages in a webhook delivery. Instagram's `instagram`
 * object carries `messaging` and the `comments` field; a Page's `page` object
 * carries `messaging` and the `feed` field. Reads, reactions, edits and
 * removals carry no message and are not recorded.
 */
export function readMetaWebhook(body: unknown): MetaInboundItem[] {
  const payload = record(body)
  if (!payload || (payload.object !== 'instagram' && payload.object !== 'page')) throw new HTTPError({ statusCode: 400, message: 'The webhook is not an Instagram or Page event', data: { code: 'INVALID_WEBHOOK', field: 'object' } })
  const provider: MetaProvider = payload.object === 'instagram' ? 'instagram' : 'facebook'
  const items: MetaInboundItem[] = []
  for (const entry of Array.isArray(payload.entry) ? payload.entry : []) {
    const read = record(entry)
    if (!read) continue
    const accountId = required(read.id, 'entry.id')
    for (const event of Array.isArray(read.messaging) ? read.messaging : []) {
      const messaging = record(event)
      const message = record(messaging?.message)
      if (!messaging || !message || message.is_deleted === true) continue
      const sender = required(record(messaging.sender)?.id, 'messaging.sender.id')
      const recipient = required(record(messaging.recipient)?.id, 'messaging.recipient.id')
      const fromBusiness = message.is_echo === true || sender === accountId
      const attachments = (Array.isArray(message.attachments) ? message.attachments : [])
        .map(attachment => text(record(record(attachment)?.payload)?.url)).filter((url): url is string => url !== null)
      items.push({ provider, accountId, personId: fromBusiness ? recipient : sender, personName: null, kind: 'message',
        id: required(message.mid, 'message.mid'), text: text(message.text), at: instant(messaging.timestamp, 'ms'), fromBusiness, attachments })
    }
    for (const change of Array.isArray(read.changes) ? read.changes : []) {
      const changed = record(change)
      const value = record(changed?.value)
      if (!changed || !value) continue
      if (provider === 'instagram' && changed.field === 'comments') {
        const from = record(value.from)
        const personId = required(from?.id, 'value.from.id')
        // The business's own comments are its replies; it answers in Blawby.
        if (personId === accountId) continue
        items.push({ provider, accountId, personId, personName: text(from?.username) ? `@${from!.username}` : null, kind: 'comment',
          id: required(value.id, 'value.id'), text: text(value.text), at: new Date().toISOString(), fromBusiness: false, attachments: [],
          comment: { post_id: required(record(value.media)?.id, 'value.media.id') } })
      }
      if (provider === 'facebook' && changed.field === 'feed' && value.item === 'comment' && value.verb === 'add') {
        const from = record(value.from)
        const personId = required(from?.id, 'value.from.id')
        if (personId === accountId) continue
        items.push({ provider, accountId, personId, personName: text(from?.name), kind: 'comment',
          id: required(value.comment_id, 'value.comment_id'), text: text(value.message), at: instant(value.created_time, 's'), fromBusiness: false, attachments: [],
          comment: { post_id: required(value.post_id, 'value.post_id') } })
      }
    }
  }
  return items
}

async function personTitle(provider: MetaProvider, token: string, item: MetaInboundItem): Promise<string> {
  if (item.personName) return item.personName
  const person = await graph<{ username?: string; name?: string }>(provider, `${item.personId}?fields=${provider === 'instagram' ? 'username,name' : 'name'}`, token)
  const title = provider === 'instagram' && person.username ? `@${person.username}` : person.name
  if (!title?.trim()) throw new Error(`${provider === 'instagram' ? 'Instagram' : 'Facebook'} did not return the name of ${item.personId}`)
  return title
}

async function postPermalink(provider: MetaProvider, token: string, postId: string): Promise<string | null> {
  const post = await graph<{ permalink?: string; permalink_url?: string }>(provider, `${postId}?fields=${provider === 'instagram' ? 'permalink' : 'permalink_url'}`, token)
  return post.permalink ?? post.permalink_url ?? null
}

/** The person's conversation with the account, adopted the first time they write. */
async function adoptMetaThread(db: DbClient, connected: MetaConnection, provider: MetaProvider, personId: string, title: () => Promise<string>): Promise<MetaThreadAddress> {
  const externalThreadId = `${connected.target_id}:${personId}`
  const read = () => queryFirst<MetaThreadAddress>(db, 'SELECT provider, external_thread_id, organization_id, conversation_id FROM channel_threads WHERE provider = ? AND external_thread_id = ?', [provider, externalThreadId])
  const mapped = await read()
  if (mapped) {
    if (mapped.organization_id !== connected.organization_id) throw new HTTPError({ statusCode: 409, message: 'The conversation belongs to another organization', data: { code: 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', field: 'entry.id' } })
    return mapped
  }
  const conversationId = crypto.randomUUID()
  const now = new Date().toISOString()
  await executeBatch(db, [{
    query: `INSERT INTO conversations (id, kind, organization_id, location_id, user_id, payload_json, last_message_at, created_at)
      SELECT ?, 'booking', ?, NULL, NULL, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM channel_threads WHERE provider = ? AND external_thread_id = ?)`,
    params: [conversationId, connected.organization_id, JSON.stringify({ participant: { kind: 'channel', title: await title() }, guest: { name: null, email: null, phone: null },
      ip_hash: null, cancellation: { token_hash: null, expires_at: null, used_at: null } }), now, now, provider, externalThreadId],
  }, initialConversationParticipants(conversationId, connected.organization_id), {
    query: `INSERT INTO channel_threads (provider, external_thread_id, organization_id, product_id, conversation_id, external_booking_id, provider_updated_at, created_at, updated_at)
      SELECT ?, ?, organization_id, NULL, id, NULL, ?, ?, ? FROM conversations WHERE id = ? ON CONFLICT (provider, external_thread_id) DO NOTHING`,
    params: [provider, externalThreadId, now, now, now, conversationId],
  }], { operation: 'Adopt social conversation' })
  const saved = await read()
  if (!saved) throw new Error(`The ${provider} conversation ${externalThreadId} was not saved`)
  return saved
}

/**
 * Record a webhook's comments and messages in Messages and tell the members.
 * A redelivered event finds the message it recorded; a message Blawby itself
 * sent comes back as an echo and is already the member's reply.
 */
export async function receiveMetaWebhook(env: MetaEnv, body: unknown): Promise<{ recorded: number }> {
  const db = env.DB
  let recorded = 0
  for (const item of readMetaWebhook(body)) {
    const connected = await connection(db, item.provider, item.accountId)
    // An account no organization has connected (or one since disconnected) has nowhere to record to.
    if (!connected) continue
    const dedupeKey = `meta-${item.kind}:${item.id}`
    if (await getDeliveryByProviderMessageId(db, 'meta', item.id) || await findMessageByDedupeKey(db, dedupeKey)) continue
    const token = await accessToken(env, item.provider, connected)
    const thread = await adoptMetaThread(db, connected, item.provider, item.personId, () => personTitle(item.provider, token, item))
    const permalink = item.comment ? await postPermalink(item.provider, token, item.comment.post_id) : null
    const name = item.fromBusiness ? connected.target_name : item.personName
    const entry = await appendMessage(db, {
      conversationId: thread.conversation_id, authorKind: item.fromBusiness ? 'member' : 'guest', authorUserId: null,
      channel: item.provider, body: item.text, eventName: MIRRORED_EVENT, dedupeKey, occurredAt: item.at,
      guard: { sql: "c.organization_id = ? AND NOT EXISTS (SELECT 1 FROM guest_thread_deliveries WHERE provider = 'meta' AND provider_message_id = ?)", params: [connected.organization_id, item.id] },
      payload: { provider_message_id: item.id, attachments: item.attachments, ...(name ? { meta: { name } } : {}),
        ...(item.comment ? { comment: { id: item.id, post_id: item.comment.post_id, permalink } } : {}) },
    }).catch(async (error: unknown) => {
      if (error instanceof MessageDedupeConflictError) return null
      if (await getDeliveryByProviderMessageId(db, 'meta', item.id)) return null
      throw error
    })
    if (!entry) continue
    if (item.attachments.length) await mirrorMessagePhotos(db, env, connected.organization_id, entry.id, item.attachments)
    recorded++
    await publishConversationEvent(env, db, { conversationId: thread.conversation_id, type: 'MESSAGE_CREATE' })
    if (item.fromBusiness || (!entry.body?.trim() && !item.attachments.length)) continue
    const request = await getGuestRequest(db, thread.conversation_id)
    if (!request) throw new Error(`Conversation ${thread.conversation_id} could not be read`)
    const summary = await requestSummary(db, request)
    await notifyGuestThreadReply(env, db, {
      organizationId: request.organization_id, locationId: request.location_id,
      threadId: request.id, messageId: entry.id, entry, submissionType: 'stay', submissionId: request.id,
      participantLabel: summary.participantLabel, guestEmail: summary.guestEmail, guestPhone: summary.guestPhone,
      inboundChannel: item.provider,
    })
  }
  return { recorded }
}

// ── Outbound ──────────────────────────────────────────────────────────────

export type MetaReplyOutcome = { ok: true; message: MessageRow } | {
  ok: false; status: 409 | 502; code: 'CHANNEL_REPLY_FAILED'; field: 'delivery.status'; message: string
  mutation_applied: true; operation_completed: false; request_id: string; retry_with_same_idempotency_key: true
}

/** Whether the conversation's account is still connected, so a reply can be sent to it. */
export async function metaThreadConnected(db: DbClient, address: MetaThreadAddress): Promise<boolean> {
  const connected = await connection(db, address.provider, metaThreadParts(address).accountId)
  return connected?.organization_id === address.organization_id
}

/**
 * Where a reply goes. A public reply answers the comment it names under the
 * post. Otherwise it is a direct message: inside 24 hours of the person's last
 * message a response, after it a human agent's reply (up to 7 days); a person
 * who has only commented is answered privately on their latest comment, which
 * opens the conversation in their inbox.
 */
async function replyTarget(db: DbClient, address: MetaThreadAddress, replyTo: string | undefined) {
  if (replyTo !== undefined) {
    const comment = await queryFirst<MessageRow>(db, "SELECT * FROM messages WHERE id = ? AND conversation_id = ? AND author_kind = 'guest' AND dedupe_key LIKE 'meta-comment:%'", [replyTo, address.conversation_id])
    const commentId = comment ? parseMessagePayload(comment).provider_message_id : null
    if (typeof commentId !== 'string') throw new HTTPError({ statusCode: 422, message: 'Choose a comment in this conversation to reply to', data: { code: 'COMMENT_NOT_FOUND', field: 'reply_to' } })
    return { kind: 'public' as const, commentId }
  }
  const [latestMessage, latestComment] = await Promise.all([
    queryFirst<{ occurred_at: string }>(db, "SELECT occurred_at FROM messages WHERE conversation_id = ? AND author_kind = 'guest' AND dedupe_key LIKE 'meta-message:%' ORDER BY sequence DESC LIMIT 1", [address.conversation_id]),
    queryFirst<{ payload_json: string }>(db, "SELECT payload_json FROM messages WHERE conversation_id = ? AND author_kind = 'guest' AND dedupe_key LIKE 'meta-comment:%' ORDER BY sequence DESC LIMIT 1", [address.conversation_id]),
  ])
  if (latestMessage) return { kind: 'message' as const, humanAgent: Date.now() - Date.parse(latestMessage.occurred_at) > HUMAN_AGENT_WINDOW_MS }
  const commentId = latestComment ? (JSON.parse(latestComment.payload_json) as Json).provider_message_id : null
  if (typeof commentId !== 'string') throw new Error(`Conversation ${address.conversation_id} has neither a message nor a comment to answer`)
  return { kind: 'private' as const, commentId }
}

async function sendToMeta(env: CloudflareEnv, connected: MetaConnection, address: MetaThreadAddress, target: Awaited<ReturnType<typeof replyTarget>>, body: string): Promise<string> {
  const { provider } = address
  const token = await accessToken(env, provider, connected)
  if (target.kind === 'public') {
    const reply = await graph<{ id?: string }>(provider, `${target.commentId}/${provider === 'instagram' ? 'replies' : 'comments'}`, token, formBody({ message: body }))
    if (!reply.id) throw new Error(`${provider === 'instagram' ? 'Instagram' : 'Facebook'} did not return the reply's id`)
    return reply.id
  }
  const recipient = target.kind === 'private' ? { comment_id: target.commentId } : { id: metaThreadParts(address).personId }
  const sent = await graph<{ message_id?: string }>(provider, `${connected.target_id}/messages`, token, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ recipient, message: { text: body },
      ...(target.kind === 'message' && target.humanAgent ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' } : target.kind === 'message' && provider === 'facebook' ? { messaging_type: 'RESPONSE' } : {}) }),
  })
  if (!sent.message_id) throw new Error(`${provider === 'instagram' ? 'Instagram' : 'Facebook'} did not return the message's id`)
  return sent.message_id
}

/** Instagram and Facebook replies use the canonical ledger and delivery receipt every inbox reply uses. */
export async function replyThroughMeta(db: DbClient, env: CloudflareEnv, input: {
  address: MetaThreadAddress; body: string; guard: ConversationGuard; replyTo?: string
  commit: () => Promise<MessageRow>
  receipt: GuestThreadDeliveryRow | null
  deliveryId: string
}): Promise<MetaReplyOutcome> {
  const { address, deliveryId } = input
  const failed = (status: 409 | 502, message: string): MetaReplyOutcome => ({ ok: false, status, code: 'CHANNEL_REPLY_FAILED', field: 'delivery.status', message,
    mutation_applied: true, operation_completed: false, request_id: address.conversation_id, retry_with_same_idempotency_key: true })
  if (input.receipt && isDeliverySent(input.receipt)) return { ok: true, message: await input.commit() }
  const connected = await connection(db, address.provider, metaThreadParts(address).accountId)
  if (connected?.organization_id !== address.organization_id) throw new HTTPError({ statusCode: 409, message: `This ${address.provider === 'instagram' ? 'Instagram account' : 'Facebook Page'} is no longer connected`, data: { code: 'GUEST_UNREACHABLE', field: 'conversation_id' } })
  const target = await replyTarget(db, address, input.replyTo)
  const entry = await input.commit()
  const receipt = input.receipt ?? await getDeliveryById(db, deliveryId)
  if (!receipt || receipt.message_id !== entry.id) throw new Error('The reply has no matching delivery receipt')
  if (isDeliverySent(receipt)) return { ok: true, message: entry }
  // One send at a time per reply: a pending or failed reply is claimed; one already being sent is not.
  const claim = await execute(db, `UPDATE guest_thread_deliveries SET status = 'sending', error = NULL, updated_at = ?
    WHERE id = ? AND status IN ('pending', 'failed') AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = ? AND (${input.guard.sql}))`,
  [new Date().toISOString(), deliveryId, address.conversation_id, ...input.guard.params])
  if (claim.meta.changes !== 1) {
    await assertMessageWriteAccess(db, address.conversation_id, input.guard)
    return failed(409, 'This reply is already being sent.')
  }
  let providerMessageId: string
  try {
    providerMessageId = await sendToMeta(env, connected, address, target, input.body)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await recordDeliveryOutcome(db, { deliveryId, status: 'failed', error: reason })
    return failed(502, `This reply was not sent: ${reason}`)
  }
  // An echo of this reply that arrived before Meta answered is this reply.
  const echoed = "SELECT id FROM messages WHERE dedupe_key IN (?, ?) AND conversation_id = ? AND author_kind = 'member' AND event_name = ?"
  const echoParams = [`meta-message:${providerMessageId}`, `meta-comment:${providerMessageId}`, address.conversation_id, MIRRORED_EVENT]
  await recordDeliveryOutcome(db, { deliveryId, status: 'accepted', providerMessageId }, [
    { query: `UPDATE conversation_participants SET last_read_message_id = ? WHERE conversation_id = ? AND last_read_message_id IN (${echoed})`, params: [entry.id, address.conversation_id, ...echoParams] },
    { query: `DELETE FROM messages WHERE id IN (${echoed})`, params: echoParams },
  ])
  return { ok: true, message: entry }
}


import { HTTPError } from 'nitro'
import { executeBatch, queryFirst, type DbClient } from '~/server/db'
import { publishConversationEvent, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { MIRRORED_EVENT, MessageDedupeConflictError, appendMessage, assertMessageWriteAccess, findMessageByDedupeKey, parseMessagePayload, type ConversationGuard, type MessageRow } from '~/server/domain/conversations'
import { initialConversationParticipants } from '~/server/domain/conversation-participants'
import { getGuestRequest, requestSummary } from '~/server/domain/requests'
import { notifyGuestThreadReply } from '~/server/utils/notifications'
import { MetaGraphError, metaGraphRequest, formBody } from '~/server/utils/meta-graph'
import { instagramAccessToken, INSTAGRAM_GRAPH_VERSION } from '~/server/utils/instagram'
import { facebookPageToken, FACEBOOK_GRAPH_VERSION } from '~/server/utils/facebook-pages'
import type { CloudflareEnv } from '~/server/utils/auth'
import type { UploadResolvedMediaInput } from '~/server/utils/media-upload'
import { getDeliveryById, getDeliveryByProviderMessageId, recordDeliveryOutcome, recordedProviderReply, claimFailedDelivery, DeliveryAlreadyResentError, type ProviderReplyOutcome } from './deliveries'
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
 * row whose provider is the integration's (`instagram` or `facebook`) and
 * whose thread id is `<account>:<person>:<organization>`: an account that moves
 * to another organization starts new conversations there and never reaches
 * the ones it had before.
 */
export type MetaProvider = 'instagram' | 'facebook'
type MetaEnv = CloudflareEnv & GuestInboxPublicationEnv & UploadResolvedMediaInput['env']

export interface MetaThreadAddress { provider: MetaProvider; external_thread_id: string; organization_id: string; conversation_id: string }
interface MetaConnection { organization_id: string; account_id: string; target_id: string; target_name: string }

// Meta's CDN answers 403 once a link's signature expires.
const META_GONE_STATUSES = new Set([403, 404, 410])
const RESPONSE_WINDOW_MS = 24 * 60 * 60 * 1000
const HUMAN_AGENT_WINDOW_MS = 7 * RESPONSE_WINDOW_MS

function graphBase(provider: MetaProvider) {
  return provider === 'instagram' ? `https://graph.instagram.com/${INSTAGRAM_GRAPH_VERSION}` : `https://graph.facebook.com/${FACEBOOK_GRAPH_VERSION}`
}

export function metaThreadParts(address: Pick<MetaThreadAddress, 'external_thread_id' | 'organization_id'>) {
  const [accountId, personId, organizationId, ...rest] = address.external_thread_id.split(':')
  if (!accountId || !personId || organizationId !== address.organization_id || rest.length) throw new Error(`Meta thread address ${address.external_thread_id} is not <account>:<person>:${address.organization_id}`)
  return { accountId, personId }
}

const metaThreadId = (connected: Pick<MetaConnection, 'target_id' | 'organization_id'>, personId: string) => `${connected.target_id}:${personId}:${connected.organization_id}`

async function connection(db: DbClient, provider: MetaProvider, accountId: string): Promise<MetaConnection | null> {
  return queryFirst<MetaConnection>(db, 'SELECT organization_id, account_id, target_id, target_name FROM organization_integrations WHERE provider = ? AND target_id = ?', [provider, accountId])
}

async function accessToken(env: CloudflareEnv, provider: MetaProvider, connected: Pick<MetaConnection, 'account_id' | 'target_id' | 'target_name'>) {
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
  const token = await accessToken(env, provider, connecting)
  const refused = (reason: string) => new HTTPError({ statusCode: 502, message: `Meta did not send ${connecting.target_name}'s comments and messages to Blawby, so nothing changed: ${reason}`, data: { code: 'META_SUBSCRIBE_FAILED', field: 'target_id', reason } })
  const result = await graph<{ success?: boolean }>(provider, `${connecting.target_id}/subscribed_apps`, token, formBody({ subscribed_fields: SUBSCRIBED_FIELDS[provider] }))
    .catch((error: unknown) => { throw error instanceof MetaGraphError ? refused(error.message) : error })
  if (result.success !== true) throw refused('Meta did not confirm it')
}

/**
 * Stop Meta sending a Page's events to Blawby, as the Page is disconnected or
 * replaced: DELETE /{page-id}/subscribed_apps with the app's own token, as
 * "an app can remove its own webhook subscription from a Page with an App Access Token"
 * (https://developers.facebook.com/docs/graph-api/reference/page/subscribed_apps/).
 * Meta documents no such call for an Instagram professional account.
 */
export async function unsubscribeMetaPage(env: CloudflareEnv, pageId: string) {
  if (!env.FACEBOOK_APP_ID || !env.FACEBOOK_APP_SECRET) throw new Error('Missing FACEBOOK_APP_ID or FACEBOOK_APP_SECRET configuration')
  const refused = (reason: string) => new HTTPError({ statusCode: 502, message: `Facebook did not stop sending this Page's comments and messages, so it is still connected: ${reason}`, data: { code: 'META_UNSUBSCRIBE_FAILED', field: 'target_id', reason } })
  const result = await graph<{ success?: boolean }>('facebook', `${pageId}/subscribed_apps`, `${env.FACEBOOK_APP_ID}|${env.FACEBOOK_APP_SECRET}`, { method: 'DELETE' })
    .catch((error: unknown) => { throw error instanceof MetaGraphError ? refused(error.message) : error })
  if (result.success !== true) throw refused('Meta did not confirm it')
}

/** Instagram's grant for comments and messages, which an account connected before Messages carried them lacks. */
const INSTAGRAM_INBOX_SCOPES = ['instagram_business_manage_comments', 'instagram_business_manage_messages']

/**
 * Whether Meta sends this account's comments and messages to Blawby. An
 * Instagram account is subscribed when it is connected with these permissions,
 * and Meta documents no read of that subscription, so its stored grant answers.
 * A Page's subscription is Meta's documented subscribed_apps read, which must
 * carry every field. An account connected before Messages carried them has
 * neither until it is connected again.
 */
export async function metaInboxSubscribed(env: CloudflareEnv, provider: MetaProvider, connected: Pick<MetaConnection, 'account_id' | 'target_id' | 'target_name'>, grantedScope: string | null): Promise<boolean> {
  if (provider === 'instagram') return INSTAGRAM_INBOX_SCOPES.every(scope => grantedScope?.split(',').some(granted => granted.trim() === scope))
  if (!env.FACEBOOK_APP_ID) throw new Error('Missing FACEBOOK_APP_ID configuration')
  const token = await accessToken(env, provider, connected)
  const apps = await graph<{ data?: Array<{ id?: string; subscribed_fields?: string[] }> }>(provider, `${connected.target_id}/subscribed_apps`, token)
  const fields = apps.data?.find(app => app.id === env.FACEBOOK_APP_ID)?.subscribed_fields ?? []
  return SUBSCRIBED_FIELDS.facebook.split(',').every(field => fields.includes(field))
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
/**
 * When Meta says the event happened. `unit` is the field's documented unit;
 * `entry.time` is seconds on some objects and milliseconds on others, so
 * `epoch` reads it by its magnitude (seconds stay below 10^11 until the year 5138).
 */
const instant = (value: unknown, unit: 'ms' | 's' | 'epoch', field: string): string => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = unit === 'ms' || (unit === 'epoch' && value >= 1e11) ? value : value * 1000
    return new Date(ms).toISOString()
  }
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return new Date(value).toISOString()
  throw new HTTPError({ statusCode: 400, message: `The webhook needs ${field} as a time`, data: { code: 'INVALID_WEBHOOK', field } })
}

/** An item Meta will send the same way every time, answered so it is not sent again and named in the answer. */
export interface MetaRefusal { id: string | null; code: 'INVALID_WEBHOOK' | 'META_PERSON_UNAVAILABLE' | 'META_ACCOUNT_NOT_CONNECTED' | 'META_RECORDED_ELSEWHERE'; field: string; message: string }

const invalid = (error: unknown): { field: string; message: string } | null => {
  const data = HTTPError.isError(error) ? error.data as { code?: unknown; field?: unknown } | undefined : undefined
  return data?.code === 'INVALID_WEBHOOK' && typeof data.field === 'string' ? { field: data.field, message: (error as HTTPError).message } : null
}

/**
 * The comments and messages in a webhook delivery. Instagram's `instagram`
 * object carries `messaging` and the `comments` field; a Page's `page` object
 * carries `messaging` and the `feed` field. Reads, reactions, edits and
 * removals carry no message and are not recorded. An event missing a field
 * this needs is refused on its own; the others are still read.
 */
export function readMetaWebhook(body: unknown): { items: MetaInboundItem[]; refused: MetaRefusal[] } {
  const payload = record(body)
  if (!payload || (payload.object !== 'instagram' && payload.object !== 'page')) throw new HTTPError({ statusCode: 400, message: 'The webhook is not an Instagram or Page event', data: { code: 'INVALID_WEBHOOK', field: 'object' } })
  const provider: MetaProvider = payload.object === 'instagram' ? 'instagram' : 'facebook'
  const items: MetaInboundItem[] = []
  const refused: MetaRefusal[] = []
  const read = (id: unknown, parse: () => MetaInboundItem | null) => {
    try {
      const item = parse()
      if (item) items.push(item)
    } catch (error) {
      const reason = invalid(error)
      if (!reason) throw error
      refused.push({ id: text(id) ?? (typeof id === 'number' ? String(id) : null), code: 'INVALID_WEBHOOK', ...reason })
    }
  }
  for (const entry of Array.isArray(payload.entry) ? payload.entry : []) {
    const entryRead = record(entry)
    if (!entryRead) continue
    for (const event of Array.isArray(entryRead.messaging) ? entryRead.messaging : []) {
      const messaging = record(event)
      const message = record(messaging?.message)
      if (!messaging || !message || message.is_deleted === true) continue
      read(message.mid, () => {
        const accountId = required(entryRead.id, 'entry.id')
        const sender = required(record(messaging.sender)?.id, 'messaging.sender.id')
        const recipient = required(record(messaging.recipient)?.id, 'messaging.recipient.id')
        const fromBusiness = message.is_echo === true || sender === accountId
        const attachments = (Array.isArray(message.attachments) ? message.attachments : [])
          .map(attachment => text(record(record(attachment)?.payload)?.url)).filter((url): url is string => url !== null)
        return { provider, accountId, personId: fromBusiness ? recipient : sender, personName: null, kind: 'message',
          id: required(message.mid, 'message.mid'), text: text(message.text), at: instant(messaging.timestamp, 'ms', 'messaging.timestamp'), fromBusiness, attachments }
      })
    }
    for (const change of Array.isArray(entryRead.changes) ? entryRead.changes : []) {
      const changed = record(change)
      const value = record(changed?.value)
      if (!changed || !value) continue
      if (provider === 'instagram' && changed.field === 'comments') read(value.id, () => {
        const accountId = required(entryRead.id, 'entry.id')
        const from = record(value.from)
        const personId = required(from?.id, 'value.from.id')
        // The business's own comments are its replies; it answers in Blawby.
        if (personId === accountId) return null
        return { provider, accountId, personId, personName: text(from?.username) ? `@${from!.username}` : null, kind: 'comment',
          id: required(value.id, 'value.id'), text: text(value.text), at: instant(entryRead.time, 'epoch', 'entry.time'), fromBusiness: false, attachments: [],
          comment: { post_id: required(record(value.media)?.id, 'value.media.id') } }
      })
      if (provider === 'facebook' && changed.field === 'feed' && value.item === 'comment' && value.verb === 'add') read(value.comment_id, () => {
        const accountId = required(entryRead.id, 'entry.id')
        const from = record(value.from)
        const personId = required(from?.id, 'value.from.id')
        if (personId === accountId) return null
        return { provider, accountId, personId, personName: text(from?.name), kind: 'comment',
          // The Page's feed webhook leaves out what a person wrote; it is read from the comment (pages_read_user_content).
          id: required(value.comment_id, 'value.comment_id'), text: null, at: instant(value.created_time, 's', 'value.created_time'), fromBusiness: false, attachments: [],
          comment: { post_id: required(value.post_id, 'value.post_id') } }
      })
    }
  }
  return { items, refused }
}

/** A person Meta says does not exist for this account (deleted, or not visible to it): Meta sends their event the same way every time. */
class PersonUnavailable extends Error {}
/** An item Meta would send the same way every time and Blawby will never record. */
class ItemRefused extends Error {
  readonly code: 'META_ACCOUNT_NOT_CONNECTED' | 'META_RECORDED_ELSEWHERE'
  readonly field: string
  constructor(code: ItemRefused['code'], field: string, message: string) { super(message); this.code = code; this.field = field }
}

async function personIdentity(provider: MetaProvider, token: string, item: MetaInboundItem): Promise<{ title: string; name: string | null }> {
  if (item.personName) return { title: item.personName, name: provider === 'facebook' ? item.personName : null }
  const person = await graph<{ username?: string; name?: string }>(provider, `${item.personId}?fields=${provider === 'instagram' ? 'username,name' : 'name'}`, token)
    .catch((error: unknown) => {
      if (error instanceof MetaGraphError && error.objectMissing) throw new PersonUnavailable(error.message)
      throw error
    })
  const title = provider === 'instagram' && person.username ? `@${person.username}` : person.name
  if (!title?.trim()) throw new Error(`${provider === 'instagram' ? 'Instagram' : 'Facebook'} did not return the name of ${item.personId}`)
  return { title, name: text(person.name) }
}

async function commentText(token: string, commentId: string): Promise<string | null> {
  return text((await graph<{ message?: string }>('facebook', `${commentId}?fields=message`, token)).message)
}

async function postPermalink(provider: MetaProvider, token: string, postId: string): Promise<string | null> {
  const post = await graph<{ permalink?: string; permalink_url?: string }>(provider, `${postId}?fields=${provider === 'instagram' ? 'permalink' : 'permalink_url'}`, token)
  return post.permalink ?? post.permalink_url ?? null
}

/** The person's conversation with the account, adopted the first time they write. */
async function adoptMetaThread(db: DbClient, connected: MetaConnection, provider: MetaProvider, personId: string, identity: () => Promise<{ title: string; name: string | null }>): Promise<MetaThreadAddress> {
  const externalThreadId = metaThreadId(connected, personId)
  const read = () => queryFirst<MetaThreadAddress>(db, 'SELECT provider, external_thread_id, organization_id, conversation_id FROM channel_threads WHERE provider = ? AND external_thread_id = ? AND organization_id = ?', [provider, externalThreadId, connected.organization_id])
  const mapped = await read()
  if (mapped) return mapped
  const conversationId = crypto.randomUUID()
  const now = new Date().toISOString()
  const { title, name } = await identity()
  await executeBatch(db, [{
    query: `INSERT INTO conversations (id, kind, organization_id, location_id, user_id, payload_json, last_message_at, created_at)
      SELECT ?, 'booking', ?, NULL, NULL, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM channel_threads WHERE provider = ? AND external_thread_id = ?)`,
    params: [conversationId, connected.organization_id, JSON.stringify({ participant: { kind: 'channel', title }, guest: { name, email: null, phone: null },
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
 * Each item is recorded on its own, so one that fails leaves the others
 * recorded. An item Meta would send the same way every time (malformed, or
 * from a person Meta says does not exist) is refused and named in the answer,
 * so Meta stops sending it; any other failure answers 502 naming the items it
 * left, so Meta delivers them again and the recorded ones complete.
 */
export async function receiveMetaWebhook(env: MetaEnv, body: unknown): Promise<{ recorded: number; refused: MetaRefusal[] }> {
  const { items, refused } = readMetaWebhook(body)
  let recorded = 0
  const failed: Array<{ id: string; message: string }> = []
  for (const item of items) {
    const outcome = await receiveMetaItem(env, item).then(saved => saved, (error: unknown) => error)
    if (outcome === true) recorded++
    else if (outcome instanceof ItemRefused) refused.push({ id: item.id, code: outcome.code, field: outcome.field, message: outcome.message })
    else if (outcome instanceof PersonUnavailable) refused.push({ id: item.id, code: 'META_PERSON_UNAVAILABLE', field: item.fromBusiness ? 'messaging.recipient.id' : item.kind === 'comment' ? 'value.from.id' : 'messaging.sender.id', message: outcome.message })
    else if (outcome !== false) failed.push({ id: item.id, message: outcome instanceof Error ? outcome.message : String(outcome) })
  }
  if (failed.length) throw new HTTPError({ statusCode: 502, message: `${failed.length} of the webhook's comments and messages were not recorded: ${failed.map(failure => failure.message).join('; ')}`, data: { code: 'META_WEBHOOK_INCOMPLETE', field: 'entry', failed, recorded, refused } })
  return { recorded, refused }
}

/**
 * One comment or message. A message Blawby itself sent comes back as an echo
 * and is already the member's reply. A redelivered item finds the message it
 * recorded and completes what is missing: its photos are placed once and its
 * alert's receipts send nothing twice, nor does its automatic reply.
 */
async function receiveMetaItem(env: MetaEnv, item: MetaInboundItem): Promise<boolean> {
  const db = env.DB
  const connected = await connection(db, item.provider, item.accountId)
  // An account no organization has connected (or one since disconnected) has nowhere to record to.
  if (!connected) throw new ItemRefused('META_ACCOUNT_NOT_CONNECTED', 'entry.id', `No Blawby organization has ${item.provider === 'instagram' ? 'Instagram account' : 'Facebook Page'} ${item.accountId} connected`)
  if (await getDeliveryByProviderMessageId(db, 'meta', item.id)) return false
  const dedupeKey = `meta-${item.kind}:${item.id}`
  // A redelivered message already recorded under the organization the account was connected to before stays there.
  const earlier = await findMessageByDedupeKey(db, dedupeKey)
  if (earlier && !await queryFirst(db, 'SELECT 1 FROM conversations WHERE id = ? AND organization_id = ?', [earlier.conversation_id, connected.organization_id])) {
    throw new ItemRefused('META_RECORDED_ELSEWHERE', item.kind === 'comment' ? 'value.id' : 'message.mid', 'This item is recorded in the organization the account was connected to before')
  }
  const token = await accessToken(env, item.provider, connected)
  const thread = await adoptMetaThread(db, connected, item.provider, item.personId, () => personIdentity(item.provider, token, item))
  const recordedEntry = async () => {
    const saved = await findMessageByDedupeKey(db, dedupeKey)
    if (saved && saved.conversation_id !== thread.conversation_id) throw new HTTPError({ statusCode: 409, message: 'The message is recorded in another conversation', data: { code: 'CHANNEL_MESSAGE_ID_CONFLICT', field: 'message.id' } })
    return saved
  }
  const name = item.fromBusiness ? connected.target_name : item.personName
  const entry = await recordedEntry() ?? await appendMessage(db, {
    conversationId: thread.conversation_id, authorKind: item.fromBusiness ? 'member' : 'guest', authorUserId: null,
    channel: item.provider, body: item.provider === 'facebook' && item.kind === 'comment' ? await commentText(token, item.id) : item.text, eventName: MIRRORED_EVENT, dedupeKey, occurredAt: item.at,
    guard: { sql: "c.organization_id = ? AND NOT EXISTS (SELECT 1 FROM guest_thread_deliveries WHERE provider = 'meta' AND provider_message_id = ?)", params: [connected.organization_id, item.id] },
    payload: { provider_message_id: item.id, attachments: item.attachments, ...(name ? { meta: { name } } : {}),
      ...(item.comment ? { comment: { id: item.id, post_id: item.comment.post_id, permalink: await postPermalink(item.provider, token, item.comment.post_id) } } : {}) },
  }).catch(async (error: unknown) => {
    if (error instanceof MessageDedupeConflictError) return recordedEntry()
    // Blawby's own reply, whose delivery was recorded while this echo was being written.
    if (await getDeliveryByProviderMessageId(db, 'meta', item.id)) return null
    throw error
  })
  if (!entry) return false
  if (item.attachments.length) await mirrorMessagePhotos(db, env, connected.organization_id, entry.id, item.attachments, META_GONE_STATUSES)
  if (!item.fromBusiness && (entry.body?.trim() || item.attachments.length)) {
    const request = await getGuestRequest(db, thread.conversation_id)
    if (!request) throw new Error(`Conversation ${thread.conversation_id} could not be read`)
    const summary = await requestSummary(db, request)
    await notifyGuestThreadReply(env, db, {
      organizationId: request.organization_id, locationId: request.location_id,
      threadId: request.id, messageId: entry.id, entry, submissionType: 'stay', submissionId: request.id,
      participantLabel: summary.participantLabel, guestEmail: summary.guestEmail, guestPhone: summary.guestPhone,
      inboundChannel: item.provider,
    })
    const { sendSocialAutomaticReply } = await import('~/server/domain/guest-messaging')
    await sendSocialAutomaticReply(db, env, { provider: item.provider, target_id: item.accountId, kind: item.kind, entry, guestName: summary.guestName })
  }
  await publishConversationEvent(env, db, { conversationId: thread.conversation_id, type: 'MESSAGE_CREATE', chat: true })
  return true
}

// ── Outbound ──────────────────────────────────────────────────────────────

/** Whether the conversation's account is still connected, so a reply can be sent to it. */
export async function metaThreadConnected(db: DbClient, address: MetaThreadAddress): Promise<boolean> {
  const connected = await connection(db, address.provider, metaThreadParts(address).accountId)
  return connected?.organization_id === address.organization_id
}

/**
 * Where a reply goes. A public reply answers the comment it names under the
 * post. Otherwise it is a direct message: inside 24 hours of the person's last
 * message a response, then a human agent's reply up to 7 days. Past that, or
 * for a person who has only commented, their newer comment is answered
 * privately, which opens the conversation in their inbox.
 */
async function replyTarget(db: DbClient, address: MetaThreadAddress, replyTo: string | undefined, metaInbound?: MessageRow): Promise<MetaReplyTarget> {
  if (metaInbound) {
    if (metaInbound.dedupe_key.startsWith('meta-message:')) return { kind: 'message', humanAgent: false }
    const commentId = parseMessagePayload(metaInbound).provider_message_id
    if (typeof commentId !== 'string') throw new Error('The triggering comment has no Meta ID')
    return { kind: replyTo === undefined ? 'private' : 'public', commentId }
  }
  if (replyTo !== undefined) {
    const comment = await queryFirst<MessageRow>(db, "SELECT * FROM messages WHERE id = ? AND conversation_id = ? AND author_kind = 'guest' AND dedupe_key LIKE 'meta-comment:%'", [replyTo, address.conversation_id])
    const commentId = comment ? parseMessagePayload(comment).provider_message_id : null
    if (typeof commentId !== 'string') throw new HTTPError({ statusCode: 422, message: 'Choose a comment in this conversation to reply to', data: { code: 'COMMENT_NOT_FOUND', field: 'reply_to' } })
    return { kind: 'public', commentId }
  }
  const latest = (prefix: string) => queryFirst<{ occurred_at: string; payload_json: string }>(db,
    `SELECT occurred_at, payload_json FROM messages WHERE conversation_id = ? AND author_kind = 'guest' AND dedupe_key LIKE '${prefix}:%' ORDER BY occurred_at DESC, sequence DESC LIMIT 1`, [address.conversation_id])
  const [latestMessage, latestComment] = await Promise.all([latest('meta-message'), latest('meta-comment')])
  const age = latestMessage ? Date.now() - Date.parse(latestMessage.occurred_at) : Infinity
  if (age <= RESPONSE_WINDOW_MS) return { kind: 'message', humanAgent: false }
  const commentNewer = latestComment && (!latestMessage || Date.parse(latestComment.occurred_at) > Date.parse(latestMessage.occurred_at))
  const commentId = commentNewer ? (JSON.parse(latestComment.payload_json) as Json).provider_message_id : null
  if (latestMessage && (age <= HUMAN_AGENT_WINDOW_MS || typeof commentId !== 'string')) return { kind: 'message', humanAgent: true }
  if (typeof commentId !== 'string') throw new Error(`Conversation ${address.conversation_id} has neither a message nor a comment to answer`)
  return { kind: 'private', commentId }
}

type MetaReplyTarget = { kind: 'public' | 'private'; commentId: string } | { kind: 'message'; humanAgent: boolean }

/** The target a reply was recorded with, so a retry sends where the first attempt chose. */
function recordedTarget(entry: MessageRow): MetaReplyTarget {
  const target = parseMessagePayload(entry).meta_target as Json | undefined
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    if ((target.kind === 'public' || target.kind === 'private') && typeof target.commentId === 'string') return { kind: target.kind, commentId: target.commentId }
    if (target.kind === 'message' && typeof target.humanAgent === 'boolean') return { kind: 'message', humanAgent: target.humanAgent }
  }
  throw new Error(`Reply ${entry.id} records no target it was sent to`)
}

async function sendToMeta(env: CloudflareEnv, connected: MetaConnection, address: MetaThreadAddress, target: MetaReplyTarget, body: string): Promise<string> {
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
  address: MetaThreadAddress; body: string; guard: ConversationGuard; replyTo?: string; metaInbound?: MessageRow
  commit: (metaTarget?: MetaReplyTarget) => Promise<MessageRow>
  receipt: GuestThreadDeliveryRow | null
  /** A person asked for this recorded reply to be sent again. */
  resend: boolean
  deliveryId: string
  messageId: string
}): Promise<ProviderReplyOutcome> {
  const { address, deliveryId } = input
  // A refused reply is sent again only by a person's Try again; a replay of its request reads its recorded outcome.
  const resend = input.resend && input.receipt?.status === 'failed'
  if (input.resend && input.receipt?.status === 'pending' && input.receipt.error) throw new DeliveryAlreadyResentError()
  if (input.receipt && !resend) return recordedProviderReply(await input.commit(), input.receipt)
  const connected = await connection(db, address.provider, metaThreadParts(address).accountId)
  if (connected?.organization_id !== address.organization_id) throw new HTTPError({ statusCode: 409, message: `This ${address.provider === 'instagram' ? 'Instagram account' : 'Facebook Page'} is no longer connected`, data: { code: 'GUEST_UNREACHABLE', field: 'conversation_id' } })
  const entry = await input.commit(resend ? undefined : await replyTarget(db, address, input.replyTo, input.metaInbound))
  const receipt = await getDeliveryById(db, deliveryId)
  if (!receipt || receipt.message_id !== entry.id) throw new Error('The reply has no matching delivery receipt')
  if (!resend && (entry.id !== input.messageId || receipt.status !== 'pending')) return recordedProviderReply(entry, receipt)
  await assertMessageWriteAccess(db, address.conversation_id, input.guard)
  if (resend && !await claimFailedDelivery(db, receipt)) throw new DeliveryAlreadyResentError()
  let providerMessageId: string
  try {
    providerMessageId = await sendToMeta(env, connected, address, recordedTarget(entry), input.body)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const failed = await recordDeliveryOutcome(db, { deliveryId, status: 'failed', error: reason })
    return recordedProviderReply(entry, failed)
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


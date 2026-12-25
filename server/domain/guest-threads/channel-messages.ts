import { PLATFORM_MESSAGE_AUTHOR_KIND, PLATFORM_MESSAGE_AUTHOR_KINDS_SQL } from '~/shared/messages-contract'
import { CHANNEX_PROPERTY_HOME } from '~/server/integrations/channex/listing-mappings'
import { initialConversationParticipants, initialListingParticipants, reconcileGuestListingParticipants } from '~/server/domain/conversation-participants'
import { HTTPError } from 'nitro'
import { execute, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { publishConversationEvent, publishStayInvalidation, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { channexAccount, channexList, ChannexError, productionTransfer, type ChannexEnv } from '~/server/integrations/channex/client'
import { landBookingRevision, pendingBookingRevisions } from '~/server/integrations/channex/booking-revisions'
import { getChannexMessage, getChannexThread, listChannexMessages, listChannexThreads, sendChannexMessage, type ChannexMessage, type ChannexMessageThread } from '~/server/integrations/channex/messages'
import { MEMBER_REPLY_EVENT, MIRRORED_EVENT, MessageDedupeConflictError, SCHEDULED_MESSAGE_EVENT, appendMessage, assertMessageWriteAccess, findMessageByDedupeKey, getMessage, parseMessagePayload, type ConversationGuard, type MessageRow } from '~/server/domain/conversations'
import { getDeliveryById, getDeliveryByProviderMessageId, isDeliverySent, recordDeliveryOutcome } from './deliveries'
import { resolveScheduledDeliveryFailure } from './repository'
import { assertMessagePhotos, attachGuestPhotos, hasMessagePhotos, isMessagePhoto, sortGuestFiles, type MessagePhoto } from './attachments'
import type { UploadResolvedMediaInput } from '~/server/utils/media-upload'
import { getMediaAsset } from '~/server/utils/media-asset-manager'
import { getPrivateR2Object } from '~/server/utils/cloudflare-r2'
import { MAX_IMAGE_BYTES } from '~/server/utils/media-mime'
import { downloadImageBuffer } from '~/server/utils/cloudflare-images'
import { bookingDay, getGuestRequest, requestSummary } from '~/server/domain/requests'
import { isAirbnbSupportMessage, notifyGuestThreadReply, notifyAirbnbInquiry } from '~/server/utils/notifications'
import { airbnbInquiry } from '~/server/integrations/channex/live-feed'
import type { CloudflareEnv } from '~/server/utils/auth'
import { planSourceMessages } from '~/server/domain/scheduled-guest-messages'
import type { GuestThreadDeliveryRow } from './types'
import type { StayChannel } from '~/shared/bookings'
import type { MetaProvider } from './meta-messages'

type ChannelEnv = ChannexEnv & GuestInboxPublicationEnv & CloudflareEnv & UploadResolvedMediaInput['env']
interface HomeMapping { organization_id: string; product_id: string; property_id: string; location_id: string; enabled: number }
export interface ChannelThreadMapping { organization_id: string; product_id: string; conversation_id: string; external_thread_id: string; external_booking_id: string | null; moved_from_thread_id: string | null }

function fail(statusCode: number, code: string, message: string, field: string): never {
  throw new HTTPError({ statusCode, message, data: { code, field } })
}

export type GuestThreadChannelRow = Omit<ChannelThreadMapping, 'product_id' | 'external_thread_id'> & {
  provider: 'channex' | MetaProvider | null
  social_connected: number
  product_id: string | null
  mapped_product_id: string | null
  external_thread_id: string | null
  property_id: string | null
  booking_channel: StayChannel | null
  booking_owner: 'app' | 'channel' | null
}

/** Channel routing and the home used to present this conversation come from the same join. */
export function guestThreadChannelQuery(conversationId: string | { sql: string }, organizationId: string | { sql: string }): BatchQuery {
  const conversation = typeof conversationId === 'string' ? '?' : conversationId.sql
  const organization = typeof organizationId === 'string' ? '?' : organizationId.sql
  return { query: `
    SELECT c.organization_id, c.id AS conversation_id, ct.provider, ct.external_thread_id, ct.external_booking_id, ct.moved_from_thread_id,
      EXISTS (SELECT 1 FROM organization_integrations oi WHERE ct.provider IN ('instagram', 'facebook')
        AND oi.organization_id = ct.organization_id AND oi.provider = ct.provider
        AND oi.target_id = substr(ct.external_thread_id, 1, instr(ct.external_thread_id, ':') - 1)) AS social_connected,
      ct.product_id AS mapped_product_id, COALESCE(ct.product_id, CASE WHEN b.owner = 'channel' THEN b.product_id END) AS product_id,
      (SELECT pcm.property_id FROM product_channel_mappings pcm
        WHERE pcm.provider = ct.provider AND pcm.organization_id = ct.organization_id AND pcm.product_id = ct.product_id AND pcm.enabled = 1) AS property_id,
      b.channel AS booking_channel, b.owner AS booking_owner
    FROM conversations c
    LEFT JOIN channel_threads ct ON ct.organization_id = c.organization_id AND ct.conversation_id = c.id
    LEFT JOIN bookings b ON b.organization_id = c.organization_id AND b.id = c.booking_id AND c.kind = 'booking'
    WHERE c.id = ${conversation} AND c.organization_id = ${organization}`,
    params: [...(typeof conversationId === 'string' ? [conversationId] : []), ...(typeof organizationId === 'string' ? [organizationId] : [])] }
}

export function parseGuestThreadChannel(row: GuestThreadChannelRow) {
  const { product_id, mapped_product_id, booking_channel, booking_owner, provider, social_connected, ...mapping } = row
  return {
    productId: product_id,
    // An Instagram or Facebook conversation's address, and whether its account is still connected.
    social: (provider === 'instagram' || provider === 'facebook') && mapping.external_thread_id !== null
      ? { address: { provider, external_thread_id: mapping.external_thread_id, organization_id: mapping.organization_id, conversation_id: mapping.conversation_id }, connected: social_connected === 1 }
      : null,
    mapping: provider === 'channex' && mapped_product_id !== null && mapping.external_thread_id !== null
      ? { ...mapping, product_id: mapped_product_id, external_thread_id: mapping.external_thread_id }
      : null,
    connected: mapping.property_id !== null,
    booking: booking_channel !== null && booking_owner !== null ? { channel: booking_channel, owner: booking_owner } : null,
  }
}

export async function guestThreadChannel(db: DbClient, conversationId: string, organizationId: string) {
  const { query, params } = guestThreadChannelQuery(conversationId, organizationId)
  const row = await queryFirst<GuestThreadChannelRow>(db, query, params)
  return row ? parseGuestThreadChannel(row) : null
}

async function homeMapping(db: DbClient, propertyId: string): Promise<HomeMapping | null> {
  return queryFirst<HomeMapping>(db, `SELECT m.organization_id, m.product_id, m.property_id, m.enabled, c.location_id
    FROM (${CHANNEX_PROPERTY_HOME}) m JOIN product_stay_configs c ON c.organization_id = m.organization_id AND c.product_id = m.product_id`, [propertyId])
}

/** `listing_id` is the listing the channel booked: the guest's conversation stays on it when the host moves them to another home. */
type ThreadStay = { id: string; conversation_id: string; organization_id: string; listing_id: string }

/**
 * The stay of the booking a conversation names. A booking whose revision
 * Channex still holds unacknowledged (the conversation arrived first, or the
 * same reservation re-imported through a new Channex account) is landed from
 * the revision feed here, so the conversation joins the stay it belongs to;
 * the booking itself is never read by id. A booking Channex never sent (one
 * before the import's reservations) has no stay.
 */
async function threadStay(db: DbClient, env: ChannelEnv, home: HomeMapping, bookingId: string): Promise<ThreadStay | null> {
  const stay = () => queryFirst<ThreadStay>(db, `SELECT b.id, c.id AS conversation_id, b.organization_id, COALESCE(b.booked_product_id, b.product_id) AS listing_id FROM bookings b
    JOIN conversations c ON c.booking_id = b.id AND c.organization_id = b.organization_id AND c.kind = 'booking'
    WHERE b.provider = 'channex' AND b.external_booking_id = ?`, [bookingId])
  const landed = await stay()
  if (landed) return landed
  for (const revision of await pendingBookingRevisions(env, home.property_id, bookingId)) await landBookingRevision(db, env, revision)
  return stay()
}

/**
 * A channel's reservation opens its own conversation when it lands; when the
 * guest had already written before booking, that inquiry's conversation is
 * the stay's. The reservation's own conversation joins it: every message and
 * everything that names it moves to the inquiry's, after its messages, and the
 * guest it recorded becomes the inquiry's guest. Nothing is discarded.
 */
export async function joinBookingConversationQueries(db: DbClient, input: { organizationId: string; bookingId: string; from: string; into: string; now: string }): Promise<BatchQuery[]> {
  const last = await queryFirst<{ sequence: number }>(db, 'SELECT COALESCE(MAX(sequence), 0) AS sequence FROM messages WHERE conversation_id = ?', [input.into])
  if (!last) throw new Error(`Conversation ${input.into} has no messages to read`)
  const owned = "EXISTS (SELECT 1 FROM conversations owner WHERE owner.id = ? AND owner.organization_id = ? AND owner.booking_id = ? AND owner.kind = 'booking')"
  const ownedParams = [input.from, input.organizationId, input.bookingId]
  return [
    // The inquiry's messages are as read, and it has no booking of its own, or the batch fails here.
    { query: `SELECT CASE WHEN (SELECT COALESCE(MAX(sequence), 0) FROM messages WHERE conversation_id = ?) = ? AND (SELECT booking_id FROM conversations WHERE id = ?) IS NULL THEN NULL ELSE json('CHANNEL_CONVERSATION_CHANGED') END`, params: [input.into, last.sequence, input.into] },
    { query: `DELETE FROM conversation_participants WHERE conversation_id = ? AND role = 'guest'
        AND user_id = (SELECT c.user_id FROM conversations c WHERE c.id = conversation_participants.conversation_id)
        AND user_id IS NOT (SELECT c.user_id FROM conversations c WHERE c.id = ?) AND ${owned}`,
      params: [input.into, input.from, ...ownedParams] },
    { query: `UPDATE conversations SET user_id = (SELECT user_id FROM conversations WHERE id = ?),
        location_id = (SELECT location_id FROM conversations WHERE id = ?),
        last_message_at = max(last_message_at, (SELECT last_message_at FROM conversations WHERE id = ?)),
        payload_json = json_set(payload_json, '$.guest', json((SELECT json_extract(payload_json, '$.guest') FROM conversations WHERE id = ?)))
        WHERE id = ? AND organization_id = ? AND ${owned}`, params: [input.from, input.from, input.from, input.from, input.into, input.organizationId, ...ownedParams] },
    { query: `UPDATE messages SET conversation_id = ?, sequence = sequence + ? WHERE conversation_id = ? AND ${owned}`, params: [input.into, last.sequence, input.from, ...ownedParams] },
    { query: `INSERT INTO conversation_participants (conversation_id, organization_id, user_id, role, host_listing_id, last_read_message_id, archived_at, muted_at, created_at)
        SELECT ?, organization_id, user_id, role, host_listing_id, last_read_message_id, archived_at, muted_at, created_at
        FROM conversation_participants WHERE conversation_id = ? AND ${owned}
        ON CONFLICT(conversation_id,user_id) DO UPDATE SET role=excluded.role, host_listing_id=excluded.host_listing_id,
          last_read_message_id=excluded.last_read_message_id, archived_at=excluded.archived_at
        WHERE (excluded.role IS NOT NULL AND conversation_participants.role IS NULL)
          OR (excluded.role='guest' AND conversation_participants.role='member')`, params: [input.into, input.from, ...ownedParams] },
    { query: `DELETE FROM conversation_participants WHERE conversation_id = ? AND ${owned}`, params: [input.from, ...ownedParams] },
    ...['scheduled_guest_messages', 'content_reports', 'payment_checkout_holds', 'conversation_guest_invites'].map(table => ({
      query: `UPDATE ${table} SET conversation_id = ? WHERE conversation_id = ? AND ${owned}`, params: [input.into, input.from, ...ownedParams],
    })),
    { query: `UPDATE google_calendar_event_links SET request_id = ? WHERE request_id = ? AND ${owned}`, params: [input.into, input.from, ...ownedParams] },
    // The booking is the inquiry's conversation's: unlinked from its own, then linked, then its own is gone.
    { query: "UPDATE conversations SET booking_id = NULL WHERE id = ? AND organization_id = ? AND booking_id = ? AND kind = 'booking'", params: [input.from, input.organizationId, input.bookingId] },
    { query: 'UPDATE conversations SET booking_id = ? WHERE id = ? AND organization_id = ? AND booking_id IS NULL AND changes() = 1', params: [input.bookingId, input.into, input.organizationId] },
    ...reconcileGuestListingParticipants(input.organizationId, { query: 'c.id = ? AND c.booking_id = ?', params: [input.into, input.bookingId] }),
    { query: 'DELETE FROM conversations WHERE id = ? AND organization_id = ? AND booking_id IS NULL AND NOT EXISTS (SELECT 1 FROM messages WHERE conversation_id = ?)', params: [input.from, input.organizationId, input.from] },
  ]
}

async function migratedInquiry(db: DbClient, env: ChannexEnv, home: HomeMapping, thread: ChannexMessageThread, mapped: ChannelThreadMapping | null) {
  const route = productionTransfer(env, home.property_id)
  if (!route?.channel_id || !route.property_ids.includes(home.property_id)) return null
  const inquiries = route.inquiries.filter(inquiry => inquiry.property_id === home.property_id)
  if (!mapped && !thread.otaThreadId && inquiries.length && await queryFirst(db, `SELECT 1 FROM channel_threads ct
    JOIN conversations c ON c.id = ct.conversation_id AND c.organization_id = ct.organization_id AND c.kind = 'booking'
    WHERE ct.provider = 'channex' AND ct.organization_id = ? AND ct.product_id = ?
      AND ct.external_thread_id IN (SELECT value FROM json_each(?)) AND ct.external_booking_id IS NULL AND c.booking_id IS NULL`,
  [home.organization_id, home.product_id, JSON.stringify(inquiries.map(inquiry => inquiry.source_thread_id))])) {
    fail(502, 'INVALID_PROVIDER_RESPONSE', 'The Airbnb thread ID is required while this home has inquiries awaiting transfer', 'attributes.ota_message_thread_id')
  }
  const original = inquiries.find(inquiry => inquiry.ota_thread_id === thread.otaThreadId)
  if (!original) return null
  // Cutover records these source addresses after verifying the original channel and Airbnb thread.
  if (thread.channelId !== route.channel_id) fail(502, 'INVALID_PROVIDER_RESPONSE', 'The migrated inquiry is outside its Airbnb channel', 'relationships.channel')
  if (mapped?.moved_from_thread_id === original.source_thread_id) return null
  if (mapped) fail(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The migrated inquiry already has a separate destination conversation', 'conversation_id')
  const source = await queryFirst<ChannelThreadMapping>(db, `SELECT ct.* FROM channel_threads ct
    JOIN conversations c ON c.id = ct.conversation_id AND c.organization_id = ct.organization_id AND c.kind = 'booking'
    WHERE ct.provider = 'channex' AND ct.external_thread_id = ? AND ct.organization_id = ? AND ct.product_id = ?
      AND ct.external_booking_id IS NULL AND ct.moved_from_thread_id IS NULL AND c.booking_id IS NULL`,
  [original.source_thread_id, home.organization_id, home.product_id])
  if (!source) fail(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The migrated inquiry has no unbooked source conversation on this home', 'conversation_id')
  return source
}

/** An inquiry and a stay share one immutable timeline. */
async function adoptThread(db: DbClient, env: ChannelEnv, home: HomeMapping, thread: ChannexMessageThread): Promise<ChannelThreadMapping> {

  const mapped = await queryFirst<ChannelThreadMapping>(db, "SELECT * FROM channel_threads WHERE provider = 'channex' AND external_thread_id = ?", [thread.id])
  if (mapped && (mapped.organization_id !== home.organization_id || mapped.product_id !== home.product_id)) fail(502, 'INVALID_PROVIDER_RESPONSE', 'The provider conversation belongs to another home', 'relationships.property')
  if (mapped?.external_booking_id && mapped.external_booking_id !== thread.bookingId) fail(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The provider changed an existing conversation booking association; review its timeline', 'relationships.booking')
  if (thread.bookingId && await queryFirst(db, "SELECT conversation_id FROM channel_threads WHERE provider = 'channex' AND external_booking_id = ? AND external_thread_id <> ?", [thread.bookingId, thread.id])) fail(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The booking is already associated with another provider conversation', 'relationships.booking')
  const migrated = await migratedInquiry(db, env, home, thread, mapped)
  const existing = mapped ?? migrated
  const stay = thread.bookingId === null ? null : await threadStay(db, env, home, thread.bookingId)
  if (stay && (stay.organization_id !== home.organization_id || stay.listing_id !== home.product_id)) fail(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The provider booking belongs to another home', 'relationships.booking')
  // The conversation the reservation opened when it landed joins the inquiry's, while nobody has written in it.
  // Any other timeline of the stay is its own, and two are reconciled by a person, never merged here.
  const joining = existing && stay && existing.conversation_id !== stay.conversation_id ? stay : null
  // Nobody has written in it: no one's words, only what Blawby recorded about the booking.
  if (joining && !await queryFirst(db, `SELECT 1 FROM conversations opened WHERE opened.id = ? AND opened.booking_id = ?
      AND NOT EXISTS (SELECT 1 FROM messages written WHERE written.conversation_id = opened.id AND (written.author_kind NOT IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) OR written.event_name IN ('${MIRRORED_EVENT}', '${SCHEDULED_MESSAGE_EVENT}')))
      AND NOT EXISTS (SELECT 1 FROM channel_threads WHERE conversation_id = opened.id)`, [joining.conversation_id, joining.id])) {
    fail(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The inquiry and stay already have separate conversations; reconcile them without discarding either timeline', 'conversation_id')
  }
  const requestId = existing?.conversation_id ?? stay?.conversation_id ?? crypto.randomUUID()
  const addressed = await queryFirst<ChannelThreadMapping>(db, "SELECT * FROM channel_threads WHERE conversation_id = ? AND external_thread_id <> ?", [requestId, thread.id])
  const retired = !mapped && stay?.conversation_id === requestId && addressed?.external_booking_id != null && addressed.external_booking_id !== thread.bookingId ? addressed : null
  if (addressed && !retired && addressed.external_thread_id !== migrated?.external_thread_id) fail(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The stay conversation already has another provider address', 'conversation_id')
  const now = new Date().toISOString()
  const joined = joining ? await joinBookingConversationQueries(db, { organizationId: home.organization_id, bookingId: joining.id, from: joining.conversation_id, into: requestId, now }) : []
  await executeBatch(db, [...(migrated ? [{
    query: `UPDATE channel_threads SET external_thread_id = ?, moved_from_thread_id = external_thread_id, provider_updated_at = ?, updated_at = ?
      WHERE provider = 'channex' AND external_thread_id = ? AND conversation_id = ? AND organization_id = ? AND product_id = ?
        AND external_booking_id IS NULL AND moved_from_thread_id IS NULL
        AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = channel_threads.conversation_id AND c.booking_id IS NULL AND c.location_id = ?)
        AND EXISTS (SELECT 1 FROM product_channel_mappings m JOIN product_airbnb_listings l ON l.organization_id = m.organization_id AND l.product_id = m.product_id
          WHERE m.organization_id = channel_threads.organization_id AND m.product_id = channel_threads.product_id
            AND m.provider = channel_threads.provider AND m.property_id = ? AND m.enabled = 1 AND l.channel_id = ? AND l.enabled = 1)`,
    params: [thread.id, thread.updatedAt, now, migrated.external_thread_id, requestId, home.organization_id, home.product_id, home.location_id, home.property_id, thread.channelId],
  }, {
    query: `SELECT CASE WHEN EXISTS (SELECT 1 FROM channel_threads WHERE provider = 'channex' AND external_thread_id = ?
      AND moved_from_thread_id = ? AND conversation_id = ? AND organization_id = ? AND product_id = ?) THEN NULL ELSE json('CHANNEL_CONVERSATION_CHANGED') END`,
    params: [thread.id, migrated.external_thread_id, requestId, home.organization_id, home.product_id],
  }] : []), ...joined, ...(retired ? [{
    // An Airbnb alteration to another listing moves the stay, and Channex opens the thread again on the new home.
    query: `UPDATE channel_threads SET external_thread_id = ?, external_booking_id = ?, product_id = ?, moved_from_thread_id = external_thread_id, provider_updated_at = ?, updated_at = ?
      WHERE provider = 'channex' AND external_thread_id = ? AND conversation_id = ? AND organization_id = ? AND product_id = ?
        AND EXISTS (SELECT 1 FROM bookings b JOIN conversations c ON c.booking_id = b.id AND c.organization_id = b.organization_id
          WHERE c.id = channel_threads.conversation_id AND b.provider = 'channex' AND b.external_booking_id = ? AND COALESCE(b.booked_product_id, b.product_id) = ?)`,
    params: [thread.id, thread.bookingId, home.product_id, thread.updatedAt, now, retired.external_thread_id, requestId, home.organization_id, retired.product_id, thread.bookingId, home.product_id],
  }] : []), {
    // A guest who has not booked yet is known only by the channel's title; their account comes with the booking.
    query: `INSERT INTO conversations (id, kind, organization_id, location_id, user_id, payload_json, last_message_at, created_at)
      SELECT ?, 'booking', ?, ?, NULL, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM conversations WHERE id = ?)
        AND NOT EXISTS (SELECT 1 FROM channel_threads WHERE provider = 'channex' AND external_thread_id = ?)`,
    params: [requestId, home.organization_id, home.location_id, JSON.stringify({ participant: { kind: 'channel', title: thread.title }, guest: { name: null, email: null, phone: null }, ip_hash: null, cancellation: { token_hash: null, expires_at: null, used_at: null } }), now, now, requestId, thread.id],
  }, initialConversationParticipants(requestId, home.organization_id), {
    query: `INSERT INTO channel_threads (provider, external_thread_id, organization_id, product_id, conversation_id, external_booking_id, provider_updated_at, created_at, updated_at)
      SELECT 'channex', ?, ?, ?, r.id, ?, ?, ?, ? FROM conversations r WHERE r.id = ? AND r.organization_id = ? AND r.kind = 'booking'
        AND (CASE WHEN r.booking_id IS NULL THEN r.location_id = ?
          ELSE EXISTS (SELECT 1 FROM bookings b WHERE b.id = r.booking_id AND b.organization_id = r.organization_id AND COALESCE(b.booked_product_id, b.product_id) = ?) END)
      ON CONFLICT (provider, external_thread_id) DO UPDATE SET external_booking_id = excluded.external_booking_id,
        provider_updated_at = excluded.provider_updated_at, updated_at = excluded.updated_at
      WHERE channel_threads.organization_id = excluded.organization_id AND channel_threads.product_id = excluded.product_id
        AND channel_threads.conversation_id = excluded.conversation_id`,
    params: [thread.id, home.organization_id, home.product_id, thread.bookingId, thread.updatedAt, now, now, requestId, home.organization_id, home.location_id, home.product_id],
  }, {
    // The channel's title is its conversation's participant, added to the stay's own conversation as it is adopted.
    query: `UPDATE conversations SET payload_json = json_set(payload_json, '$.participant', json_object('kind', 'channel', 'title', ?))
      WHERE id = ? AND organization_id = ? AND (json_type(payload_json, '$.participant') IS NULL OR json_extract(payload_json, '$.participant.kind') = 'channel')
        AND EXISTS (SELECT 1 FROM channel_threads WHERE provider = 'channex' AND external_thread_id = ? AND conversation_id = conversations.id)`,
    params: [thread.title, requestId, home.organization_id, thread.id],
  }, initialListingParticipants(home.organization_id, requestId)], { operation: 'Adopt channel guest conversation' })
  const saved = await queryFirst<ChannelThreadMapping>(db, "SELECT * FROM channel_threads WHERE provider = 'channex' AND external_thread_id = ?", [thread.id])
  if (!saved || saved.organization_id !== home.organization_id || saved.product_id !== home.product_id) fail(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The channel conversation could not be associated atomically', 'conversation_id')
  if (stay) {
    const linked = await queryFirst<{ id: string }>(db, "SELECT id FROM conversations WHERE booking_id = ? AND kind = 'booking'", [stay.id])
    if (linked?.id !== saved.conversation_id) fail(409, 'CHANNEL_THREAD_ASSOCIATION_CONFLICT', 'The stay conversation changed during association', 'conversation_id')
  }
  return saved
}

async function mirrorMessage(db: DbClient, env: ChannelEnv, mapping: ChannelThreadMapping, message: ChannexMessage): Promise<boolean> {
  if (message.threadId !== mapping.external_thread_id) fail(502, 'INVALID_PROVIDER_RESPONSE', 'The message belongs to another conversation', 'relationships.message_thread')
  const alreadySent = async () => {
    const delivery = await getDeliveryByProviderMessageId(db, 'channex', message.id)
    if (!delivery) return false
    const owner = delivery.message_id ? await getMessage(db, delivery.message_id) : null
    if (owner?.conversation_id !== mapping.conversation_id) fail(409, 'CHANNEL_MESSAGE_ID_CONFLICT', 'The provider message is recorded in another conversation', 'message.id')
    if (message.sender !== 'property') fail(409, 'CHANNEL_MESSAGE_ID_CONFLICT', 'The provider assigned an outbound reply ID to a different sender', 'message.sender')
    return true
  }
  if (await alreadySent()) return false
  const authorKind = message.sender === 'guest' ? 'guest' : message.sender === 'property' ? 'member' : PLATFORM_MESSAGE_AUTHOR_KIND
  // A moved conversation's new thread delivers its Airbnb history again under
  // new ids: the same sender, Airbnb timestamp, text and attachment count is a
  // message the conversation already has, and a host message with the text of a
  // reply Blawby sent minutes either side of Airbnb's time is that reply.
  const replayed = mapping.moved_from_thread_id === null || await findMessageByDedupeKey(db, `channex-message:${message.id}`) ? null
    : await queryFirst<{ id: string }>(db, `SELECT id FROM messages WHERE conversation_id = ? AND body IS ? AND ((event_name = '${MIRRORED_EVENT}' AND author_kind = ?
        AND json_extract(payload_json, '$.provider_inserted_at') = ? AND json_array_length(payload_json, '$.attachments') = ?)
        OR (? = 'member' AND event_name IN ('${MEMBER_REPLY_EVENT}', '${SCHEDULED_MESSAGE_EVENT}') AND abs(julianday(occurred_at) - julianday(?)) * 86400 <= 300))
      ORDER BY sequence LIMIT 1`,
    [mapping.conversation_id, message.text, authorKind, message.insertedAt, message.attachments.length, authorKind, message.insertedAt])
  if (replayed) {
    await mirrorMessagePhotos(db, env, mapping.organization_id, replayed.id, message.attachments)
    return false
  }
  const id = crypto.randomUUID()
  const entry = await appendMessage(db, {
    id,
    // A channel's guest and host write on Airbnb, not as a Blawby account; Airbnb Support is relayed by Blawby.
    conversationId: mapping.conversation_id, authorKind, authorUserId: null,
    channel: 'airbnb', body: message.text, eventName: MIRRORED_EVENT, dedupeKey: `channex-message:${message.id}`,
    guard: { sql: "c.organization_id = ? AND NOT EXISTS (SELECT 1 FROM guest_thread_deliveries WHERE provider = 'channex' AND provider_message_id = ?)",
      params: [mapping.organization_id, message.id] },
    // This occurrence is the local mirroring operation. Provider timestamps are
    // retained exactly as Channex sent them: zoneless UTC.
    payload: { provider_message_id: message.id, provider_inserted_at: message.insertedAt, provider_updated_at: message.updatedAt,
      attachments: message.attachments, ...(message.meta === undefined ? {} : { meta: message.meta }) },
  }, authorKind === 'member' ? [resolveScheduledDeliveryFailure({ query: 'SELECT id FROM messages WHERE dedupe_key = ?', params: [`channex-message:${message.id}`] }, new Date().toISOString())] : []).catch(async (error: unknown) => {
    // Channex moves a message's updated_at after it lands, so its id, not its payload, says it is mirrored.
    if (error instanceof MessageDedupeConflictError) {
      const mirrored = await findMessageByDedupeKey(db, `channex-message:${message.id}`)
      if (mirrored?.conversation_id !== mapping.conversation_id) fail(409, 'CHANNEL_MESSAGE_ID_CONFLICT', 'The provider message is recorded in another conversation', 'message.id')
      return mirrored
    }
    if (await alreadySent()) return null
    throw error
  })
  if (entry) await mirrorMessagePhotos(db, env, mapping.organization_id, entry.id, message.attachments).catch(async (error: unknown) => {
    if (!await alreadySent()) throw error
  })
  // Recorded now, not on an earlier webhook.
  return entry?.id === id && authorKind === 'member'
}

/**
 * A channel's photos (Airbnb's, Instagram's, Messenger's), kept as our own
 * media on the message they arrived with, so the conversation draws them inline
 * and its gallery reads them. A Channex attachment link answers with a redirect
 * to a signed download; Meta's is a CDN link that expires. The file is read
 * once, when the message lands, and a message mirrored again finds its photos
 * already placed. A file that is not a photo, or whose link is gone, is not kept.
 */
const CHANNEX_GONE_STATUSES = new Set([404, 410])

export async function mirrorMessagePhotos(db: DbClient, env: ChannelEnv, organizationId: string, entryId: string, links: string[], gone: ReadonlySet<number> = CHANNEX_GONE_STATUSES): Promise<void> {
  if (!links.length || await hasMessagePhotos(db, entryId)) return
  const files: MessagePhoto[] = []
  for (const link of links) {
    const response = await fetch(link)
    // A link that is gone keeps no file, and the message says it has a file that can't be shown. Any other failure fails the message.
    if (gone.has(response.status)) {
      await response.body?.cancel()
      continue
    }
    if (!response.ok) fail(502, 'CHANNEL_ATTACHMENT_UNAVAILABLE', `The channel answered ${response.status} for a message attachment`, 'attachments')
    // A file larger than a message photo is not kept, so it is never read past that size.
    const bytes = await boundedBody(response, MAX_IMAGE_BYTES)
    if (bytes) files.push({ filename: new URL(link).pathname.split('/').pop()!, bytes })
  }
  await attachGuestPhotos(db, env, organizationId, entryId, sortGuestFiles(files).photos)
}

/** The response's body, or null once it is larger than `limit`, read no further than that. */
async function boundedBody(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel()
    return null
  }
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body?.getReader()
  for (let chunk = reader ? await reader.read() : { done: true as const, value: undefined }; !chunk.done; chunk = await reader!.read()) {
    total += chunk.value.byteLength
    if (total > limit) {
      await reader!.cancel()
      return null
    }
    chunks.push(chunk.value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

// Reimporting the same Airbnb reservation can leave its open conversation on
// the original Channex property. Never adopt a new thread by reservation code.
// Only reuse an existing address if the live booking proves the exact Airbnb
// conversation and listing on the same host account.
async function reimportedThread(db: DbClient, env: ChannexEnv, home: HomeMapping, thread: ChannexMessageThread) {
  if (!thread.bookingId || !thread.channelId || !thread.otaThreadId) return null
  const rows = await queryAll<ChannelThreadMapping & {
    current_booking_id: string; channel_booking_id: string; starts_at: string; ends_at: string; timezone: string; property_id: string; listing_id: string
  }>(db, `SELECT ct.*, b.external_booking_id AS current_booking_id, b.channel_booking_id, b.starts_at, b.ends_at, b.timezone, m.property_id, l.listing_id
    FROM channel_threads ct
    JOIN conversations c ON c.id = ct.conversation_id AND c.organization_id = ct.organization_id AND c.kind = 'booking'
    JOIN bookings b ON b.id = c.booking_id AND b.organization_id = ct.organization_id AND b.provider = ct.provider
      AND COALESCE(b.booked_product_id, b.product_id) = ct.product_id AND b.channel = 'airbnb' AND b.status = 'confirmed'
    JOIN product_channel_mappings m ON m.product_id = ct.product_id AND m.organization_id = ct.organization_id AND m.provider = ct.provider AND m.enabled = 1
    JOIN product_airbnb_listings l ON l.product_id = ct.product_id AND l.organization_id = ct.organization_id AND l.enabled = 1 AND l.channel_id = ?
    WHERE ct.provider = 'channex' AND ct.organization_id = ? AND ct.external_thread_id = ? AND ct.external_booking_id = ?
      AND b.external_booking_id <> ct.external_booking_id AND m.property_id <> ?`,
  [thread.channelId, home.organization_id, thread.id, thread.bookingId, thread.propertyId])
  const row = rows[0]
  if (rows.length !== 1 || !row?.channel_booking_id) return null
  const account = channexAccount(env, row.property_id)
  if (account.CHANNEX_BASE_URL !== channexAccount(env, thread.propertyId).CHANNEX_BASE_URL
    || account.CHANNEX_BASE_URL !== channexAccount(env, thread.channelId).CHANNEX_BASE_URL) return null
  const arrival = bookingDay(row.starts_at, row.timezone)
  const bookings = await channexList(account, '/bookings', 'booking', {
    'filter[property_id]': row.property_id, 'filter[arrival_date][gte]': arrival, 'filter[arrival_date][lte]': arrival,
  })
  const booking = bookings.find(b => b.id === row.current_booking_id)?.attributes
  if (!booking || booking.property_id !== row.property_id || booking.channel_id !== thread.channelId
    || booking.ota_reservation_code !== row.channel_booking_id || booking.ota_name !== 'AirBNB'
    || (booking.status !== 'new' && booking.status !== 'modified') || booking.arrival_date !== arrival
    || booking.departure_date !== bookingDay(row.ends_at, row.timezone)) return null
  const meta = booking.meta as { thread_id?: unknown; listing_id?: unknown } | null
  return meta?.thread_id === thread.otaThreadId && meta.listing_id === row.listing_id ? row : null
}

type ThreadOutcome = { status: 'ignored_disconnected' } | { status: 'moved'; conversation_id: string }
type ThreadAddress = { mapping: ChannelThreadMapping; original?: Awaited<ReturnType<typeof reimportedThread>> }

/** The connected home a webhook's property names, or what became of a thread Blawby no longer reads there. */
async function threadHome(db: DbClient, env: ChannelEnv, propertyId: string, threadId: string): Promise<HomeMapping | ThreadOutcome> {
  const home = await homeMapping(db, propertyId)
  if (!home || home.enabled !== 1) {
    if (env.CHANNEX_PRODUCTION_ROUTE !== undefined) fail(503, 'CHANNEL_PROPERTY_NOT_READY', 'The message property is awaiting account transfer', 'property_id')
    return { status: 'ignored_disconnected' }
  }
  // The thread its conversation left when Airbnb moved the reservation to another listing: the conversation goes on at its new address.
  const moved = await queryFirst<{ conversation_id: string }>(db, "SELECT conversation_id FROM channel_threads WHERE provider = 'channex' AND moved_from_thread_id = ?", [threadId])
  return moved ? { status: 'moved', conversation_id: moved.conversation_id } : home
}

/**
 * Channex's thread, read and adopted as its conversation: its title, channel
 * and Airbnb thread are not in any webhook. `bookingId` is the booking an
 * assignment event names, which is the thread's booking from then on.
 */
async function adoptProviderThread(db: DbClient, env: ChannelEnv, home: HomeMapping, threadId: string, bookingId?: string): Promise<ThreadAddress> {
  const read = await getChannexThread(channexAccount(env, home.property_id), threadId)
  if (read.propertyId !== home.property_id) fail(502, 'INVALID_PROVIDER_RESPONSE', 'The provider conversation is outside its local property mapping', 'relationships.property')
  const thread = bookingId === undefined ? read : { ...read, bookingId }
  const original = thread.channelId !== null && !await queryFirst(db, 'SELECT 1 FROM product_airbnb_listings WHERE organization_id = ? AND product_id = ? AND channel_id = ? AND enabled = 1', [home.organization_id, home.product_id, thread.channelId])
    ? await reimportedThread(db, env, home, thread) : undefined
  if (original === null) fail(502, 'INVALID_PROVIDER_RESPONSE', 'The provider conversation is outside its local property mapping', 'relationships.property')
  return { mapping: original ?? await adoptThread(db, env, home, thread), original }
}

/** The conversation a thread already has on this home, or none yet. */
async function knownThread(db: DbClient, home: HomeMapping, threadId: string): Promise<ThreadAddress | null> {
  const mapped = await queryFirst<ChannelThreadMapping>(db, "SELECT * FROM channel_threads WHERE provider = 'channex' AND external_thread_id = ?", [threadId])
  return mapped && mapped.organization_id === home.organization_id && mapped.product_id === home.product_id ? { mapping: mapped } : null
}

/**
 * Every message of a thread, in Channex's order: a thread is read whole once,
 * when Blawby first adopts it, since its earlier messages (written before the
 * home was connected, or replayed when Airbnb moved the reservation to another
 * listing) arrive as no event of their own. Returns whether the host wrote.
 */
async function mirrorHistory(db: DbClient, env: ChannelEnv, propertyId: string, threadId: string, mapping: ChannelThreadMapping): Promise<{ hostWrote: boolean; messages: number; ids: string[] }> {
  const messages = await listChannexMessages(channexAccount(env, propertyId), threadId)
  // The provider query explicitly asks for ascending order. Keep its order; do not invent an absolute
  // ordering by converting offset-free timestamps through the server's timezone.
  // The host's own message on Airbnb closes a failed automatic message's task and the welcome Today suggests.
  let hostWrote = false
  for (const message of messages) hostWrote = await mirrorMessage(db, env, mapping, message) || hostWrote
  return { hostWrote, messages: messages.length, ids: messages.map(message => message.id) }
}

/** An open conversation learns of what landed; a booked one is the stay's, so its scheduled messages follow it. */
async function settleThread(db: DbClient, env: ChannelEnv, { mapping, original }: ThreadAddress, hostWrote: boolean) {
  await publishConversationEvent(env, db, { conversationId: mapping.conversation_id, type: 'MESSAGE_CREATE', chat: !hostWrote || undefined })
  const stay = mapping.external_booking_id === null ? null : await queryFirst<{ id: string; version: number; product_id: string; location_id: string }>(db,
    `SELECT b.id, b.version, b.product_id, b.location_id FROM bookings b JOIN conversations c ON c.booking_id = b.id AND c.organization_id = b.organization_id
      WHERE b.provider = 'channex' AND b.external_booking_id = ? AND b.organization_id = ? AND COALESCE(b.booked_product_id, b.product_id) = ? AND c.id = ?`,
    [original?.current_booking_id ?? mapping.external_booking_id, mapping.organization_id, mapping.product_id, mapping.conversation_id])
  if (stay) {
    await planSourceMessages(db, mapping.organization_id, stay.id)
    await publishStayInvalidation(env, { type: 'stay.changed', organization_id: mapping.organization_id, location_id: stay.location_id, product_id: stay.product_id, booking_id: stay.id }, { version: stay.version })
  }
}

/** A thread's whole history: how a connected home's conversations are imported, and how a stay's is brought in when it has none. */
export async function mirrorChannexThread(db: DbClient, env: ChannelEnv, threadId: string, expectedPropertyId: string): Promise<{ status: 'mirrored'; conversation_id: string; messages: number } | ThreadOutcome> {
  const home = await threadHome(db, env, expectedPropertyId, threadId)
  if ('status' in home) return home
  const address = await adoptProviderThread(db, env, home, threadId)
  const { hostWrote, messages } = await mirrorHistory(db, env, expectedPropertyId, threadId, address.mapping)
  await settleThread(db, env, address, hostWrote)
  return { status: 'mirrored', conversation_id: address.mapping.conversation_id, messages }
}

/**
 * Channex's messaging webhooks, each applied from what its payload says.
 *
 * `message` is one new message (docs.channex.io Webhook Collection: "new chat
 * message from a guest"), read by its id for the time and attachment links the
 * payload leaves out, and mirrored alone; a thread Blawby has not adopted yet
 * is read whole. `message_thread_booking_assigned`
 * names the booking a thread now belongs to. `inquiry` carries the inquiry's
 * dates, party and Airbnb's reply deadline in `booking_details`, and is
 * alerted beside the guest message it came with. A redelivered event finds the
 * same entry, whose alert receipts send nothing twice.
 */
export async function mirrorChannexMessageEvent(db: DbClient, env: ChannelEnv, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'INVALID_WEBHOOK', 'The webhook body must be an object', 'body')
  const body = value as Record<string, unknown>
  if (body.event !== 'message' && body.event !== 'message_thread_booking_assigned' && body.event !== 'inquiry') fail(400, 'INVALID_WEBHOOK', 'The webhook is not a messaging event', 'event')
  const required = (value: unknown, field: string): string => {
    if (typeof value !== 'string' || !value.trim()) fail(400, 'INVALID_WEBHOOK', `The webhook needs ${field}`, field)
    return value
  }
  const propertyId = required(body.property_id, 'property_id')
  if (!body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) fail(400, 'INVALID_WEBHOOK', 'The webhook needs a payload object', 'payload')
  const payload = body.payload as Record<string, unknown>
  const threadId = required(payload.message_thread_id, 'payload.message_thread_id')
  if (body.event !== 'message_thread_booking_assigned' && required(payload.property_id, 'payload.property_id') !== propertyId) fail(400, 'INVALID_WEBHOOK', 'Webhook property IDs disagree', 'payload.property_id')
  const home = await threadHome(db, env, propertyId, threadId)
  if ('status' in home) return home
  const known = await knownThread(db, home, threadId)
  if (body.event === 'message_thread_booking_assigned') {
    const address = await adoptProviderThread(db, env, home, threadId, required(payload.booking_id, 'payload.booking_id'))
    const history = known ? { hostWrote: false, messages: 0 } : await mirrorHistory(db, env, propertyId, threadId, address.mapping)
    await settleThread(db, env, address, history.hostWrote)
    return { status: 'mirrored' as const, conversation_id: address.mapping.conversation_id, messages: history.messages }
  }
  const address = known ?? await adoptProviderThread(db, env, home, threadId)
  // A thread first seen here is read whole; its webhook's own message is among them.
  const history = known ? null : await mirrorHistory(db, env, propertyId, threadId, address.mapping)
  const conversationId = address.mapping.conversation_id
  if (body.event === 'inquiry') {
    if (history) await settleThread(db, env, address, history.hostWrote)
    const inquiry = airbnbInquiry({ id: required(payload.live_feed_event_id, 'payload.live_feed_event_id'), type: 'live_feed_event', attributes: { event: 'inquiry', property_id: propertyId, payload }, relationships: undefined })
    // Channex raises a new inquiry event each time the conversation moves (the
    // host's reply raised one a second time), so an inquiry is one per
    // conversation and dates: a later event for the same dates is the same
    // inquiry, recorded on the conversation and alerted once. It is what the
    // guest asked for, not a message.
    const asked = await queryFirst<{ inquiry: string | null }>(db, "SELECT json_extract(payload_json, '$.inquiry') AS inquiry FROM conversations WHERE id = ?", [conversationId])
    if (!asked) fail(500, 'CHANNEL_THREAD_MISSING', 'The mirrored conversation could not be read', 'conversation_id')
    const recorded = asked.inquiry ? JSON.parse(asked.inquiry) as { live_feed_event_id: string; check_in_date: string; check_out_date: string } : null
    const sameDates = recorded?.check_in_date === inquiry.checkInDate && recorded.check_out_date === inquiry.checkOutDate
    // The same event redelivered finds its own record and its alert, whose receipts send nothing twice.
    if (sameDates && recorded.live_feed_event_id !== inquiry.id) return { status: 'mirrored' as const, conversation_id: conversationId, messages: 0 }
    // The alert is the guest's message the inquiry came with, which Channex sends first as its own message event.
    const message = await queryFirst<{ id: string }>(db, "SELECT id FROM messages WHERE conversation_id = ? AND author_kind = 'guest' ORDER BY sequence DESC LIMIT 1", [conversationId])
    if (!message) fail(503, 'CHANNEL_MESSAGE_NOT_READY', 'The inquiry has no guest message yet', 'payload.live_feed_event_id')
    if (!sameDates) {
      await executeBatch(db, [{
        query: "UPDATE conversations SET payload_json = json_set(payload_json, '$.inquiry', json(?)) WHERE id = ? AND kind = 'booking'",
        params: [JSON.stringify({ live_feed_event_id: inquiry.id, check_in_date: inquiry.checkInDate, check_out_date: inquiry.checkOutDate, nights: inquiry.nights,
          adults: inquiry.adults, children: inquiry.children, infants: inquiry.infants, pets: inquiry.pets, respond_by: inquiry.respondBy }), conversationId],
      }], { operation: 'Record channel inquiry' })
    }
    await notifyAirbnbInquiry(env, db, { threadId: conversationId, messageId: message.id, inquiry })
    return { status: 'mirrored' as const, conversation_id: conversationId, messages: 0 }
  }
  const messageId = required(payload.id, 'payload.id')
  // A thread Channex lists before it lists the webhook's own message answers 503, so the event comes back.
  if (history && !history.ids.includes(messageId)) fail(503, 'CHANNEL_MESSAGE_NOT_READY', 'The provider conversation does not yet contain the webhook message', 'payload.id')
  const hostWrote = history ? history.hostWrote : await mirrorMessage(db, env, address.mapping, await getChannexMessage(channexAccount(env, propertyId), threadId, messageId))
  await settleThread(db, env, address, hostWrote)
  const mirrored = { status: 'mirrored' as const, conversation_id: conversationId, messages: history?.messages ?? 1 }
  // A moved conversation's history redelivered under new ids records no entry: there is nothing new to tell.
  const entry = await findMessageByDedupeKey(db, `channex-message:${messageId}`)
  // The guest's and Airbnb Support's messages alert the owners; the host's own Airbnb messages do not.
  if (!entry || (entry.author_kind !== 'guest' && !isAirbnbSupportMessage(entry)) || entry.conversation_id !== conversationId) return mirrored
  // An inquiry opens with the guest's message, and Channex raises the inquiry
  // event just after it (every unbooked conversation with a guest message in
  // production has one, recorded after that message). The inquiry's alert
  // carries the message, so its opening message is told once, there.
  // A message of photos alone is not carried by the inquiry's alert, so it keeps its own.
  if (entry.author_kind === 'guest' && entry.body?.trim() && await queryFirst(db, `SELECT 1 FROM channel_threads ct WHERE ct.conversation_id = ? AND ct.external_booking_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM messages e WHERE e.conversation_id = ct.conversation_id AND e.author_kind = 'guest' AND e.sequence < ?)`,
    [entry.conversation_id, entry.sequence])) return mirrored
  const request = await getGuestRequest(db, conversationId)
  if (!request) fail(500, 'CHANNEL_THREAD_MISSING', 'The mirrored conversation could not be read', 'conversation_id')
  const summary = await requestSummary(db, request)
  const attachments = (parseMessagePayload(entry).attachments as unknown[] | undefined)?.length ?? 0
  // A message with neither words nor a file says nothing to alert about.
  if (!entry.body?.trim() && !attachments) return mirrored
  await notifyGuestThreadReply(env, db, {
    organizationId: request.organization_id, locationId: request.location_id,
    threadId: request.id, messageId: entry.id, entry, submissionType: 'stay', submissionId: request.id,
    participantLabel: summary.participantLabel, guestEmail: summary.guestEmail, guestPhone: summary.guestPhone,
    inboundChannel: 'airbnb',
  })
  return mirrored
}

export async function backfillChannexMessages(db: DbClient, env: ChannelEnv, propertyId: string, organizationId: string): Promise<{ threads: number }> {
  const home = await homeMapping(db, propertyId)
  if (!home || home.organization_id !== organizationId || home.enabled !== 1) fail(409, 'CHANNEL_PROPERTY_NOT_READY', 'Connect this home before importing conversations', 'property_id')
  const threads = await listChannexThreads(channexAccount(env, propertyId), propertyId)
  for (const thread of threads) await mirrorChannexThread(db, env, thread.id, propertyId)
  return { threads: threads.length }
}

/** Channel replies use the same canonical ledger, photo owner and delivery receipts as every inbox reply. */
export type ChannelReplyOutcome = { ok: true; message: MessageRow } | {
  ok: false; status: 409 | 502; code: 'CHANNEL_REPLY_FAILED'; field: 'delivery.status'; message: string
  mutation_applied: true; operation_completed: false; request_id: string; retry_with_same_idempotency_key: true
  provider_error?: ChannexError['data']
}

export async function replyThroughChannex(db: DbClient, env: ChannexEnv & UploadResolvedMediaInput['env'] & { MEDIA_BUCKET?: R2Bucket }, input: {
  mapping: ChannelThreadMapping & { property_id: string | null }; body: string; guard: ConversationGuard
  /** Register a new send only after Channex validates the conversation mapping. */
  commit: () => Promise<MessageRow>
  receipt: GuestThreadDeliveryRow | null
  deliveryId: string
  photoCount: number
}): Promise<ChannelReplyOutcome> {
  const { deliveryId } = input
  if (input.receipt && isDeliverySent(input.receipt)) {
    const entry = await input.commit()
    if (!input.receipt.provider_message_id?.trim()) fail(500, 'CHANNEL_RECEIPT_INVALID', 'A successful channel reply has no provider message ID', 'delivery.provider_message_id')
    return { ok: true, message: entry }
  }
  // Whether the home may still be written to is the caller's (guestReplyDestination);
  // proven accepted replays above remain safe even after it is disconnected.
  if (!input.mapping.property_id) fail(409, 'CHANNEL_PROPERTY_NOT_READY', 'Connect this home before replying', 'property_id')
  const account = channexAccount(env, input.mapping.property_id)
  const current = await getChannexThread(account, input.mapping.external_thread_id)
  const home = await homeMapping(db, current.propertyId)
  if (!home || home.organization_id !== input.mapping.organization_id) fail(502, 'INVALID_PROVIDER_RESPONSE', 'The provider conversation is outside its local property mapping', 'relationships.property')
  if (current.propertyId !== input.mapping.property_id || home.product_id !== input.mapping.product_id) {
    const original = await reimportedThread(db, env, home, current)
    if (!original || original.conversation_id !== input.mapping.conversation_id || original.product_id !== input.mapping.product_id
      || original.property_id !== input.mapping.property_id || original.external_booking_id !== input.mapping.external_booking_id) {
      fail(502, 'INVALID_PROVIDER_RESPONSE', 'The provider conversation is outside its local property mapping', 'relationships.property')
    }
  } else if (current.channelId !== null && !await queryFirst(db, 'SELECT 1 FROM product_airbnb_listings WHERE organization_id = ? AND product_id = ? AND channel_id = ? AND enabled = 1', [home.organization_id, home.product_id, current.channelId])) {
    fail(502, 'INVALID_PROVIDER_RESPONSE', 'The provider conversation is outside its local property mapping', 'relationships.property')
  }
  const entry = await input.commit()
  const receipt = input.receipt ?? await getDeliveryById(db, deliveryId)
  if (!receipt || receipt.message_id !== entry.id) fail(500, 'CHANNEL_RECEIPT_INVALID', 'The reply has no matching delivery receipt', 'delivery')
  if (isDeliverySent(receipt)) {
    if (!receipt.provider_message_id?.trim()) fail(500, 'CHANNEL_RECEIPT_INVALID', 'A successful channel reply has no provider message ID', 'delivery.provider_message_id')
    return { ok: true, message: entry }
  }
  let photo: ReturnType<typeof assertMessagePhotos>[number] | undefined
  if (input.photoCount) {
    const placed = await queryAll<{ asset_id: string }>(db, "SELECT mp.asset_id FROM media_placements mp JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id AND ma.status = 'active' WHERE mp.organization_id = ? AND mp.owner_type = 'message' AND mp.owner_id = ? AND mp.slot = 'attachments' AND mp.status = 'active'", [input.mapping.organization_id, entry.id])
    if (placed.length !== 1) fail(409, 'CHANNEL_REPLY_PHOTO_UNAVAILABLE', 'The saved reply needs its original active photo before it can be sent', 'photos')
    const asset = await getMediaAsset(db, placed[0]!.asset_id, input.mapping.organization_id)
    if (!asset || asset.status !== 'active' || asset.kind !== 'image' || !asset.file_name) {
      fail(409, 'CHANNEL_REPLY_PHOTO_UNAVAILABLE', 'The saved reply photo has no readable original file', 'photos')
    }
    let bytes: Uint8Array<ArrayBuffer>
    if (asset.provider === 'cloudflare_r2' && asset.r2_key) {
      // A message photo is private: its file is in the private bucket.
      const stored = await getPrivateR2Object(env, asset.r2_key)
      if (!stored || stored.size !== asset.file_size || stored.size > MAX_IMAGE_BYTES) fail(409, 'CHANNEL_REPLY_PHOTO_UNAVAILABLE', 'The saved reply photo file is missing or invalid', 'photos')
      bytes = new Uint8Array(await stored.arrayBuffer())
    } else if (asset.provider === 'cloudflare_images' && asset.cloudflare_image_id) {
      const stored = await downloadImageBuffer(env, asset.cloudflare_image_id)
      if (!stored) fail(409, 'CHANNEL_REPLY_PHOTO_UNAVAILABLE', 'The saved reply photo file is missing or invalid', 'photos')
      bytes = stored
    } else fail(409, 'CHANNEL_REPLY_PHOTO_UNAVAILABLE', 'The saved reply photo has no readable stored file', 'photos')
    if (!isMessagePhoto(bytes)) fail(409, 'CHANNEL_REPLY_PHOTO_UNAVAILABLE', 'The saved reply file is not a valid message photo', 'photos')
    photo = assertMessagePhotos([{ filename: asset.file_name, bytes }])[0]!
    if (asset.provider === 'cloudflare_r2' && photo.contentType !== asset.mime_type) fail(409, 'CHANNEL_REPLY_PHOTO_UNAVAILABLE', 'The saved reply photo type differs from its recorded file', 'photos')
  }
  // One send at a time per reply: a pending or failed reply is claimed; one already being sent is not.
  const claim = await execute(db, `UPDATE guest_thread_deliveries SET status = 'sending', error = NULL, updated_at = ?
    WHERE id = ? AND status IN ('pending', 'failed')
      AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = ? AND (${input.guard.sql}))`,
  [new Date().toISOString(), deliveryId, input.mapping.conversation_id, ...input.guard.params])
  if (claim.meta.changes !== 1) {
    await assertMessageWriteAccess(db, input.mapping.conversation_id, input.guard)
    return { ok: false, status: 409, code: 'CHANNEL_REPLY_FAILED', field: 'delivery.status', message: 'This reply is already being sent.',
      mutation_applied: true, operation_completed: false, request_id: input.mapping.conversation_id, retry_with_same_idempotency_key: true }
  }
  // Store acceptance and remove any copy that arrived before the provider replied
  // in one batch. Future webhooks see the same receipt at their write boundary.
  let message: ChannexMessage
  try {
    message = await sendChannexMessage(account, input.mapping.external_thread_id, input.body, photo)
  } catch (error) {
    await recordDeliveryOutcome(db, { deliveryId, status: 'failed', error: error instanceof Error ? error.message : String(error) })
    return { ok: false, status: 502, code: 'CHANNEL_REPLY_FAILED', field: 'delivery.status', message: 'This reply was not sent. You can retry the same reply.',
      mutation_applied: true, operation_completed: false, request_id: input.mapping.conversation_id, retry_with_same_idempotency_key: true,
      ...(error instanceof ChannexError ? { provider_error: error.data } : {}) }
  }
  const echo = `channex-message:${message.id}`
  const echoed = "SELECT id FROM messages WHERE dedupe_key = ? AND conversation_id = ? AND author_kind = 'member' AND event_name = ?"
  const echoParams = [echo, input.mapping.conversation_id, MIRRORED_EVENT]
  await recordDeliveryOutcome(db, { deliveryId, status: 'accepted', providerMessageId: message.id }, [
    { query: `UPDATE conversation_participants SET last_read_message_id = ? WHERE conversation_id = ? AND last_read_message_id IN (${echoed})`,
      params: [entry.id, input.mapping.conversation_id, ...echoParams] },
    { query: `DELETE FROM media_placements WHERE organization_id = ? AND owner_type = 'message' AND owner_id IN (${echoed})`,
      params: [input.mapping.organization_id, ...echoParams] },
    { query: `DELETE FROM messages WHERE id IN (${echoed})`, params: echoParams },
  ])
  return { ok: true, message: entry }
}

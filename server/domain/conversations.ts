import { platformText } from '~/shared/platform-locales'
import { HTTPError } from 'nitro'
import { AGREEMENT_EVENTS } from '~/shared/agreements'
import { bound, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import type { MessagePhotoInput } from './guest-threads/attachments'
import type { UploadResolvedMediaInput } from '~/server/utils/media-upload'
import type { GuestThreadDeliveryChannel, GuestThreadDeliveryProvider, GuestThreadDeliveryPurpose } from './guest-threads/types'
import type { MemberAccessPrincipal } from '~/server/utils/member-access'
import { HELP_FORM_SOURCE, PLATFORM_MESSAGE_AUTHOR_KIND, type PLATFORM_MESSAGE_AUTHOR_KINDS, PLATFORM_MESSAGE_AUTHOR_KINDS_SQL, isPlatformMessageAuthor, type ConversationParticipant } from '~/shared/messages-contract'
import { PUBLISHED_PROFILE_SQL } from '~/shared/member-scheduling'
import { bookingAssignedMemberSql } from '~/server/utils/provider-allocation'
import { listingGrantJoin } from '~/server/domain/listing-access'
import { assignedOperationsRoles, roleMatchesSql, workspaceGuestMessagingRoles } from '~/utils/organization-access'

/**
 * Conversations, as Slack and Discord have them: a
 * guest's with the business (`contact`, `booking`), everyone booked into one
 * class or experience date with its hosts (`session`), or the team's own (`team`),
 * each person's read position and archive (`conversation_participants`), and
 * the messages, written by people or by Blawby (`messages`).
 *
 * This module is the one writer of a message (`messageQueries`,
 * `appendMessage`), the one statement of unread (`unreadSql`), the one place
 * a read position or an archive moves, and the one statement of who sees a
 * conversation (`conversationAccessSql`).
 */

export type ConversationKind = 'contact' | 'booking' | 'team' | 'session'
export type MessageAuthorKind = 'guest' | 'member' | typeof PLATFORM_MESSAGE_AUTHOR_KINDS[number]
export type MessageChannel = 'web' | 'email' | 'whatsapp' | 'airbnb' | 'instagram' | 'facebook'

/** `name` is null for a guest with no account, who is named as the conversation names its guest. */
export type ConversationParticipantRow = Omit<ConversationParticipant, 'can_remove' | 'invitation_id' | 'name'> & { name: string | null; invitation_id: string | null }

/**
 * A session's guests: everyone seated as a guest on the conversation of a
 * booking confirmed into the session (its booker and their accepted
 * co-travelers), as Airbnb seats each guest booked into an experience date. A
 * cancelled or moved booking's guests are no longer in it. `booked` is that
 * booking's conversation and `booked_seat` the guest's seat there.
 */
function sessionGuestSeatsFrom(conversation: string): string {
  return `bookings session_booking
    JOIN conversations booked ON booked.organization_id = session_booking.organization_id AND booked.booking_id = session_booking.id AND booked.kind = 'booking'
    JOIN conversation_participants booked_seat ON booked_seat.conversation_id = booked.id AND booked_seat.organization_id = booked.organization_id AND booked_seat.role = 'guest'
    WHERE session_booking.organization_id = ${conversation}.organization_id AND session_booking.product_session_id = ${conversation}.product_session_id
      AND session_booking.status = 'confirmed'`
}

/**
 * Whether `user` (a trusted SQL expression) is a guest of the conversation:
 * seated as one on a contact or booking conversation, or a guest of a
 * session's (`sessionGuestSeatsFrom`). The one statement of a guest's place.
 */
export function guestSeatSql(conversation: string, user: string, kind?: 'booking' | 'session'): string {
  const seated = `EXISTS (SELECT 1 FROM conversation_participants guest_seat WHERE guest_seat.conversation_id = ${conversation}.id
      AND guest_seat.organization_id = ${conversation}.organization_id AND guest_seat.user_id = ${user} AND guest_seat.role = 'guest')`
  // A booking's own conversation seats its guests; the statement that already knows the kind is not given the other kinds' cases to plan.
  if (kind === 'booking') return seated
  const booked = `EXISTS (SELECT 1 FROM ${sessionGuestSeatsFrom(conversation)} AND booked_seat.user_id = ${user})`
  if (kind === 'session') return booked
  return `(CASE ${conversation}.kind
    WHEN 'team' THEN 0
    WHEN 'session' THEN ${booked}
    ELSE ${seated} END)`
}

/** Everyone who reads one conversation as its guest, by the same rule as `guestSeatSql`. */
export function conversationGuestUsersQuery(organizationId: string, conversationId: string): BatchQuery {
  return {
    query: `SELECT guest_seat.user_id FROM conversations c
        JOIN conversation_participants guest_seat ON guest_seat.conversation_id = c.id AND guest_seat.organization_id = c.organization_id AND guest_seat.role = 'guest'
        WHERE c.organization_id = ? AND c.id = ? AND c.kind IN ('contact', 'booking')
      UNION
      SELECT booked_seat.user_id FROM conversations c JOIN ${sessionGuestSeatsFrom('c')} AND c.organization_id = ? AND c.id = ? AND c.kind = 'session'`,
    params: [organizationId, conversationId, organizationId, conversationId],
  }
}

/** Only the live roster is shown. Guests never receive internal account or member IDs. */
export function conversationParticipantsSql(conversation: string, viewerRole: string, locale: string, user: string, vertical: string, product: string): string {
  const t = (key: string) => platformText(locale, key).replaceAll("'", "''")
  return `SELECT CASE WHEN ${viewerRole} = 'member' OR seat.user_id = ${user} THEN u.id END AS id,
           -- A conversation's own guest (a booking's booker, an order's buyer) is named by what they typed, whichever browser account holds the seat.
           CASE WHEN ${conversation}.kind IN ('booking', 'contact') AND seat.role = 'guest' AND seat.user_id = ${conversation}.user_id
                  THEN COALESCE(NULLIF(TRIM(json_extract(${conversation}.payload_json, '$.guest.name')), ''), u.name)
                WHEN seat.booker_name IS NOT NULL THEN seat.booker_name
                WHEN ${viewerRole} = 'guest' AND seat.role = 'member' AND ${PUBLISHED_PROFILE_SQL} THEN ms.public_name
                ELSE u.name END AS name,
           CASE WHEN ${viewerRole} = 'member' OR seat.user_id = ${user} THEN u.image
                WHEN seat.role = 'member' AND ${PUBLISHED_PROFILE_SQL} THEN ms.public_photo_url END AS image, seat.role,
           CASE WHEN ${viewerRole} = 'guest' AND ${conversation}.kind = 'booking' AND ${conversation}.user_id = ${user}
                  AND seat.role = 'guest' AND seat.user_id <> ${conversation}.user_id THEN (
             SELECT min(invite.id) FROM conversation_guest_invites invite WHERE invite.conversation_id = seat.conversation_id
               AND invite.organization_id = seat.organization_id AND invite.accepted_user_id = seat.user_id
           ) END AS invitation_id,
           CASE WHEN ${vertical} = 'service' AND seat.role = 'guest' THEN '${t('cms_metadata.stay.client')}'
             WHEN ${vertical} = 'service' AND m.id = (CASE WHEN ${conversation}.kind = 'booking'
               THEN (SELECT ${bookingAssignedMemberSql('b')} FROM bookings b WHERE b.id = ${conversation}.booking_id AND b.organization_id = seat.organization_id)
               ELSE (SELECT assigned_member_id FROM product_booking_configs WHERE organization_id = seat.organization_id AND product_id = ${product})
             END) THEN '${t('cms.booking_attorney')}'
             WHEN ${conversation}.kind = 'team' OR ${vertical} = 'service' AND seat.role = 'member' THEN '${t('cms.team')}'
             WHEN ${vertical} = 'agency' AND seat.role = 'guest' THEN '${t('vertical.agency.person').replace(/^./u, letter => letter.toUpperCase())}'
             WHEN ${vertical} = 'agency' THEN '${t('cms.team')}'
             WHEN seat.role = 'guest' AND ${conversation}.kind = 'booking' AND ${conversation}.user_id IS seat.user_id THEN '${t('cms_metadata.messages.booker')}'
             WHEN seat.role = 'guest' THEN '${t('cms.guest')}' WHEN m.role = 'owner' THEN '${t('cms_metadata.messages.host')}' WHEN m.role = 'admin' THEN '${t('cms.co_host')}' ELSE '${t('cms.team')}' END AS title
      FROM (SELECT own.conversation_id, own.organization_id, own.user_id, own.role, own.created_at, NULL AS booker_name
          FROM conversation_participants own WHERE own.organization_id = ${conversation}.organization_id AND own.conversation_id = ${conversation}.id
            AND (own.role = 'member' OR (own.role = 'guest' AND ${conversation}.kind <> 'session'))
        UNION
        -- A guest with no account of their own, as one writing through a channel: the conversation's own guest all the same.
        SELECT ${conversation}.id, ${conversation}.organization_id, NULL, 'guest', ${conversation}.created_at, NULL
          WHERE ${conversation}.user_id IS NULL AND ${conversation}.kind IN ('booking', 'contact') AND NOT ${AIRBNB_SUPPORT_CONVERSATION_SQL(conversation)}
        UNION
        -- A session's guests, each booker named as they booked.
        SELECT ${conversation}.id, ${conversation}.organization_id, booked_seat.user_id, 'guest', min(booked_seat.created_at),
          max(CASE WHEN booked_seat.user_id = booked.user_id THEN NULLIF(TRIM(json_extract(booked.payload_json, '$.guest.name')), '') END)
          FROM ${sessionGuestSeatsFrom(conversation)} AND ${conversation}.kind = 'session'
          GROUP BY booked_seat.user_id) seat
      LEFT JOIN user u ON u.id = seat.user_id
      LEFT JOIN member m ON m.organizationId = seat.organization_id AND m.userId = seat.user_id
      LEFT JOIN member_scheduling ms ON ms.organization_id = seat.organization_id AND ms.member_id = m.id
      WHERE (seat.role = 'guest' OR (seat.role = 'member' AND m.id IS NOT NULL
          AND (${conversation}.kind = 'team' OR ${guestConversationMemberSql(conversation, 'm')})))
      ORDER BY CASE WHEN seat.role = 'member' AND m.role = 'owner' THEN 0
        WHEN seat.role = 'member' AND m.role = 'admin' THEN 1
        WHEN seat.role = 'guest' AND seat.user_id IS ${conversation}.user_id THEN 2
        WHEN seat.role = 'guest' THEN 3 ELSE 4 END, seat.created_at, seat.user_id`
}

export interface MessageRow {
  id: string
  organization_id: string
  conversation_id: string
  sequence: number
  author_kind: MessageAuthorKind
  author_user_id: string | null
  channel: MessageChannel | null
  body: string | null
  event_name: string | null
  payload_json: string
  dedupe_key: string
  occurred_at: string
  created_at: string
}

export class MessageDedupeConflictError extends Error {}
export class MessageStateConflictError extends Error {}

/** A message with words, a photo or a file; Airbnb records some host actions as messages with none. */
export function messageHasContentSql(message: string): string {
  return `(NULLIF(TRIM(${message}.body), '') IS NOT NULL OR COALESCE(json_array_length(${message}.payload_json, '$.attachments'), 0) > 0 OR EXISTS (SELECT 1 FROM media_placements mp WHERE mp.owner_type = 'message' AND mp.owner_id = ${message}.id AND mp.slot = 'attachments' AND mp.status = 'active'))`
}

/** Blawby's events a guest sees in their own conversation. Staff diagnostics and disputes are the business's. */
export const GUEST_VISIBLE_EVENTS = [
  'booking.confirm', 'booking.reject', 'booking.cancel', 'order.cancelled',
  'booking_change.requested', 'booking_change.accepted', 'booking_change.declined', 'booking_change.withdrawn', 'booking_change.moved',
  'payment.payment_captured', 'payment.payment_failed', 'payment.refund_pending', 'payment.refund_succeeded', 'payment.refund_failed', 'payment.refund_canceled',
  'stay.guest_cancelled', 'stay.host_cancelled',
] as const
export const OPENING_EVENT = 'thread.opening'
export const SCHEDULED_MESSAGE_EVENT = 'thread.scheduled_message'
export const MEMBER_REPLY_EVENT = 'thread.member_reply'

/** A member's message to a booking's guest closes its failed automatic message's task and the welcome Today suggests; any other message touches neither. */
export const messageChangesToday = (conversation: Pick<ConversationRow, 'kind'>, authorKind: MessageAuthorKind | undefined) => conversation.kind === 'booking' && authorKind === 'member'
/** The record of the review invitation the business emailed its guest. */
export const REVIEW_REQUESTED_EVENT = 'review.requested'
export const MIRRORED_EVENT = 'channel.message_mirrored'
/** A contact form's own words: the guest's first message. */
export const SUBMISSION_EVENT = 'thread.submission'
/** A booking guest's note, written with the booking as their own message. */
export const GUEST_NOTE_EVENT = 'thread.guest_note'
/** Blawby's messages that are words to read, not events about the booking. */
const PLATFORM_MESSAGE_TEXT_EVENTS = new Set<string | null>([null, OPENING_EVENT, SCHEDULED_MESSAGE_EVENT, MIRRORED_EVENT])

/** An event Blawby recorded (a cancellation, a change, a payment), as opposed to words someone wrote. */
export function isEventMessage(message: Pick<MessageRow, 'author_kind' | 'event_name'>): boolean {
  return isPlatformMessageAuthor(message.author_kind) && !PLATFORM_MESSAGE_TEXT_EVENTS.has(message.event_name)
}

/**
 * The part a message's person plays in its conversation: its guest, the team,
 * or Blawby alone. An event names the person who caused it, so its role is
 * read from who that is.
 */
export function messageRole(message: Pick<MessageRow, 'author_kind' | 'author_user_id' | 'event_name'>, guestUserId: string | null): MessageAuthorKind {
  if (!isEventMessage(message)) return message.author_kind
  if (message.author_user_id === null) return PLATFORM_MESSAGE_AUTHOR_KIND
  return message.author_user_id === guestUserId ? 'guest' : 'member'
}

/** Invited travelers see chat and the booking's agreement, which they may sign. The booking account also sees its own booking and payment records. */
export function guestVisibleSql(message: string, bookingOwner: string): string {
  const guestWords = `(${message}.author_kind = 'guest' AND ${message}.channel IN ('web', 'email', 'whatsapp'))`
  return `((${guestWords} AND ${message}.event_name IS NULL)
    OR (${message}.author_kind = 'member' AND ${message}.event_name = '${MEMBER_REPLY_EVENT}')
    OR (${message}.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND ${message}.event_name = '${SCHEDULED_MESSAGE_EVENT}')
    OR (${message}.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND ${message}.event_name IN (${AGREEMENT_EVENTS.map(event => `'${event}'`).join(', ')}))
    OR (${bookingOwner} AND (${guestWords} OR (${message}.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL})
      AND ${message}.event_name IN ('${OPENING_EVENT}', ${GUEST_VISIBLE_EVENTS.map(event => `'${event}'`).join(', ')})))))`
}

/** What a guest of the conversation may read of it; a member reads all of it. `user` is used once. */
function viewerMessageVisibility(message: string, conversation: string, user = '?'): string {
  return `NOT EXISTS (SELECT 1 FROM (SELECT ${user} AS user_id) audience
    WHERE ${guestSeatSql(conversation, 'audience.user_id')}
      AND NOT COALESCE(${guestVisibleSql(message, `${conversation}.user_id = audience.user_id`)}, 0))`
}

/**
 * Unread, the one statement: the conversation `conversation` has a message
 * from someone other than the viewer that is newer than the viewer's read
 * position. An automatic post in a team conversation (a job, a reminder) counts
 * for the people it is addressed to; every other message counts for everyone who
 * can see it. A guest counts only what they can see. Every list row, the Unread filter, the
 * filter counts, the nav count, the app badge and MCP read this. A statement
 * that already knows which side of the conversation the viewer is on reads it
 * `as` that one, without asking of each message.
 */
export function unreadSql(conversation: string, viewer: string | { sql: string }, readThrough?: number | null, as?: ParticipantRole): { sql: string; params: (string | number)[] } {
  const user = typeof viewer === 'string' ? '?' : viewer.sql
  const parameters = typeof viewer === 'string' ? [viewer] : []
  const sequence = readThrough === undefined
    ? { sql: `COALESCE((SELECT read_message.sequence FROM conversation_participants reader
          JOIN messages read_message ON read_message.id = reader.last_read_message_id
          WHERE reader.conversation_id = ${conversation}.id AND reader.user_id = ${user}), 0)`, params: parameters }
    : { sql: '?', params: [readThrough ?? 0] }
  return {
    sql: `EXISTS (SELECT 1 FROM messages unread_message
      WHERE unread_message.conversation_id = ${conversation}.id
        AND ${fromSomeoneElseSql('unread_message', conversation, user, as)}
        AND unread_message.sequence > ${sequence.sql})`,
    params: [...parameters, ...as === 'member' ? parameters : as === 'guest' ? [...parameters, ...parameters] : [...parameters, ...parameters, ...parameters], ...sequence.params],
  }
}

/** The newest message of `conversation` that is news to the viewer, by its sequence: `unreadSql` is whether it is past their read position, and Mark as unread has something to mark where there is one. */
export const newestNewsSql = (conversation: string, user: string, as?: ParticipantRole) => `(SELECT news.sequence FROM messages news
  WHERE news.conversation_id = ${conversation}.id AND ${fromSomeoneElseSql('news', conversation, user, as)} ORDER BY news.sequence DESC LIMIT 1)`

const newsToMemberSql = (message: string) => `(${message}.event_name IS NULL OR ${message}.event_name NOT IN ('${SCHEDULED_MESSAGE_EVENT}', '${REVIEW_REQUESTED_EVENT}'))`

/**
 * What the business sent its guest (an automatic message, a review invitation)
 * is never unread to its members, like their own reply. A guest's unread is
 * still what they can see of it. `user` is used twice.
 */
const newsToViewerSql = (message: string, conversation: string, user = '?') => `(${newsToMemberSql(message)}
  OR EXISTS (SELECT 1 FROM (SELECT ${user} AS user_id) audience WHERE ${guestSeatSql(conversation, 'audience.user_id')}))
  AND ${addressedToSql(message, conversation, user)}`

/**
 * An automatic post in a team conversation names the people it is for in its
 * payload's `to`: the cleaner a job is assigned to, the hosts a warning is for.
 * It is in the conversation for everyone seated, and is news only to them.
 * `user` is used once.
 */
export const addressedToSql = (message: string, conversation: string, user = '?') => `(${conversation}.kind <> 'team'
  OR ${message}.author_kind NOT IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL})
  OR EXISTS (SELECT 1 FROM json_each(${message}.payload_json, '$.to') addressee WHERE addressee.value = ${user}))`

/** A message `m` of conversation `c` from someone other than the viewer that is news to them: the one Mark as unread marks. Takes the viewer four times, three `as` a guest or twice `as` a member. */
export const fromSomeoneElseSql = (message: string, conversation: string, user = '?', as?: ParticipantRole) => `${message}.author_user_id IS NOT ${user} AND ${as === 'member'
  ? `${newsToMemberSql(message)} AND ${addressedToSql(message, conversation, user)}`
  : as === 'guest' ? `${guestVisibleSql(message, `${conversation}.user_id = ${user}`)} AND ${addressedToSql(message, conversation, user)}`
    : `${viewerMessageVisibility(message, conversation, user)} AND ${newsToViewerSql(message, conversation, user)}`}`

async function newestFromSomeoneElse(db: DbClient, conversationId: string, userId: string): Promise<{ id: string; previous_id: string | null } | null> {
  return await queryFirst<{ id: string; previous_id: string | null }>(db, `
    SELECT m.id, (SELECT before.id FROM messages before WHERE before.conversation_id = m.conversation_id
      AND before.sequence < m.sequence AND ${viewerMessageVisibility('before', 'c')} ORDER BY before.sequence DESC LIMIT 1) AS previous_id
      FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.conversation_id = ? AND ${fromSomeoneElseSql('m', 'c')}
     ORDER BY m.sequence DESC LIMIT 1`, [userId, conversationId, userId, userId, userId, userId])
}

export interface ConversationRow {
  id: string
  organization_id: string
  kind: ConversationKind
  location_id: string | null
  booking_id: string | null
  product_session_id: string | null
  user_id: string | null
  name: string | null
  is_group: number
  participants_key: string | null
  created_by_user_id: string | null
  blocked_at: string | null
  payload_json: string
  last_message_at: string
  created_at: string
}

export async function readConversation(db: DbClient, organizationId: string, conversationId: string): Promise<ConversationRow | null> {
  return await queryFirst<ConversationRow>(db, 'SELECT * FROM conversations WHERE organization_id = ? AND id = ?', [organizationId, conversationId]) ?? null
}

/** A person's read position and archive in one conversation. */
export interface ConversationGuard { sql: string; params: unknown[] }

const FORWARD_READ_POSITION_SQL = `(SELECT sequence FROM messages WHERE id = excluded.last_read_message_id)
  > COALESCE((SELECT sequence FROM messages WHERE id = conversation_participants.last_read_message_id), 0)`

function updateParticipant(input: { conversationId: string; organizationId: string; userId: string; set: 'last_read_message_id' | 'archived_at' | 'muted_at'; value: string | null; guard?: ConversationGuard; keep?: boolean }): BatchQuery {
  const guard = input.guard ?? participantGuard('c', input.userId)
  return {
    query: `INSERT INTO conversation_participants (conversation_id, organization_id, user_id, ${input.set})
      SELECT c.id, c.organization_id, ?, ? FROM conversations c
      WHERE c.id = ? AND c.organization_id = ? AND ${guard.sql}
      ON CONFLICT (conversation_id, user_id) DO UPDATE SET ${input.set} = ${input.keep ? `COALESCE(${input.set}, excluded.${input.set})` : `excluded.${input.set}`}`,
    params: [input.userId, input.value, input.conversationId, input.organizationId, ...guard.params],
  }
}

export interface MessageInput {
  /** Kept when a message moves; a new one is random. */
  id?: string
  conversationId: string
  authorKind: MessageAuthorKind
  /** The person who wrote it, or who caused Blawby's event; null for Blawby alone. */
  authorUserId: string | null
  channel?: MessageChannel | null
  body?: string | null
  eventName?: string | null
  payload?: Record<string, unknown>
  /** The same key is the same message; a replay returns it. */
  dedupeKey?: string
  occurredAt?: string
  /** A predicate on the conversation `c`, checked in the statement that writes the message. */
  guard?: ConversationGuard
}

/** The instant a message sorts its conversation by: the channel's own time when it gave one. */
function messageTime(input: Pick<MessageInput, 'payload'>, occurredAt: string): string {
  const provider = input.payload?.provider_inserted_at
  if (typeof provider !== 'string' || !provider) return occurredAt
  const instant = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(provider) ? provider : `${provider}Z`)
  if (!Number.isFinite(instant)) throw new HTTPError({ statusCode: 422, message: 'The channel gave a message time that is not a time', data: { code: 'INVALID_PROVIDER_TIME', field: 'provider_inserted_at' } })
  return new Date(instant).toISOString()
}

/**
 * The one writer of a message, as batch statements for the caller's batch:
 * the message, at the next sequence, where the conversation is and `guard`
 * holds; the conversation's last activity; the people who archived it see it
 * again; and its author has read it. Each statement after the first runs
 * only where this batch wrote the message, so a replay of its dedupe key moves
 * nothing.
 */
export function messageQueries(input: Omit<MessageInput, 'conversationId'> & { conversationId: string | BatchQuery }): { id: string; dedupeKey: string; queries: BatchQuery[] } {
  const id = input.id ?? crypto.randomUUID()
  const dedupeKey = input.dedupeKey ?? `message:${id}`
  const createdAt = new Date().toISOString()
  const occurredAt = input.occurredAt ?? createdAt
  const conversation = bound(input.conversationId)
  const written = '(SELECT conversation_id FROM messages WHERE id = ?)'
  const queries: BatchQuery[] = [{
    query: `INSERT INTO messages (id, organization_id, conversation_id, sequence, author_kind, author_user_id, channel, body, event_name, payload_json, dedupe_key, occurred_at, created_at)
      SELECT ?, c.organization_id, c.id, COALESCE((SELECT MAX(prior.sequence) FROM messages prior WHERE prior.conversation_id = c.id), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?
        FROM conversations c WHERE c.id = ${conversation.query}${input.guard ? ` AND (${input.guard.sql})` : ''}
      ON CONFLICT (dedupe_key) DO NOTHING`,
    params: [id, isPlatformMessageAuthor(input.authorKind) ? PLATFORM_MESSAGE_AUTHOR_KIND : input.authorKind, input.authorUserId, input.channel ?? null, input.body ?? null, input.eventName ?? null,
      JSON.stringify(input.payload ?? {}), dedupeKey, occurredAt, createdAt, ...conversation.params, ...(input.guard?.params ?? [])],
  }, {
    query: `UPDATE conversations SET last_message_at = max(last_message_at, ?) WHERE id = ${written}`,
    params: [messageTime(input, occurredAt), id],
  }, {
    query: `UPDATE conversation_participants SET archived_at = NULL WHERE conversation_id = ${written} AND archived_at IS NOT NULL AND user_id IS NOT ?`,
    params: [id, input.authorUserId],
  }]
  if (input.authorUserId && !isPlatformMessageAuthor(input.authorKind)) {
    queries.push({
      query: `INSERT INTO conversation_participants (conversation_id, organization_id, user_id, last_read_message_id)
        SELECT conversation_id, organization_id, ?, id FROM messages WHERE id = ?
        ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_message_id = excluded.last_read_message_id
        WHERE ${FORWARD_READ_POSITION_SQL}`,
      params: [input.authorUserId, id],
    })
  }
  return { id, dedupeKey, queries }
}

export async function findMessageByDedupeKey(db: DbClient, dedupeKey: string): Promise<MessageRow | null> {
  return await queryFirst<MessageRow>(db, 'SELECT * FROM messages WHERE dedupe_key = ?', [dedupeKey]) ?? null
}

export async function getMessage(db: DbClient, id: string): Promise<MessageRow | null> {
  return await queryFirst<MessageRow>(db, 'SELECT * FROM messages WHERE id = ?', [id]) ?? null
}

/** A conversation's messages in order. */
export type ConversationWindow = { before: number | null; limit: number }

export function parseTranscriptWindow(query: URLSearchParams): ConversationWindow {
  const cursors = query.getAll('before')
  if (!cursors.length) return { before: null, limit: 40 }
  const before = Number(cursors[0])
  if (cursors.length !== 1 || !/^\d+$/.test(cursors[0]!) || !Number.isSafeInteger(before) || before < 1) {
    throw new HTTPError({ statusCode: 400, message: 'Invalid transcript cursor', data: { code: 'INVALID_TRANSCRIPT_CURSOR', field: 'before' } })
  }
  return { before, limit: 40 }
}

/** A message already under this key is this message, or the key was given to a different one. */
function sameMessage(existing: MessageRow, input: MessageInput): MessageRow {
  const matches = existing.conversation_id === input.conversationId
    && (existing.author_kind === input.authorKind || isPlatformMessageAuthor(existing.author_kind) && isPlatformMessageAuthor(input.authorKind))
    && existing.author_user_id === (input.authorUserId ?? null)
    && existing.channel === (input.channel ?? null)
    && existing.body === (input.body ?? null)
    && existing.event_name === (input.eventName ?? null)
    && existing.payload_json === JSON.stringify(input.payload ?? {})
  if (!matches) throw new MessageDedupeConflictError('This message key belongs to a different message')
  return existing
}

/** A guest conversation is its guest's while every booking it is about is theirs too. */
export const CURRENT_GUEST_SQL = (conversation: string) => `${conversation}.user_id IS NOT NULL AND ${guestConversationSql(conversation)}
  AND NOT EXISTS (SELECT 1 FROM bookings guest_booking WHERE guest_booking.id = ${conversation}.booking_id AND guest_booking.organization_id = ${conversation}.organization_id
    AND (guest_booking.user_id IS NULL OR guest_booking.user_id <> ${conversation}.user_id))`

type MessageDeliveryReceipt = { id: string; channel: GuestThreadDeliveryChannel; provider: GuestThreadDeliveryProvider; purpose: GuestThreadDeliveryPurpose }

export function messageDeliveryQuery(messageId: string, receipt: MessageDeliveryReceipt, now: string): BatchQuery {
  return {
    query: `INSERT INTO guest_thread_deliveries (id, message_id, channel, provider, purpose, status, created_at, updated_at)
      SELECT ?, id, ?, ?, ?, 'pending', ?, ? FROM messages WHERE id = ?
      ON CONFLICT(id) DO NOTHING`,
    params: [receipt.id, receipt.channel, receipt.provider, receipt.purpose, now, now, messageId],
  }
}

interface MessageSendWrite {
  organizationId: string
  env: UploadResolvedMediaInput['env']
  photos: MessagePhotoInput
  /** The source's uploader, independent of the message's recorded author. */
  uploaderUserId: string | null
  /** This key was already checked by a caller that needed its recorded destination. */
  recorded?: MessageRow | null
  /** A deliberate retry can only resend a specific durable message. */
  retryMessageId?: string
  receipt?: MessageDeliveryReceipt
  extra?: BatchQuery[]
}

export async function assertMessageWriteAccess(db: DbClient, conversationId: string, guard: ConversationGuard): Promise<void> {
  if (!await queryFirst(db, `SELECT 1 FROM conversations c WHERE c.id = ? AND (${guard.sql})`, [conversationId, ...guard.params])) {
    throw new MessageStateConflictError('The conversation changed before the message could be sent')
  }
}

/** Sends share the scoped ledger write, including the sender's read position, photos and pending receipt. */
export async function appendChatMessage(db: DbClient, input: Omit<MessageInput, 'conversationId' | 'guard'> & {
  conversation: Pick<ConversationRow, 'id' | 'organization_id' | 'kind'>
  role: ParticipantRole
}, send: Omit<MessageSendWrite, 'organizationId'>): Promise<MessageRow> {
  const { conversation, role, ...message } = input
  if (conversation.kind === 'team' && role !== 'member') conversationAccessDenied()
  const id = message.id ?? crypto.randomUUID()
  const now = message.occurredAt ?? new Date().toISOString()
  return appendMessage(db, {
    ...message, id, occurredAt: now, conversationId: conversation.id,
    guard: conversationMessageGuard(conversation, send.uploaderUserId, role),
  }, { ...send, organizationId: conversation.organization_id })
}

/**
 * One durable append for the ledger and for sends. A send's pending receipt
 * and photo placements commit with the message. A concurrent replay keeps
 * the winning row and only its uploads.
 */
export async function appendMessage(db: DbClient, input: MessageInput, additions: BatchQuery[] | MessageSendWrite = []): Promise<MessageRow> {
  const send = Array.isArray(additions) ? undefined : additions
  const extra = Array.isArray(additions) ? additions : additions.extra ?? []
  const writer = messageQueries(input)
  const { id, dedupeKey } = writer
  // Text sends can let the guarded batch choose the winner without a read
  // before it. For photos, check the key first to avoid uploading on replay.
  const hasPhotos = send && (Array.isArray(send.photos) ? send.photos.length : send.photos.sourceIds.length)
  const existing = send && 'recorded' in send ? send.recorded
    : input.dedupeKey && (!send || hasPhotos) ? await findMessageByDedupeKey(db, dedupeKey) : null
  // Read again on a deliberate retry so an already removed message cannot be dispatched.
  if (send?.retryMessageId) {
    const saved = await findMessageByDedupeKey(db, dedupeKey)
    if (saved?.id !== send.retryMessageId) throw new MessageStateConflictError('The message to retry no longer exists')
    if (input.guard) await assertMessageWriteAccess(db, input.conversationId, input.guard)
    return sameMessage(saved, input)
  }
  if (existing) {
    if (send && input.guard) await assertMessageWriteAccess(db, input.conversationId, input.guard)
    return sameMessage(existing, input)
  }

  const now = input.occurredAt ?? new Date().toISOString()
  const photos = send ? Array.isArray(send.photos) ? send.photos : await send.photos.resolve() : []
  if (send && !Array.isArray(send.photos) && photos.length !== send.photos.sourceIds.length) {
    throw new Error('Resolved message photos do not match their declared sources')
  }
  const media = send && photos.length ? await import('./guest-threads/attachments') : null
  const assetIds = send && media ? await media.uploadMessagePhotos(db, send.env, send.organizationId, photos,
    send.uploaderUserId === null ? { source: 'external', userId: null } : { source: 'uploaded', userId: send.uploaderUserId }) : []
  let row: MessageRow | null
  try {
    const receipt = send?.receipt
    const results = await executeBatch(db, [
      ...writer.queries,
      ...receipt ? [messageDeliveryQuery(id, receipt, now)] : [],
      ...send && media ? media.messagePhotoPlacements(send.organizationId, id, assetIds, now) : [],
      ...extra,
      { query: 'SELECT * FROM messages WHERE dedupe_key = ?', params: [dedupeKey] },
    ], { operation: 'Write message' })
    row = results.at(-1)?.results[0] as MessageRow | undefined ?? null
  } catch (error) {
    // A rejected response can mean a committed batch. Retain its uploads and
    // surface the error if the outcome cannot be read; release a losing upload.
    if (!send) throw error
    try {
      row = await findMessageByDedupeKey(db, dedupeKey)
    } catch (readError) {
      throw new AggregateError([error, readError], 'The message commit could not be read; its photos have been retained', { cause: readError })
    }
    if (!row) {
      if (media) await media.discardMessagePhotos(db, send.env, send.organizationId, assetIds, send.uploaderUserId, error)
      if (input.guard) await assertMessageWriteAccess(db, input.conversationId, input.guard)
      throw error
    }
  }
  if (row?.id !== id && send && media) {
    await media.discardMessagePhotos(db, send.env, send.organizationId, assetIds, send.uploaderUserId, new Error('The message did not keep these photos'))
  }
  if (row) {
    if (row.id === id) return row
    if (send && input.guard) await assertMessageWriteAccess(db, input.conversationId, input.guard)
    return sameMessage(row, input)
  }
  if (!await queryFirst(db, 'SELECT 1 FROM conversations WHERE id = ?', [input.conversationId])) throw new HTTPError({ statusCode: 404, message: 'Conversation not found', data: { code: 'THREAD_NOT_FOUND', field: 'conversation_id' } })
  throw new MessageStateConflictError('The conversation changed before the message could be written')
}

export function parseMessagePayload(message: Pick<MessageRow, 'payload_json'>): Record<string, unknown> {
  return JSON.parse(message.payload_json) as Record<string, unknown>
}

/** Who wrote a message mirrored from Airbnb, as Channex names them; its imported history names nobody. */
export function channelSenderName(payload: Record<string, unknown>): string | null {
  const name = payload.meta && typeof payload.meta === 'object' ? Reflect.get(payload.meta, 'name') : null
  return typeof name === 'string' && name.trim() ? name.trim() : null
}

/** Read through to `messageId` (the newest message shown), never back past where the reader already is. */
export function readThroughQuery(input: { conversationId: string; organizationId: string; userId: string; messageId: string; guard?: ConversationGuard; now: string }): BatchQuery {
  const guard = input.guard ?? participantGuard('c', input.userId)
  return {
    query: `INSERT INTO conversation_participants (conversation_id, organization_id, user_id, last_read_message_id)
      SELECT c.id, c.organization_id, ?, m.id FROM messages m
      JOIN conversations c ON c.id = m.conversation_id AND c.organization_id = m.organization_id
      WHERE m.id = ? AND c.id = ? AND c.organization_id = ? AND ${guard.sql} AND ${viewerMessageVisibility('m', 'c')}
      ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_message_id = excluded.last_read_message_id
      WHERE ${FORWARD_READ_POSITION_SQL}`,
    params: [input.userId, input.messageId, input.conversationId, input.organizationId, ...guard.params, input.userId],
  }
}

function nothingToMark(): never {
  throw new HTTPError({ statusCode: 409, message: 'The conversation has no message from someone else to mark', data: { code: 'NOTHING_TO_MARK', field: 'conversation_id' } })
}

/**
 * Opening a conversation reads it through to the newest message shown
 * (`throughMessageId`), whatever it holds; Mark as read reads it through to its
 * newest, and needs a message from someone else, as Mark as unread does.
 */
export async function markConversationRead(db: DbClient, input: { organizationId: string; conversationId: string; userId: string; throughMessageId?: string | null; guard?: ConversationGuard }): Promise<{ read: true; last_read_message_id: string; moved: boolean }> {
  if (!input.throughMessageId && !await newestFromSomeoneElse(db, input.conversationId, input.userId)) nothingToMark()
  const through = input.throughMessageId ?? (await queryFirst<{ id: string }>(db, `SELECT m.id FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.conversation_id = ? AND ${viewerMessageVisibility('m', 'c')} ORDER BY m.sequence DESC LIMIT 1`, [input.conversationId, input.userId]))?.id
  if (!through) nothingToMark()
  const [written] = await executeBatch(db, [readThroughQuery({ ...input, messageId: through, now: new Date().toISOString() })], { operation: 'Read conversation' })
  const moved = Number(written?.meta?.changes ?? 0) > 0
  if (!moved) {
    const guard = input.guard ?? participantGuard('c', input.userId)
    const state = await queryFirst<{ message_visible: number }>(db, `SELECT EXISTS (SELECT 1 FROM messages m
        WHERE m.conversation_id = c.id AND m.id = ? AND ${viewerMessageVisibility('m', 'c')}) AS message_visible
      FROM conversations c WHERE c.id = ? AND c.organization_id = ? AND ${guard.sql}`,
    [through, input.userId, input.conversationId, input.organizationId, ...guard.params])
    if (!state) conversationAccessDenied()
    if (!state.message_visible) throw new HTTPError({ statusCode: 422, message: 'That message is not in this conversation', data: { code: 'INVALID_MESSAGE', field: 'messageId' } })
  }
  return { read: true, last_read_message_id: through, moved }
}

/** Mark as unread: the newest message from someone else is unread again, whoever wrote what after it. */
export async function markConversationUnread(db: DbClient, input: { organizationId: string; conversationId: string; userId: string; guard?: ConversationGuard }): Promise<{ read: false; last_read_message_id: string | null }> {
  const newest = await newestFromSomeoneElse(db, input.conversationId, input.userId)
  if (!newest) nothingToMark()
  const [written] = await executeBatch(db, [updateParticipant({ ...input,
    set: 'last_read_message_id', value: newest.previous_id })], { operation: 'Mark conversation unread' })
  if (!written?.meta?.changes) conversationAccessDenied()
  return { read: false, last_read_message_id: newest.previous_id }
}

/** Archive or unarchive, for this person alone (D2). */
export function archiveQuery(input: { organizationId: string; conversationId: string; userId: string; archived: boolean; guard?: ConversationGuard; now: string }): BatchQuery {
  return updateParticipant({ ...input,
    set: 'archived_at', value: input.archived ? input.now : null })
}

/** Mute, for this person alone: a muted conversation sends them no message alerts. Muting again keeps when it was muted. */
export function muteQuery(input: { organizationId: string; conversationId: string; userId: string; on: boolean; guard?: ConversationGuard; now: string }): BatchQuery {
  return updateParticipant({ ...input, set: 'muted_at', value: input.on ? input.now : null, keep: input.on })
}

/** A conversation with guests in it, as opposed to the team's own. */
export const guestConversationSql = (alias: string) => `${alias}.kind IN ('contact', 'booking', 'session')`
export type ParticipantRole = 'guest' | 'member'

/** The current booking product, a session's own, or the channel's home for a guest who has not booked. */
export function conversationProductSql(conversation: string, kind?: 'booking' | 'session'): string {
  const booked = `(SELECT b.product_id FROM bookings b WHERE b.organization_id = ${conversation}.organization_id AND b.id = ${conversation}.booking_id)`
  if (kind === 'booking') return booked
  const session = `(SELECT s.product_id FROM product_sessions s WHERE s.organization_id = ${conversation}.organization_id AND s.id = ${conversation}.product_session_id)`
  if (kind === 'session') return session
  return `COALESCE(
    ${booked},
    ${session},
    (SELECT t.product_id FROM channel_threads t WHERE t.organization_id = ${conversation}.organization_id
      AND t.conversation_id = ${conversation}.id AND ${conversation}.booking_id IS NULL)
  )`
}

/**
 * Staff access to guest conversations follows current membership and responsibility or a listing grant. `guest` is whether the member
 * is the conversation's guest, when the statement has already read it.
 */
export function guestConversationMemberSql(conversation: string, member: string, guest = guestSeatSql(conversation, `${member}.userId`), kind?: 'booking' | 'session'): string {
  const grant = listingGrantJoin(`${conversation}.organization_id`, kind === 'booking' ? 'b.product_id' : 'listing.product_id', `${member}.id`, 'reply', `${member}.role`)
  const assigned = roleMatchesSql(`${member}.role`, assignedOperationsRoles)
  const booking = `bookings b
      LEFT JOIN products booked ON booked.organization_id = b.organization_id AND booked.id = b.product_id
      LEFT JOIN product_booking_configs responsible ON responsible.organization_id = b.organization_id AND responsible.product_id = b.product_id`
  const bookedHere = `b.id = ${conversation}.booking_id AND b.organization_id = ${conversation}.organization_id`
  const bookingMember = bookingAssignedMemberSql('b', 'responsible.assigned_member_id', 'booked.kind')
  const holdsSession = `(SELECT MAX(b.assigned_member_id IS ${member}.id) FROM bookings b
      WHERE b.organization_id = ${conversation}.organization_id AND b.product_session_id = ${conversation}.product_session_id
        AND ${conversation}.kind = 'session' AND b.status IN ('pending', 'confirmed')) AS holds_session`
  const session = `COALESCE(listing.holds_session, cfg.assigned_member_id IS ${member}.id)`
  // Read as tables, not as subqueries of the rule: SQLite counts an expression again inside each subquery it holds, and D1 refuses one past 100.
  const handles = kind === 'booking'
    ? `EXISTS (SELECT 1 FROM ${booking} ${grant.join}
        WHERE ${bookedHere} AND ((${assigned} AND ${bookingMember} = ${member}.id) OR ${grant.sql}))`
    : `EXISTS (SELECT 1 FROM (SELECT ${conversationProductSql(conversation, kind)} AS product_id, ${holdsSession}${kind === 'session' ? '' : `,
          (SELECT ${bookingMember} FROM ${booking} WHERE ${bookedHere}) AS booking_member_id`}) listing
        LEFT JOIN product_booking_configs cfg ON cfg.organization_id = ${conversation}.organization_id AND cfg.product_id = listing.product_id
        ${grant.join}
        WHERE (${assigned} AND ${kind === 'session' ? session : `CASE WHEN ${conversation}.kind = 'booking' AND ${conversation}.booking_id IS NOT NULL
            THEN listing.booking_member_id = ${member}.id ELSE ${session} END`})
          OR ${grant.sql})`
  return `(${guestConversationSql(conversation)} AND ${member}.organizationId = ${conversation}.organization_id AND NOT ${guest}
    AND (${roleMatchesSql(`${member}.role`, workspaceGuestMessagingRoles)} OR ${handles}))`
}

/** Workspace access for a trusted SQL expression naming the authenticated user. `kind` is the conversation's, when the statement reads only that kind. */
export function conversationMemberSql(conversation: string, userExpression: string, kind?: 'team' | 'booking' | 'session'): string {
  if (kind === 'booking' || kind === 'session') return `EXISTS (SELECT 1 FROM member staff WHERE staff.organizationId = ${conversation}.organization_id AND staff.userId = ${userExpression}
    AND ${guestConversationMemberSql(conversation, 'staff', guestSeatSql(conversation, 'staff.userId', kind), kind)})`
  if (kind === 'team') return `EXISTS (SELECT 1 FROM conversation_participants seat
      CROSS JOIN member staff ON staff.organizationId = seat.organization_id AND staff.userId = seat.user_id
    WHERE seat.conversation_id = ${conversation}.id AND seat.organization_id = ${conversation}.organization_id
      AND seat.user_id = ${userExpression} AND seat.role = 'member' AND ${conversation}.kind = 'team')`
  return `EXISTS (SELECT 1 FROM member staff WHERE staff.organizationId = ${conversation}.organization_id AND staff.userId = ${userExpression}
    AND (${guestConversationMemberSql(conversation, 'staff')} OR (${conversation}.kind = 'team'
      AND EXISTS (SELECT 1 FROM conversation_participants seat
        WHERE seat.conversation_id = ${conversation}.id AND seat.organization_id = staff.organizationId
          AND seat.user_id = staff.userId AND seat.role = 'member'))))`
}

export function participantGuard(alias: string, userId: string | { sql: string }, role?: ParticipantRole): { sql: string; params: string[] } {
  const user = typeof userId === 'string' ? '?' : userId.sql
  const params = typeof userId === 'string' ? [userId] : []
  const guest = `EXISTS (SELECT 1 FROM (SELECT ${user} AS user_id) viewer WHERE ${guestSeatSql(alias, 'viewer.user_id')})`
  if (role === 'guest') return { sql: guest, params }
  const member = conversationMemberSql(alias, user)
  if (role === 'member') return { sql: member, params }
  return { sql: `(${guest} OR ${member})`, params: [...params, ...params] }
}

export function conversationAccessSql(alias: string, principal: { userId: string | { sql: string } }): ConversationGuard {
  return participantGuard(alias, principal.userId, 'member')
}

/** Verify the destination and any signed-in sender's seat in the write itself. */
export function conversationMessageGuard(
  conversation: Pick<ConversationRow, 'organization_id' | 'kind'>,
  userId: string | null,
  role: ParticipantRole,
): ConversationGuard {
  const seat = userId === null ? null : participantGuard('c', userId, role)
  return {
    sql: `c.organization_id = ? AND c.kind = ?${seat ? ` AND ${seat.sql}` : ''}`,
    params: [conversation.organization_id, conversation.kind, ...(seat?.params ?? [])],
  }
}

export async function readGuestConversation(db: DbClient, userId: string, id: string): Promise<ConversationRow | null> {
  const access = participantGuard('c', userId, 'guest')
  return await queryFirst<ConversationRow>(db, `SELECT c.* FROM conversations c WHERE c.id = ? AND ${access.sql}`, [id, ...access.params]) ?? null
}

export type ConversationAccessRow = ConversationRow & {
  viewer_user_id: string; viewer_role: ParticipantRole; read_through: number | null; member_id: string | null; member_role: string | null
}

export function conversationAccessQuery(userId: string | BatchQuery, conversationId: string | BatchQuery, organizationId?: string | BatchQuery): BatchQuery {
  const user = bound(userId), conversation = bound(conversationId)
  const organization = organizationId === undefined ? undefined : bound(organizationId)
  // Whether the reader is the conversation's guest is read once: D1 plans an expression again everywhere it is written.
  const member = `(NOT who.guest AND membership.id IS NOT NULL AND (${guestConversationMemberSql('c', 'membership', 'who.guest')}
    OR (c.kind = 'team' AND seat.role = 'member')))`
  return { query: `
    WITH who AS MATERIALIZED (SELECT c.id, viewing.user_id, ${guestSeatSql('c', 'viewing.user_id')} AS guest
      FROM conversations c CROSS JOIN (SELECT ${user.query} AS user_id) viewing WHERE c.id = ${conversation.query})
    SELECT c.*, who.user_id AS viewer_user_id, CASE WHEN who.guest THEN 'guest' ELSE 'member' END AS viewer_role, reader.sequence AS read_through,
      CASE WHEN NOT who.guest THEN membership.id END AS member_id, CASE WHEN NOT who.guest THEN membership.role END AS member_role
    FROM who
    JOIN conversations c ON c.id = who.id
    LEFT JOIN conversation_participants seat ON seat.conversation_id = c.id AND seat.organization_id = c.organization_id AND seat.user_id = who.user_id
    LEFT JOIN member membership ON membership.organizationId = c.organization_id AND membership.userId = who.user_id
    LEFT JOIN messages reader ON reader.id = seat.last_read_message_id AND reader.conversation_id = c.id
    WHERE ${organization ? `c.organization_id = ${organization.query} AND ${member}` : `(who.guest OR ${member})`}`,
  params: [...user.params, ...conversation.params, ...organization?.params ?? []] }
}

export function conversationAccessFromRow(row: ConversationAccessRow | null | undefined, userId: string) {
  if (!row) conversationAccessDenied()
  const { viewer_user_id: _viewer, viewer_role, read_through, member_id, member_role, ...conversation } = row
  const membership = member_id && member_role !== null ? { userId, organizationId: conversation.organization_id, memberId: member_id, role: member_role } : null
  return { conversation, role: viewer_role, readThrough: read_through, membership }
}

export async function resolveConversationAccess(db: DbClient, userId: string, conversationId: string) {
  const { query, params } = conversationAccessQuery(userId, conversationId)
  return conversationAccessFromRow(await queryFirst<ConversationAccessRow>(db, query, params), userId)
}

export function conversationAccessDenied(): never {
  throw new HTTPError({ statusCode: 404, message: 'Conversation not found or access denied', data: { code: 'THREAD_NOT_FOUND', field: 'conversation_id' } })
}

/** This statement scopes every workspace conversation read, count and event. */
export async function assertConversationAccess(db: DbClient, principal: MemberAccessPrincipal, conversationId: string, guestOnly = false): Promise<ConversationRow> {
  const access = await conversationAccessSql('c', principal)
  const row = await queryFirst<ConversationRow>(db, `SELECT c.* FROM conversations c WHERE c.organization_id = ? AND c.id = ? AND ${access.sql}${guestOnly ? " AND c.kind <> 'team'" : ''}`, [principal.organizationId, conversationId, ...access.params])
  if (!row) conversationAccessDenied()
  return row
}

/** An Airbnb Support case: Airbnb's agents wrote and no guest did. It is titled "Airbnb Support", and nobody is behind it to report or block. */
export const AIRBNB_SUPPORT_CONVERSATION_SQL = (alias: string) => `(${alias}.kind = 'booking' AND EXISTS (SELECT 1 FROM messages support_message WHERE support_message.conversation_id = ${alias}.id AND support_message.author_kind IN (${PLATFORM_MESSAGE_AUTHOR_KINDS_SQL}) AND support_message.event_name = '${MIRRORED_EVENT}')
  AND NOT EXISTS (SELECT 1 FROM messages guest_message WHERE guest_message.conversation_id = ${alias}.id AND guest_message.author_kind = 'guest'))`

/** Whether a contact's payload came from the help page. */
export const isHelpFormCase = (payloadJson: string) => (JSON.parse(payloadJson) as { source?: unknown }).source === HELP_FORM_SOURCE

/** The same, of a stored conversation. */
export const HELP_FORM_CASE_SQL = (alias: string) => `(${alias}.kind = 'contact' AND json_extract(${alias}.payload_json, '$.source') IS '${HELP_FORM_SOURCE}')`

/** What the Support filter holds: Airbnb Support's cases, and those sent from Blawby's help page, each its sender's own conversation. */
export const SUPPORT_CONVERSATION_SQL = (alias: string) => `(${AIRBNB_SUPPORT_CONVERSATION_SQL(alias)} OR ${HELP_FORM_CASE_SQL(alias)})`

export async function listUnreadIds(db: DbClient, conversationIds: string[], userId: string): Promise<Set<string>> {
  if (!conversationIds.length) return new Set()
  const unread = unreadSql('c', userId)
  const rows = await queryAll<{ id: string }>(db, `SELECT c.id FROM conversations c WHERE c.id IN (SELECT value FROM json_each(?)) AND ${unread.sql}`, [d1JsonStringSet(conversationIds), ...unread.params])
  return new Set(rows.map(row => row.id))
}

/**
 * A person who left the organization keeps none of its conversations: their
 * seats in team conversations and their read positions in guest ones go,
 * while what they wrote stays. A guest's own place in their conversation is
 * not a membership and stays.
 */
export function departedParticipantsQuery(organizationId: string, guard?: BatchQuery): BatchQuery {
  return {
    query: `DELETE FROM conversation_participants WHERE organization_id = ?
      AND NOT EXISTS (SELECT 1 FROM member m WHERE m.organizationId = conversation_participants.organization_id AND m.userId = conversation_participants.user_id)
      AND role = 'member'${guard ? ` AND (${guard.query})` : ''}`,
    params: [organizationId, ...(guard?.params ?? [])],
  }
}

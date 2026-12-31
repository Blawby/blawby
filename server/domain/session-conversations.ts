import { HTTPError } from 'nitro'
import { queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { MEMBER_REPLY_EVENT, SCHEDULED_MESSAGE_EVENT, findMessageByDedupeKey, parseMessagePayload, type appendChatMessage, type ConversationRow, type MessageRow } from './conversations'
import { PLATFORM_MESSAGE_AUTHOR_KIND } from '~/shared/messages-contract'
import { messagePhotoCount, messagePhotoHashes, type MessagePhotoInput } from './guest-threads/attachments'
import { DeliveryAlreadyResentError, deliverGuestThreadEmail, getDeliveryById, isDeliverySent, latestEmailAttempt, supersededDeliverySql } from './guest-threads/deliveries'
import { emailProvider, getOrganizationBrandName, operationDedupeKey, renderMemberReply, type OperationFailure } from './guest-threads/operations'
import { creationRequestHash } from '~/server/utils/organization-events'
import type { CloudflareEnv } from '~/server/utils/auth'

/**
 * A session's conversation (conversations.ts, kind `session`): one thread for
 * a scheduled class or experience date, its hosts and everyone booked into it,
 * as Airbnb's group message thread for an experience date
 * (https://www.airbnb.com/help/article/3853). A host writes once; each
 * confirmed booking's guest reads it in their inbox and by email, and replies
 * by either into the same thread.
 */

/** One confirmed booking in the session and its own conversation's guest contact. */
export interface SessionRecipient {
  booking_id: string
  conversation_id: string
  user_id: string | null
  name: string | null
  email: string | null
  locale: string | null
}

export function sessionRecipientsQuery(conversation: Pick<ConversationRow, 'organization_id' | 'product_session_id'>): BatchQuery {
  return {
    query: `SELECT b.id AS booking_id, booked.id AS conversation_id, booked.user_id,
        NULLIF(TRIM(json_extract(booked.payload_json, '$.guest.name')), '') AS name,
        NULLIF(TRIM(json_extract(booked.payload_json, '$.guest.email')), '') AS email,
        json_extract(booked.payload_json, '$.guest.locale') AS locale
      FROM bookings b JOIN conversations booked ON booked.organization_id = b.organization_id AND booked.booking_id = b.id AND booked.kind = 'booking'
      WHERE b.organization_id = ? AND b.product_session_id = ? AND b.status = 'confirmed'
      ORDER BY b.created_at, b.id`,
    params: [conversation.organization_id, conversation.product_session_id],
  }
}

export async function sessionRecipients(db: DbClient, conversation: Pick<ConversationRow, 'organization_id' | 'product_session_id'>): Promise<SessionRecipient[]> {
  const { query, params } = sessionRecipientsQuery(conversation)
  return queryAll<SessionRecipient>(db, query, params)
}

function sessionDeliveryId(conversationId: string, idempotencyKey: string, bookingId: string): string {
  return `guest-thread-email:${conversationId}:${idempotencyKey}:${bookingId}`
}

/**
 * A host's message to everyone booked into the session, or Blawby's scheduled
 * one at its start or end (`actorUserId` null): written once, with a
 * pending email receipt for each booking that has an address, then emailed
 * to each. A replay of the key returns the same message and sends only what
 * has not been tried; a failed email is sent again only by Try again. Any email that fails is reported, with the message saved.
 */
export async function deliverSessionReply(db: DbClient, input: {
  conversation: ConversationRow
  actorUserId: string | null
  body: string
  photos: MessagePhotoInput
  idempotencyKey: string
  retryMessageId?: string
  retryPhotoCount?: number
  env: CloudflareEnv
}, append: typeof appendChatMessage): Promise<{ ok: true; message: MessageRow } | OperationFailure> {
  const { conversation, actorUserId, idempotencyKey, env } = input
  if (conversation.kind !== 'session' || !conversation.product_session_id) throw new Error('A session reply needs a session conversation')
  const body = input.body.trim()
  const photoCount = input.retryMessageId && input.retryPhotoCount !== undefined ? input.retryPhotoCount : messagePhotoCount(input.photos)
  if (!body && !photoCount) return { ok: false, status: 400, reason: 'empty_body' }
  const photoIdentity = Array.isArray(input.photos)
    ? (await messagePhotoHashes(input.photos)).map((hash, index) => ({ filename: (input.photos as { filename: string }[])[index]!.filename, hash }))
    : input.photos.sourceIds
  const dedupeKey = operationDedupeKey({ threadId: conversation.id, idempotencyKey })
  const [recipients, recorded, requestHash] = await Promise.all([
    sessionRecipients(db, conversation),
    input.retryMessageId ? findMessageByDedupeKey(db, dedupeKey) : null,
    input.retryMessageId ? null : creationRequestHash({ body, photos: photoIdentity }),
  ])
  if (input.retryMessageId && recorded?.id !== input.retryMessageId) return { ok: false, status: 404, reason: 'thread_not_found' }
  const emailed = recipients.filter((recipient): recipient is SessionRecipient & { email: string } => recipient.email !== null)
  const provider = emailProvider(env)
  const now = new Date().toISOString()
  const scheduled = recorded ? recorded.event_name === SCHEDULED_MESSAGE_EVENT : actorUserId === null
  if (scheduled && photoCount) throw new HTTPError({ statusCode: 400, message: 'Scheduled messages carry text only', data: { code: 'SCHEDULED_MESSAGE_PHOTOS_UNSUPPORTED', field: 'photos' } })
  const message = await append(db, {
    conversation, role: 'member', authorKind: scheduled ? PLATFORM_MESSAGE_AUTHOR_KIND : 'member', authorUserId: recorded ? recorded.author_user_id : actorUserId,
    channel: recorded ? recorded.channel : emailed.length ? 'email' : 'web', body: body || null, eventName: scheduled ? SCHEDULED_MESSAGE_EVENT : MEMBER_REPLY_EVENT,
    payload: recorded ? parseMessagePayload(recorded) : { request_hash: requestHash }, dedupeKey,
  }, {
    env, photos: input.photos, uploaderUserId: actorUserId, retryMessageId: input.retryMessageId,
    extra: emailed.map(recipient => ({
      query: `INSERT INTO guest_thread_deliveries (id, message_id, channel, provider, purpose, status, created_at, updated_at)
        SELECT ?, id, 'email', ?, ?, 'pending', ?, ? FROM messages WHERE dedupe_key = ?
        ON CONFLICT(id) DO NOTHING`,
      params: [sessionDeliveryId(conversation.id, idempotencyKey, recipient.booking_id), provider, scheduled ? 'scheduled_message' : 'member_reply', now, now, dedupeKey],
    })),
  })
  if (!emailed.length && !input.retryMessageId) return { ok: true, message }
  const fromName = await getOrganizationBrandName(db, conversation.organization_id)
  const failed: string[] = []
  let retried = 0
  let inFlight = 0
  for (const recipient of emailed) {
    const delivery = await getDeliveryById(db, sessionDeliveryId(conversation.id, idempotencyKey, recipient.booking_id))
    // A booking confirmed after the message was first written has no receipt for it: it reads the message in the thread.
    if (!delivery) continue
    if (delivery.message_id !== message.id) throw new Error('Session reply receipt does not match its message')
    if (input.retryMessageId) {
      // Try again reaches those it did not reach: a failed send, and one a thrown failure stopped before it was tried.
      const latest = await latestEmailAttempt(db, delivery)
      if (latest.status === 'pending' && latest.error) inFlight++
      if (latest.status !== 'failed' && !(latest.status === 'pending' && !latest.error)) continue
      retried++
    } else if (isDeliverySent(delivery) && !delivery.error) continue
    const email = await renderMemberReply(env, db, conversation.organization_id, fromName, message, recipient.locale ?? undefined, photoCount, recipient.conversation_id)
    const outcome = await deliverGuestThreadEmail(db, {
      delivery, env, to: recipient.email, fromName, email, conversationId: conversation.id, resend: input.retryMessageId !== undefined,
    })
    if (outcome.status === 'failed' || outcome.error) failed.push(recipient.name ?? recipient.email)
  }
  // What is left is another request's send.
  if (input.retryMessageId && !retried && inFlight) throw new DeliveryAlreadyResentError()
  // Whoever it failed to is no longer booked: nothing was sent, and the person is told so.
  if (input.retryMessageId && !retried && await queryFirst(db, `SELECT 1 FROM guest_thread_deliveries d
    WHERE d.message_id = ? AND (d.status = 'failed' OR (d.status = 'pending' AND d.error IS NOT NULL)) AND NOT ${supersededDeliverySql('d')}`, [message.id])) {
    return {
      ok: false, status: 409, reason: 'delivery_failed', code: 'GUEST_UNREACHABLE', field: 'guests', operation_completed: false,
      conversation_id: conversation.id, message: 'The guest this failed to reach is no longer booked, so there is nobody to send it to again.',
    }
  }
  if (failed.length) {
    return {
      ok: false, status: 502, reason: 'delivery_failed', code: 'SESSION_EMAIL_FAILED', field: 'guests', mutation_applied: true, operation_completed: false,
      conversation_id: conversation.id, retry_with_same_idempotency_key: false,
      message: `Your message is in the conversation, but the email to ${failed.join(', ')} was not sent. Use Try again on the message.`,
    }
  }
  return { ok: true, message }
}

/** Who a guest of the session is, as the business knows them: their booking's guest name, else their account's. */
export async function sessionGuestName(db: DbClient, conversation: Pick<ConversationRow, 'organization_id' | 'product_session_id'>, userId: string): Promise<{ name: string; email: string | null }> {
  const row = await queryFirst<{ name: string | null; email: string | null }>(db, `SELECT COALESCE(
      (SELECT NULLIF(TRIM(json_extract(booked.payload_json, '$.guest.name')), '') FROM bookings b
        JOIN conversations booked ON booked.organization_id = b.organization_id AND booked.booking_id = b.id AND booked.kind = 'booking'
        WHERE b.organization_id = ? AND b.product_session_id = ? AND booked.user_id = u.id ORDER BY b.status = 'confirmed' DESC, b.created_at LIMIT 1),
      NULLIF(TRIM(u.name), '')) AS name, u.email FROM user u WHERE u.id = ?`, [conversation.organization_id, conversation.product_session_id, userId])
  if (!row?.name) throw new HTTPError({ statusCode: 500, message: 'This guest has no name to show the business', data: { code: 'SESSION_GUEST_UNNAMED', field: 'user_id' } })
  return { name: row.name, email: row.email }
}

/**
 * The guest an emailed reply to a session message is from: the confirmed
 * booking whose contact address sent it. A reply from an address none of the
 * session's bookings gave is refused rather than guessed at.
 */
export async function sessionEmailSender(db: DbClient, conversation: Pick<ConversationRow, 'organization_id' | 'product_session_id'>, from: string): Promise<SessionRecipient & { email: string } | null> {
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from
  const sender = address.trim().toLowerCase()
  const recipients = await sessionRecipients(db, conversation)
  const matches = recipients.filter((recipient): recipient is SessionRecipient & { email: string } => recipient.email?.toLowerCase() === sender)
  return matches[0] ?? null
}

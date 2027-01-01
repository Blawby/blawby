import { HTTPError } from 'nitro'
import type { CloudflareEnv } from '~/server/utils/auth'
import { d1JsonStringSet, execute, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import type { WebhookEventPayload } from 'resend'
import { isDemoOrganization } from '~/shared/demo'
import { groupMessagePhotos, messagePhotosQuery, type MessagePhotoRow } from './attachments'
import type { MediaLinkEnv } from '~/server/utils/private-media'
import type { ReplyEmailEnv } from '~/server/utils/submission-messages'
import { MIRRORED_EVENT, MessageStateConflictError, type ConversationGuard, type MessageRow } from '~/server/domain/conversations'
import { buildReplyToAddress } from '~/server/utils/reply-address'
import { emailSender, getEmailDeliveryMode, isEmailMessageId, sendEmail, type EmailInput } from '~/server/utils/email-delivery'
import { isRecord } from '~/server/utils/type-guards'
import { publishConversationEvent } from '~/server/cloudflare/guest-inbox-events'
import type {
  GuestThreadDeliveryChannel,
  GuestThreadDeliveryPurpose,
  GuestThreadDeliveryProvider,
  GuestThreadDeliveryRow,
  GuestThreadDeliveryStatus,
} from './types'

/** The provider took it: its answer carried the message's id. */
export function isDeliverySent(delivery: Pick<GuestThreadDeliveryRow, 'status'>): boolean {
  return delivery.status === 'accepted' || delivery.status === 'sent' || delivery.status === 'delivered' || delivery.status === 'read'
}

export type ProviderReplyOutcome = { ok: true; message: MessageRow } | {
  ok: false; status: 409 | 502; code: 'CHANNEL_REPLY_FAILED'; field: 'delivery.status'; message: string
  mutation_applied: true; operation_completed: false; request_id: string; retry_with_same_idempotency_key: false
}

export function recordedProviderReply(message: MessageRow, delivery: GuestThreadDeliveryRow | null): ProviderReplyOutcome {
  if (!delivery || delivery.message_id !== message.id) throw new Error('The reply has no matching delivery receipt')
  if (isDeliverySent(delivery)) {
    if (!delivery.provider_message_id) throw new Error('The provider accepted a reply without a recorded message ID')
    return { ok: true, message }
  }
  if (delivery.status === 'failed' && !delivery.error) throw new Error('The failed reply has no recorded provider error')
  return {
    ok: false, status: delivery.status === 'failed' ? 502 : 409, code: 'CHANNEL_REPLY_FAILED', field: 'delivery.status',
    message: delivery.error ?? 'The provider has not confirmed this reply.',
    mutation_applied: true, operation_completed: false, request_id: message.conversation_id, retry_with_same_idempotency_key: false,
  }
}

interface EmailSnapshot {
  preparedAt: string
  sender: string | null
  message: Omit<EmailInput, 'idempotencyKey'>
}

function readEmailSnapshot(json: string): EmailSnapshot {
  const snapshot: unknown = JSON.parse(json)
  if (!isRecord(snapshot) || typeof snapshot.preparedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.preparedAt))
    || !(snapshot.sender === null || typeof snapshot.sender === 'string') || !isRecord(snapshot.message)) {
    throw new Error('Email delivery has an invalid recorded request')
  }
  const message = snapshot.message
  if (!['to', 'subject', 'html', 'text', 'emailPurpose'].every(key => typeof message[key] === 'string')) {
    throw new Error('Email delivery is missing its recorded request fields')
  }
  return snapshot as unknown as EmailSnapshot
}

/**
 * Only this conversation and this recipient can contribute email ancestry.
 * Every email names its own event in its subject; a written reply to an email
 * the guest sent is the one exception, and answers it as "Re:" its subject.
 */
async function conversationEmailParent(db: DbClient, delivery: GuestThreadDeliveryRow, conversationId: string, sequence: number, recipient: string) {
  const candidates = await queryAll<{
    id: string; sequence: number; created_at: string; payload_json: string | null
    email_json: string | null; email_message_id: string | null; provider: string | null
  }>(db, `
    SELECT m.id, m.sequence, m.created_at, m.payload_json, NULL AS email_json, NULL AS email_message_id, NULL AS provider
    FROM messages m
    WHERE m.conversation_id = ? AND m.sequence < ? AND m.author_kind = 'guest' AND m.channel = 'email'
    UNION ALL
    SELECT d.id, m.sequence, d.created_at, NULL, d.email_json, d.email_message_id, d.provider
    FROM guest_thread_deliveries d JOIN messages m ON m.id = d.message_id
    WHERE m.conversation_id = ? AND m.sequence <= ? AND d.id <> ?
      AND d.channel = 'email' AND d.purpose <> 'owner_alert'
      AND d.status IN ('accepted', 'sent', 'delivered', 'read')
    ORDER BY sequence DESC, created_at DESC, id DESC
  `, [conversationId, sequence, conversationId, sequence, delivery.id])
  let parent: string | null = null
  let guestSubject: string | null = null
  const references: string[] = []
  for (const candidate of candidates) {
    if (candidate.payload_json !== null) {
      const payload: unknown = JSON.parse(candidate.payload_json)
      const email = isRecord(payload) && isRecord(payload.email) ? payload.email : null
      if (!email || typeof email.from !== 'string' || email.from.trim().toLowerCase() !== recipient) continue
      if (!(email.subject === null || email.subject === undefined || typeof email.subject === 'string')) throw new Error('Received conversation email has invalid threading metadata')
      // The guest wrote this subject whether or not their mail carried an RFC ID.
      if (typeof email.subject === 'string' && email.subject.trim()) guestSubject ??= email.subject
      if (email.messageId === null || email.messageId === undefined) continue // A missing RFC ID is not the content hash used for deduplication.
      if (!isEmailMessageId(email.messageId)) throw new Error('Received conversation email has invalid threading metadata')
      parent ??= email.messageId
      references.push(email.messageId)
      continue
    }
    const snapshot = candidate.email_json === null ? null : readEmailSnapshot(candidate.email_json)
    if (snapshot && snapshot.message.to.trim().toLowerCase() !== recipient) continue
    if (candidate.provider === 'log_only') continue // No email, and therefore no provider-assigned RFC ID, exists in this mode.
    const messageId = candidate.email_message_id
    // Historical provider email expires. Only retained recipient identity and
    // genuine RFC metadata can supply ancestry; neither is required to reply.
    if (!snapshot || messageId === null) continue
    if (!isEmailMessageId(messageId)) throw new Error('Prior conversation email has an invalid RFC Message-ID')
    parent ??= messageId
    references.push(messageId)
  }
  // No earlier email to answer: the email starts the conversation's thread.
  if (!parent) return {}
  const reply = guestSubject !== null && (delivery.purpose === 'member_reply' || delivery.purpose === 'scheduled_message')
  return {
    ...(reply ? { subject: `Re: ${guestSubject!.replace(/^(?:re:\s*)+/iu, '').replace(/[\r\n]+/gu, ' ').trim()}`.trim() } : {}),
    inReplyTo: parent, references: [...new Set(references.reverse())],
  }
}

/**
 * A member's alerts about one conversation, guest or team, answer the alert
 * before it, so a mail client that threads by reference keeps them together.
 * Each keeps its own subject: a cancellation says it is a cancellation.
 * Alerts to other recipients, and the guest's own emails, are never its
 * ancestry. An alert about no message (a payout, a task) starts no thread.
 */
async function alertEmailParent(db: DbClient, delivery: GuestThreadDeliveryRow, recipient: string) {
  if (!delivery.message_id) return {}
  const earlier = await queryAll<{ email_json: string; email_message_id: string | null; provider: string }>(db, `
    SELECT d.email_json, d.email_message_id, d.provider FROM messages anchor
    JOIN messages m ON m.conversation_id = anchor.conversation_id
    JOIN guest_thread_deliveries d ON d.message_id = m.id
    WHERE anchor.id = ? AND d.id <> ? AND d.channel = 'email' AND d.purpose = 'owner_alert'
      AND d.email_json IS NOT NULL AND d.status IN ('accepted', 'sent', 'delivered', 'read')
    ORDER BY d.created_at, d.id`, [delivery.message_id, delivery.id])
  const alerts = earlier.map(row => ({ ...row, snapshot: readEmailSnapshot(row.email_json) }))
    .filter(row => row.snapshot.message.to.trim().toLowerCase() === recipient)
  // A log-only alert was never mailed, so it has no RFC identity to answer.
  const references = alerts.flatMap(row => row.provider === 'resend' && row.email_message_id !== null ? [row.email_message_id] : [])
  if (!references.every(isEmailMessageId)) throw new Error('Prior alert email has an invalid RFC Message-ID')
  return references.length ? { inReplyTo: references.at(-1)!, references } : {}
}

/** The one receipt-backed email dispatcher, shared by notifications and replies. */
export async function deliverReceiptEmail(db: DbClient, input: {
  env: ReplyEmailEnv; delivery: GuestThreadDeliveryRow; threadId: string | null; email: EmailInput; guard?: ConversationGuard
}): Promise<GuestThreadDeliveryRow> {
  let delivery = await queryFirst<GuestThreadDeliveryRow & {
    subdomain?: string | null
  }>(db, `
    SELECT d.*, o.subdomain
    FROM guest_thread_deliveries d
    LEFT JOIN messages m ON m.id = d.message_id
    LEFT JOIN activity_entries a ON a.id = d.activity_entry_id
    LEFT JOIN tasks t ON t.id = d.task_id
    LEFT JOIN organization o ON o.id = coalesce(m.organization_id, a.organization_id, t.organization_id)
    WHERE d.id = ?
  `, [input.delivery.id])
  if (!delivery || delivery.message_id !== input.delivery.message_id || delivery.activity_entry_id !== input.delivery.activity_entry_id
    || delivery.task_id !== input.delivery.task_id || delivery.channel !== 'email') throw new Error('Email delivery does not match what it sends')
  // A guest's email is about one message of one conversation; an alert may be about a message, an audited event or a task.
  const message = delivery.message_id ? await queryFirst<{ conversation_id: string; sequence: number }>(db, 'SELECT conversation_id, sequence FROM messages WHERE id = ?', [delivery.message_id]) : null
  if (delivery.message_id && !message) throw new Error(`Email delivery ${delivery.id} names message ${delivery.message_id}, which does not exist`)
  if (input.threadId !== null && message?.conversation_id !== input.threadId) throw new Error('Email delivery does not belong to the targeted conversation')
  const demo = isDemoOrganization(delivery)
  const env = demo ? { ...input.env, EMAIL_DELIVERY_MODE: 'log_only' } : input.env
  if (demo && delivery.provider === 'resend' && !delivery.provider_message_id && !isDeliverySent(delivery)) {
    await execute(db, `UPDATE guest_thread_deliveries SET provider = 'log_only'
      WHERE id = ? AND provider = 'resend' AND provider_message_id IS NULL
      AND status NOT IN ('accepted', 'sent', 'delivered', 'read')`, [delivery.id])
    const updated = await getDeliveryById(db, delivery.id)
    if (!updated) throw new Error('Email delivery disappeared while setting its provider')
    delivery = updated
  }
  if ((!demo || (!isDeliverySent(delivery) && !delivery.provider_message_id))
    && delivery.provider !== (getEmailDeliveryMode(env) === 'provider' ? 'resend' : 'log_only')) {
    throw new Error('Email delivery mode differs from its recorded provider')
  }
  const threaded = input.threadId !== null
  try {
    if (!isDeliverySent(delivery) && !delivery.provider_message_id) {
      if (delivery.email_json === null) {
        const recipient = input.email.to.trim().toLowerCase()
        const ancestry = delivery.purpose === 'owner_alert' ? await alertEmailParent(db, delivery, recipient)
          : threaded ? await conversationEmailParent(db, delivery, input.threadId!, message!.sequence, recipient) : {}
        const snapshot: EmailSnapshot = {
          preparedAt: new Date().toISOString(),
          sender: delivery.provider === 'resend' || input.env.EMAIL_FROM?.trim() ? emailSender(input.env, input.email.fromName) : null,
          message: { ...input.email, ...ancestry },
        }
        // The first contender freezes the complete request. A retry never
        // changes ancestry, subject, recipient, sender, body or attachments.
        // A former participant cannot freeze a destination for the next sender.
        await execute(db, `UPDATE guest_thread_deliveries SET email_json = ? WHERE id = ? AND email_json IS NULL${input.guard
          ? ` AND EXISTS (SELECT 1 FROM conversations c JOIN messages m ON m.conversation_id = c.id
            WHERE m.id = guest_thread_deliveries.message_id AND c.id = ? AND (${input.guard.sql}))` : ''}`,
        [JSON.stringify(snapshot), delivery.id, ...(input.guard ? [input.threadId, ...input.guard.params] : [])])
        const frozen = await getDeliveryById(db, delivery.id)
        if (!frozen) throw new Error('Email delivery disappeared while preparing its request')
        if (input.guard && frozen.email_json === null) throw new MessageStateConflictError('The conversation changed before the email was prepared')
        delivery = frozen
      }
      const snapshot = readEmailSnapshot(delivery.email_json!)
      if (snapshot.message.to.trim().toLowerCase() !== input.email.to.trim().toLowerCase()) throw new Error('Email recipient differs from its recorded delivery')
      // The address and ancestry can take several reads to freeze. Check the
      // sending seat after those reads, immediately before provider dispatch.
      if (input.guard) {
        if (input.threadId === null) throw new Error('A scoped email must name its conversation')
        if (!await queryFirst(db, `SELECT 1 FROM conversations c JOIN messages m ON m.conversation_id = c.id
          JOIN guest_thread_deliveries d ON d.message_id = m.id
          WHERE d.id = ? AND c.id = ? AND (${input.guard.sql})`, [delivery.id, input.threadId, ...input.guard.params])) {
          throw new MessageStateConflictError('The conversation or message changed before the email could be sent')
        }
      }
      // The receipt's id is Resend's idempotency key, so sending it again sends nothing twice.
      // The email's RFC Message-ID arrives with Resend's delivered webhook.
      const result = await sendEmail({ ...env, ...(snapshot.sender ? { EMAIL_FROM: snapshot.sender } : {}) }, { ...snapshot.message, idempotencyKey: delivery.id })
      delivery = await recordDeliveryOutcome(db, {
        deliveryId: delivery.id, status: result.status,
        providerMessageId: result.status === 'sent' ? result.messageId : null,
        error: result.status === 'failed' ? result.error : null,
      })
      if (result.status === 'failed') return delivery
    }
    await execute(db, "UPDATE guest_thread_deliveries SET error = NULL WHERE id = ? AND status IN ('accepted','sent','delivered','read')", [delivery.id])
    const completed = await getDeliveryById(db, delivery.id)
    if (!completed) throw new Error('Email delivery disappeared after dispatch')
    return completed
  } catch (error) {
    if (error instanceof MessageStateConflictError) throw error
    // A send that threw did not send: it is failed with its error, and sending it again reuses
    // the receipt's id as Resend's idempotency key.
    await recordDeliveryOutcome(db, { deliveryId: delivery.id, status: 'failed', error: error instanceof Error ? error.message : String(error) })
    throw error
  }
}

/** What one send is of: a message, an audited event, or a task. */
export type DeliverySubject = { messageId: string } | { activityEntryId: string } | { taskId: string }

export async function createDeliveryReceipt(
  db: DbClient,
  input: {
    subject: DeliverySubject
    channel: GuestThreadDeliveryChannel
    provider: GuestThreadDeliveryProvider
    purpose: GuestThreadDeliveryPurpose
    idempotencyKey: string
  },
): Promise<GuestThreadDeliveryRow & { created: boolean }> {
  const id = input.idempotencyKey
  const now = new Date().toISOString()
  const inserted = await execute(db, `
      INSERT INTO guest_thread_deliveries
        (id, message_id, activity_entry_id, task_id, channel, provider, purpose, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
      ON CONFLICT(id) DO NOTHING
    `, [
      id,
      'messageId' in input.subject ? input.subject.messageId : null,
      'activityEntryId' in input.subject ? input.subject.activityEntryId : null,
      'taskId' in input.subject ? input.subject.taskId : null,
      input.channel,
      input.provider,
      input.purpose,
      now,
      now,
    ])

  const delivery = await getDeliveryById(db, id)
  if (!delivery) throw new Error('Failed to load created guest thread delivery')
  return { ...delivery, created: inserted.meta.changes === 1 }
}

export async function getDeliveryById(db: DbClient, id: string): Promise<GuestThreadDeliveryRow | null> {
  return await queryFirst<GuestThreadDeliveryRow>(db, `
    SELECT * FROM guest_thread_deliveries WHERE id = ? LIMIT 1
  `, [id])
}

export async function getDeliveryByProviderMessageId(
  db: DbClient,
  provider: Exclude<GuestThreadDeliveryProvider, 'log_only'>,
  providerMessageId: string,
): Promise<GuestThreadDeliveryRow | null> {
  return await queryFirst<GuestThreadDeliveryRow>(db, `
    SELECT * FROM guest_thread_deliveries
    WHERE provider = ? AND provider_message_id = ?
    LIMIT 1
  `, [provider, providerMessageId])
}

/**
 * Provider delivery stages in the order they can only move forward. Meta sends
 * accepted/sent/delivered/read; Resend events project onto sent/delivered.
 * Webhooks are not ordered, so a later call for the same provider message must
 * never regress a stage already observed.
 */
const DELIVERY_STATUS_RANK: Partial<Record<GuestThreadDeliveryStatus, number>> = {
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
}

/**
 * Whether a provider-reported status moves a delivery forward.
 *
 * `failed` is terminal: once recorded nothing overwrites it, and it never
 * clobbers an already-recorded `delivered`/`read` — a late failure report for
 * a message that arrived is not the message's state. A repeat of the current
 * status is not a change.
 */
export function compareDeliveryStatus(current: string | null, incoming: GuestThreadDeliveryStatus): boolean {
  if (!current) return true
  if (current === 'failed') return false
  if (incoming === 'failed') return current !== 'delivered' && current !== 'read'
  const currentRank = DELIVERY_STATUS_RANK[current as GuestThreadDeliveryStatus] ?? 0
  const incomingRank = DELIVERY_STATUS_RANK[incoming] ?? 0
  return incomingRank > currentRank
}

/** compareDeliveryStatus over the stored status, so the write itself decides: two webhooks racing on one delivery cannot regress it. */
const STORED_STATUS_RANK = `CASE status ${Object.entries(DELIVERY_STATUS_RANK).map(([status, rank]) => `WHEN '${status}' THEN ${rank}`).join(' ')} ELSE 0 END`

/** Applies a provider-reported status to one delivery, forward only. Returns whether the stored status changed. */
export async function advanceDeliveryStatus(
  db: DbClient,
  delivery: { id: string; status: string },
  incoming: GuestThreadDeliveryStatus,
  error: string | null,
): Promise<boolean> {
  if (!compareDeliveryStatus(delivery.status, incoming)) return false
  const result = await execute(db, `UPDATE guest_thread_deliveries SET status = ?, error = ?, updated_at = ? WHERE id = ? AND (status IS NULL OR (status <> 'failed'
      AND CASE WHEN ? = 'failed' THEN status NOT IN ('delivered', 'read') ELSE ? > ${STORED_STATUS_RANK} END))`,
    [incoming, error, new Date().toISOString(), delivery.id, incoming, DELIVERY_STATUS_RANK[incoming] ?? 0])
  return result.meta.changes > 0
}

/** A concurrent Try again that another request is already making. */
export class DeliveryAlreadyResentError extends HTTPError {
  constructor() {
    super({ statusCode: 409, message: 'This message was already sent again.', data: { code: 'DELIVERY_ALREADY_RESENT', field: 'delivery' } })
  }
}

/**
 * A person's Send again on a reply a provider refused: of the requests that read
 * the same failed receipt, one makes the send. The receipt is pending with the
 * failure it retries until that send's outcome is written, which keeps its mark.
 */
export async function claimFailedDelivery(db: DbClient, receipt: Pick<GuestThreadDeliveryRow, 'id' | 'updated_at'>): Promise<boolean> {
  const claimed = await execute(db, `UPDATE guest_thread_deliveries SET status = 'pending', updated_at = ?
    WHERE id = ? AND status = 'failed' AND provider_message_id IS NULL AND updated_at = ?`, [new Date().toISOString(), receipt.id, receipt.updated_at])
  return claimed.meta.changes === 1
}

/** A recipient's attempts share their receipt's ID: each email sent again adds `:again:` and its own. */
const recipientSql = (id: string) => `CASE WHEN substr(${id}, -43, 7) = ':again:' THEN substr(${id}, 1, length(${id}) - 43) ELSE ${id} END`
export const supersededDeliverySql = (d: string) => `EXISTS (SELECT 1 FROM guest_thread_deliveries again WHERE again.message_id = ${d}.message_id
  AND again.rowid > ${d}.rowid AND ${recipientSql('again.id')} = ${recipientSql(`${d}.id`)})`

/** A reply's deliveries to the guest: a member's own, or one the outbox sent. Alerts to the business are not the message's delivery. */
export const REPLY_PURPOSES_SQL = "('member_reply', 'scheduled_message')"

/**
 * Whether this delivery is a failure still waiting on the business, the "!" of
 * iOS Messages: not sent again, not dismissed, and no later message on the same
 * channel was accepted (in a class or date's conversation, to the same address)
 * or written by the business on that channel itself and mirrored here.
 */
export const markedDeliverySql = (d: string) => `(${d}.purpose IN ${REPLY_PURPOSES_SQL}
  AND (${d}.status = 'failed' OR (${d}.status = 'pending' AND ${d}.error IS NOT NULL)) AND ${d}.dismissed_at IS NULL
  AND NOT ${supersededDeliverySql(d)}
  AND NOT EXISTS (SELECT 1 FROM messages failed
    JOIN conversations held ON held.id = failed.conversation_id
    JOIN messages later ON later.conversation_id = failed.conversation_id AND later.sequence > failed.sequence
    JOIN guest_thread_deliveries accepted ON accepted.message_id = later.id
    WHERE failed.id = ${d}.message_id AND accepted.purpose IN ${REPLY_PURPOSES_SQL} AND accepted.channel = ${d}.channel
      AND accepted.status IN ('accepted', 'sent', 'delivered', 'read')
      AND (held.kind <> 'session' OR json_extract(accepted.email_json, '$.message.to') = json_extract(${d}.email_json, '$.message.to')))
  AND NOT EXISTS (SELECT 1 FROM messages failed
    JOIN messages answered ON answered.conversation_id = failed.conversation_id AND answered.sequence > failed.sequence
    WHERE failed.id = ${d}.message_id AND answered.event_name = '${MIRRORED_EVENT}' AND answered.author_kind = 'member' AND answered.channel = ${d}.channel
      AND julianday(COALESCE(json_extract(answered.payload_json, '$.provider_inserted_at'), answered.occurred_at)) > julianday(failed.occurred_at)))`

/**
 * The Blawby delivery status a Resend email event means, or null for an
 * event that says nothing about whether the message arrived. A complaint is
 * a delivered message; the complaint itself is Resend's to keep.
 */
function resendProjectedStatus(event: WebhookEventPayload): GuestThreadDeliveryStatus | null {
  switch (event.type) {
    case 'email.sent': return 'sent'
    case 'email.delivered': return 'delivered'
    case 'email.complained': return 'delivered'
    case 'email.failed':
    case 'email.bounced':
    case 'email.suppressed': return 'failed'
    default: return null
  }
}

function resendFailureReason(event: WebhookEventPayload): string | null {
  switch (event.type) {
    case 'email.failed': return `Resend failed: ${event.data.failed.reason}`
    case 'email.bounced': return `Resend bounced (${event.data.bounce.type}): ${event.data.bounce.message}`
    case 'email.suppressed': return `Resend suppressed (${event.data.suppressed.type}): ${event.data.suppressed.message}`
    default: return null
  }
}

/**
 * Projects one verified Resend email event onto the guest-thread delivery it
 * belongs to. Events for mail that is not a guest-thread delivery — every
 * Broadcast recipient among them — match nothing and change nothing: their
 * analytics, bounces, complaints and suppressions are Resend's. A delivery
 * that moves forward republishes its thread to open inboxes.
 */
export async function applyResendEmailEvent(
  db: DbClient,
  env: CloudflareEnv,
  event: WebhookEventPayload,
): Promise<'ignored' | 'no_delivery' | 'advanced' | 'unchanged'> {
  const status = resendProjectedStatus(event)
  if (!status || !('email_id' in event.data)) return 'ignored'
  const delivery = await getDeliveryByProviderMessageId(db, 'resend', event.data.email_id)
  if (!delivery) return 'no_delivery'
  if (!isEmailMessageId(event.data.message_id)) throw new Error('Resend webhook has no valid RFC Message-ID')
  if (delivery.email_message_id && delivery.email_message_id !== event.data.message_id) throw new Error('Resend webhook Message-ID differs from its delivery')
  const identity = await execute(db, `UPDATE guest_thread_deliveries SET email_message_id = ?,
    error = CASE WHEN status IN ('accepted','sent','delivered','read') THEN NULL ELSE error END
    WHERE id = ? AND (email_message_id IS NULL OR email_message_id = ?)`, [event.data.message_id, delivery.id, event.data.message_id])
  if (!identity.meta.changes) throw new Error('Email delivery RFC identity changed during webhook processing')
  const advanced = await advanceDeliveryStatus(db, delivery, status, status === 'failed' ? resendFailureReason(event) : null)
  // A redelivered failure still owes its alert: the first delivery may have thrown after the status was written.
  if (!advanced && !(status === 'failed' && delivery.status === 'failed' && !await queryFirst(db,
    `SELECT 1 FROM guest_thread_deliveries d WHERE d.id = ? AND ${supersededDeliverySql('d')}`, [delivery.id]))) return 'unchanged'
  if (delivery.message_id) {
    const message = await queryFirst<{ conversation_id: string; organization_id: string; sequence: number; author_user_id: string | null }>(
      db, 'SELECT conversation_id, organization_id, sequence, author_user_id FROM messages WHERE id = ?', [delivery.message_id])
    if (!message) throw new Error(`Message ${delivery.message_id} for delivery ${delivery.id} not found`)
    const publication = publishConversationEvent(env, db, { conversationId: message.conversation_id, type: 'MESSAGE_UPDATE', chat: true, message: { id: delivery.message_id, sequence: message.sequence } })
    if (status === 'failed' && delivery.purpose === 'scheduled_message' && message.author_user_id === null) {
      const messageId = delivery.message_id
      const notification = import('~/server/utils/notifications')
      const outcomes = await Promise.allSettled([publication, notification.then(({ notifyMessageNotDelivered }) => notifyMessageNotDelivered(env, db, message.organization_id, { messageId }))])
      const { raiseSettledFailures } = await notification
      raiseSettledFailures('Automatic email failure', messageId, outcomes, ['publish conversation change', 'notify responsible members'])
    } else {
      await publication
    }
  }
  return advanced ? 'advanced' : 'unchanged'
}

/**
 * Writes a send's outcome onto its receipt. A receipt that already reached the
 * provider keeps its state: a duplicate send Resend refused is not this email's
 * outcome, and a webhook may already have moved it on.
 */
export async function recordDeliveryOutcome(
  db: DbClient,
  input: {
    deliveryId: string
    status: Exclude<GuestThreadDeliveryStatus, 'pending'>
    providerMessageId?: string | null
    error?: string | null
  },
  more: BatchQuery[] = [],
): Promise<GuestThreadDeliveryRow> {
  const results = await executeBatch(db, [{
    query: `UPDATE guest_thread_deliveries
      SET status = ?, provider_message_id = COALESCE(?, provider_message_id), error = ?, dismissed_at = NULL, updated_at = ?
      WHERE id = ? AND status NOT IN ('accepted', 'sent', 'delivered', 'read')
        ${input.status === 'skipped' ? "AND (purpose <> 'owner_alert' OR channel <> 'email' OR (status = 'pending' AND provider_message_id IS NULL))" : ''}`,
    params: [input.status, input.providerMessageId ?? null, input.error ?? null, new Date().toISOString(), input.deliveryId],
  }, ...more, {
    query: 'SELECT * FROM guest_thread_deliveries WHERE id = ?', params: [input.deliveryId],
  }], { operation: 'Record delivery outcome' })
  const updated = results.at(-1)?.results[0] as GuestThreadDeliveryRow | undefined
  if (!updated) throw new Error('Guest thread delivery not found')
  return updated
}

const latestAttemptQuery = (original: Pick<GuestThreadDeliveryRow, 'id' | 'message_id'>): BatchQuery => {
  const prefix = `${original.id}:again:`
  return { query: 'SELECT * FROM guest_thread_deliveries WHERE message_id = ? AND (id = ? OR SUBSTR(id, 1, ?) = ?) ORDER BY rowid DESC LIMIT 1',
    params: [original.message_id, original.id, prefix.length, prefix] }
}

/** The newest attempt at one recipient's email. */
export async function latestEmailAttempt(db: DbClient, original: Pick<GuestThreadDeliveryRow, 'id' | 'message_id'>): Promise<GuestThreadDeliveryRow> {
  const { query, params } = latestAttemptQuery(original)
  const current = await queryFirst<GuestThreadDeliveryRow>(db, query, params)
  if (!current) throw new Error('Failed email delivery could not be read')
  return current
}

/**
 * Record a new send only when a person retries a failed email that Resend already knows, or corrects its address.
 * The new attempt carries the failure it retries until its own outcome is written.
 */
async function emailReplyAttempt(db: DbClient, original: GuestThreadDeliveryRow, to: string, resend: boolean) {
  // A retry whose outcome is not written yet is the other request's send.
  if (resend && original.status === 'pending' && original.error) throw new DeliveryAlreadyResentError()
  if (original.status !== 'failed') return original
  const current = await latestEmailAttempt(db, original)
  if (resend && current.status === 'pending' && current.error) throw new DeliveryAlreadyResentError()
  if (!resend || current.status !== 'failed') return current
  const sameAddress = current.email_json === null || readEmailSnapshot(current.email_json).message.to.trim().toLowerCase() === to.trim().toLowerCase()
  if (current.provider_message_id === null && sameAddress) return current
  return newEmailAttempt(db, original, current)
}

/** One more attempt at a recipient's email, written with what its content needs; a second request for the same attempt writes nothing. */
async function newEmailAttempt(db: DbClient, original: GuestThreadDeliveryRow, current: GuestThreadDeliveryRow, writes: (attempt: string) => BatchQuery[] = () => []) {
  const now = new Date().toISOString()
  const id = `${original.id}:again:${crypto.randomUUID()}`
  const latest = latestAttemptQuery(original)
  const [created] = await executeBatch(db, [{
    query: `INSERT INTO guest_thread_deliveries (id, message_id, channel, provider, purpose, status, error, created_at, updated_at)
      SELECT ?, message_id, channel, provider, purpose, 'pending', error, ?, ? FROM (${latest.query}) WHERE id = ? AND status = ?`,
    params: [id, now, now, ...latest.params ?? [], current.id, current.status],
  }, ...writes(id)], { operation: 'Send an email again' })
  if (created!.meta.changes !== 1) throw new DeliveryAlreadyResentError()
  const delivery = await getDeliveryById(db, id)
  if (!delivery) throw new Error('The new email attempt could not be read')
  return delivery
}

/**
 * The attempt that sends an unsent email again with newly written content, such as a link that has since expired, or the attempt that
 * already went out. Resend accepts one body per idempotency key, so new content is always a new attempt.
 */
export async function rewrittenEmailAttempt(db: DbClient, original: GuestThreadDeliveryRow, writes?: (attempt: string) => BatchQuery[]) {
  const current = await latestEmailAttempt(db, original)
  if (isDeliverySent(current)) return current
  if (current.status === 'pending' && current.error) throw new DeliveryAlreadyResentError()
  return newEmailAttempt(db, original, current, writes)
}

/**
 * Sends a guest-thread email once. A receipt that already reached Resend is
 * returned as it is; anything else is sent under the receipt's id, which is
 * the Resend idempotency key, so a repeated request cannot send it twice.
 */
export async function deliverGuestThreadEmail(
  db: DbClient,
  input: {
    delivery: GuestThreadDeliveryRow
    env: ReplyEmailEnv
    to: string
    fromName: string
    email: { subject: string; html: string; text: string }
    conversationId: string
    guard?: ConversationGuard
    /** Reply operations supply whether a person requested a resend. Event deliveries omit this. */
    resend?: boolean
  },
): Promise<GuestThreadDeliveryRow> {
  if (input.delivery.channel !== 'email') throw new Error('Delivery channel is not email')
  if (!input.delivery.message_id) throw new Error('A guest email is about a message')
  if (isDeliverySent(input.delivery) && !input.delivery.error) return input.delivery
  const delivery = await emailReplyAttempt(db, input.delivery, input.to, input.resend === true)
  if (input.resend === false && delivery.status === 'failed') return delivery
  return deliverReceiptEmail(db, {
    delivery, env: input.env, threadId: input.conversationId, guard: input.guard,
    email: {
      to: input.to, fromName: input.fromName,
      subject: input.email.subject, html: input.email.html, text: input.email.text, emailPurpose: 'transactional',
      replyTo: await buildReplyToAddress(input.env, input.delivery.message_id, { kind: 'guest' }),
    },
  })
}

/**
 * Every delivery this thread produced, newest first. The thread is the only
 * place that knows a message went out over WhatsApp rather than email, so the
 * detail view reads all of them from here and decides what to show; a query
 * that returned failures alone is why a successful send had no channel on it.
 */
export function threadDeliveriesQuery(threadId: string, messageIds?: string[], purpose?: GuestThreadDeliveryPurpose): BatchQuery {
  return { query: `
    SELECT ${messageIds ? HISTORY_DELIVERY_COLUMNS : 'd.*'} FROM guest_thread_deliveries d
    JOIN messages m ON m.id = d.message_id
    WHERE m.conversation_id = ? ${messageIds ? 'AND m.id IN (SELECT value FROM json_each(?))' : ''}
      ${purpose ? 'AND d.purpose = ?' : ''}
    ORDER BY ${purpose ? 'd.created_at, d.id' : 'd.created_at DESC'}
  `, params: [threadId, ...(messageIds ? [d1JsonStringSet(messageIds)] : []), ...(purpose ? [purpose] : [])] }
}

export const HISTORY_DELIVERY_FIELDS = ['id', 'message_id', 'channel', 'provider', 'purpose', 'status', 'error', 'created_at', 'updated_at'] as const satisfies (keyof GuestThreadDeliveryRow)[]
/** What a transcript reads of a delivery beside its columns: whether it is still marked, and whether a later attempt replaced it. */
export const HISTORY_DELIVERY_STATE = ['marked', 'superseded'] as const
export const HISTORY_DELIVERY_COLUMNS = [...HISTORY_DELIVERY_FIELDS.map(field => `d.${field}`), `${markedDeliverySql('d')} AS marked`, `${supersededDeliverySql('d')} AS superseded`].join(', ')
export type HistoryDelivery = Pick<GuestThreadDeliveryRow, typeof HISTORY_DELIVERY_FIELDS[number]> & Record<typeof HISTORY_DELIVERY_STATE[number], number>

/** Enrich a page of messages in one D1 call after the page reveals its IDs. */
export async function readConversationEnrichment(db: DbClient, env: MediaLinkEnv, messageIds: string[], authorIds: string[], receipts: BatchQuery | null = null) {
  const photoQuery = messageIds.length ? messagePhotosQuery(messageIds) : null
  const authorQuery = authorIds.length ? {
    query: 'SELECT id, name FROM user WHERE id IN (SELECT value FROM json_each(?))',
    params: [d1JsonStringSet(authorIds)],
  } : null
  const batch = [photoQuery, authorQuery, receipts].filter(query => query !== null)
  const results = batch.length ? await executeBatch(db, batch, { operation: 'Read conversation enrichment' }) : []
  const photos = photoQuery ? results.shift()!.results as MessagePhotoRow[] : []
  const actors = authorQuery ? results.shift()!.results as { id: string; name: string }[] : []
  const deliveries = receipts ? results.shift()!.results as HistoryDelivery[] : []
  return { photos: await groupMessagePhotos(env, photos), actors, deliveriesByMessage: groupMessageDeliveries(deliveries) }
}

export function groupMessageDeliveries(deliveries: HistoryDelivery[]) {
  const deliveriesByMessage = new Map<string, HistoryDelivery[]>()
  for (const delivery of deliveries) {
    if (!delivery.message_id) throw new Error(`Message delivery ${delivery.id} names no message`)
    const attempts = deliveriesByMessage.get(delivery.message_id)
    if (attempts) attempts.push(delivery)
    else deliveriesByMessage.set(delivery.message_id, [delivery])
  }
  return deliveriesByMessage
}


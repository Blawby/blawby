import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam, readBody } from 'nitro/h3'
import { queryFirst } from '~/server/db'
import { applicationLocale } from '~/server/utils/localization'
import { conversationIdParam } from '~/server/utils/conversation-request'

// Conversation operations here; booking status changes use the versioned booking API.
import { jsonResponse } from '~/server/utils/api-response'
import { memberConversation } from '~/server/utils/dashboard-guest-threads'
import { moderateGuestThread, operationDedupeKey, sendGuestThreadReply, sendScheduledGuestReply } from '~/server/domain/guest-threads/operations'
import { assertConversationOperation } from '~/server/domain/send-conversation-message'
import { publishConversationEvent } from '~/server/cloudflare/guest-inbox-events'
import { MEMBER_REPLY_EVENT, SCHEDULED_MESSAGE_EVENT, appendChatMessage, messageChangesToday } from '~/server/domain/conversations'
import { assertRoleAllows } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { resendScheduledGuestMessage } from '~/server/domain/scheduled-guest-messages'
import { finishSocialAutomaticReply } from '~/server/domain/guest-messaging'
import { deliverSessionReply } from '~/server/domain/session-conversations'
import { DeliveryAlreadyResentError } from '~/server/domain/guest-threads/deliveries'
import { sendFailureSentence } from '~/server/domain/guest-threads/inbox'

export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  const threadId = conversationIdParam(event)
  const action = getRouterParam(event, 'action')
  if (!organizationId || !threadId || !action) return jsonResponse({ error: 'Missing params', code: 'VALIDATION_ERROR', field: 'params' }, { status: 400 })
  if (action !== 'retry' && action !== 'report' && action !== 'block' && action !== 'unblock') {
    return jsonResponse({ error: `Unknown action "${action}"`, code: 'UNKNOWN_ACTION', field: 'action' }, { status: 400 })
  }

  const { env, db, principal, conversation } = await memberConversation(event, organizationId, threadId, true)

  const body = await readBody<unknown>(event)
  const field = (name: string) => {
    const value = body && typeof body === 'object' && name in body ? Reflect.get(body, name) : undefined
    return typeof value === 'string' ? value : undefined
  }
  const headerKey = (event.req.headers.get('idempotency-key')) || (event.req.headers.get('x-idempotency-key'))
  const idempotencyKey = field('idempotency_key') || headerKey || undefined

  if (!idempotencyKey) {
    return jsonResponse({ error: 'Idempotency key is required', code: 'MISSING_IDEMPOTENCY_KEY', field: 'idempotency_key' }, { status: 400 })
  }

  // "Try again" on a reply that did not reach the guest is that same reply sent
  // again under its own idempotency key, so a send that did land is not repeated.
  // An automatic message is sent again as its outbox row's Resend.
  if (action === 'retry') {
    const messageId = field('message_id')
    const entry = messageId ? await queryFirst<{ id: string; body: string | null; dedupe_key: string; event_name: string; channel: string; photos: number; scheduled_id: string | null }>(db, `SELECT e.id, e.body, e.dedupe_key, e.event_name, e.channel,
        (SELECT COUNT(*) FROM media_placements mp WHERE mp.owner_type = 'message' AND mp.owner_id = e.id AND mp.slot = 'attachments' AND mp.status = 'active') AS photos,
        (SELECT s.id FROM scheduled_guest_messages s WHERE s.organization_id = e.organization_id AND s.message_id = e.id AND s.author_user_id IS NULL) AS scheduled_id
      FROM messages e WHERE e.id = ? AND e.conversation_id = ? AND e.event_name IN ('${MEMBER_REPLY_EVENT}', '${SCHEDULED_MESSAGE_EVENT}')`, [messageId, conversation.id]) : null
    if (entry?.event_name === SCHEDULED_MESSAGE_EVENT && entry.scheduled_id !== null) {
      const locale = applicationLocale(event)
      const resent = await resendScheduledGuestMessage(db, env, await stayAccessFor(principal), entry.scheduled_id).catch((error: unknown) => {
        if (error instanceof DeliveryAlreadyResentError) assertConversationOperation({ ok: false, status: 409, reason: 'already_resent' }, locale)
        throw error
      })
      // The sentence is what the person reads; the recorded reason goes to the error report.
      if (resent.status === 'failed') {
        throw new HTTPError({ statusCode: 502, message: sendFailureSentence(locale, resent.error_code, entry.channel), data: { code: resent.error_code, field: resent.error_field }, cause: new Error(resent.reason ?? undefined) })
      }
      return jsonResponse({ message: { id: entry.id } })
    }
    const prefix = operationDedupeKey({ threadId, idempotencyKey: '' })
    if (!entry || !entry.dedupe_key.startsWith(prefix)) return jsonResponse({ error: 'That reply is not in this conversation', code: 'MESSAGE_NOT_FOUND', field: 'message_id' }, { status: 404 })
    const retry = { threadId, organizationId, body: entry.body ?? '', retryMessageId: entry.id, retryPhotoCount: entry.photos, idempotencyKey: entry.dedupe_key.slice(prefix.length), env }
    let outcome
    if (entry.event_name === SCHEDULED_MESSAGE_EVENT) {
      if (entry.channel !== 'instagram' && entry.channel !== 'facebook') return jsonResponse({ error: 'That message is not in this conversation', code: 'MESSAGE_NOT_FOUND', field: 'message_id' }, { status: 404 })
      await assertRoleAllows({ ...principal, permissions: { operations: ['update'] } })
      outcome = (await sendScheduledGuestReply(db, retry)).outcome
    } else if (conversation.kind === 'session') {
      outcome = await deliverSessionReply(db, { ...retry, conversation, actorUserId: principal.userId, photos: [] }, appendChatMessage).catch((error: unknown) => {
        if (error instanceof DeliveryAlreadyResentError) return { ok: false as const, status: 409 as const, reason: 'already_resent' as const }
        throw error
      })
    } else {
      outcome = await sendGuestThreadReply(db, { ...retry, conversation, actorUserId: principal.userId })
    }
    const message = outcome.ok ? { id: outcome.message.id, sequence: outcome.message.sequence } : undefined
    if (outcome.ok || outcome.reason === 'delivery_failed') {
      await publishConversationEvent(env, db, { conversationId: threadId, message, type: 'MESSAGE_UPDATE', chat: !messageChangesToday(conversation, 'member') || undefined })
    }
    // After the private reply is published, so a public reply that fails does not hide that it was sent.
    if (outcome.ok && entry.event_name === SCHEDULED_MESSAGE_EVENT && await finishSocialAutomaticReply(db, env, outcome.message)) {
      await publishConversationEvent(env, db, { conversationId: threadId, type: 'MESSAGE_UPDATE', chat: true })
    }
    assertConversationOperation(outcome, applicationLocale(event), entry.channel)
    return jsonResponse({ message })
  }

  // The change is not done until the open inboxes have been told about it.
  const outcome = await moderateGuestThread(db, { conversation, action, actorUserId: principal.userId, idempotencyKey, reason: field('reason'), env })
  assertConversationOperation(outcome, applicationLocale(event))
  await publishConversationEvent(env, db, { conversationId: threadId, type: 'MESSAGE_UPDATE' })
  return jsonResponse({})
})

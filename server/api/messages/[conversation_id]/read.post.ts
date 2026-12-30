import { defineHandler } from 'nitro'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { conversationRequest } from '~/server/utils/conversation-request'
import { markConversationRead, participantGuard } from '~/server/domain/conversations'
import { publishConversationAck, publishConversationEvent } from '~/server/cloudflare/guest-inbox-events'

export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { db, env, user, conversation, role } = await conversationRequest(event)
  const body = await readStrictBody<{ message_id?: string | null }>(event, { message_id: 'nullable-string' })
  const { moved, ...read } = await markConversationRead(db, { organizationId: conversation.organization_id, conversationId: conversation.id, userId: user.id, guard: participantGuard('c', user.id, role), throughMessageId: body.message_id })
  await publishConversationAck(env, { organizationId: conversation.organization_id, conversationId: conversation.id, targetUserId: user.id })
  // A team message's receipt says who has read it, so its sender's open conversation reads it again.
  if (moved && conversation.kind === 'team') await publishConversationEvent(env, db, { conversationId: conversation.id, type: 'MESSAGE_UPDATE', conversation, chat: true })
  return jsonResponse(read)
})

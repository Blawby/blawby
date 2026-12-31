import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { conversationRequest } from '~/server/utils/conversation-request'
import { conversationAccessDenied } from '~/server/domain/conversations'
import { dismissNotDelivered } from '~/server/domain/guest-threads/repository'
import { publishConversationEvent } from '~/server/cloudflare/guest-inbox-events'

export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { db, env, user, conversation, role } = await conversationRequest(event)
  if (role !== 'member' || conversation.kind === 'team') conversationAccessDenied()
  const result = await dismissNotDelivered(db, { organizationId: conversation.organization_id, conversationId: conversation.id, userId: user.id })
  await publishConversationEvent(env, db, { conversationId: conversation.id, type: 'MESSAGE_UPDATE', chat: true })
  return jsonResponse(result)
})

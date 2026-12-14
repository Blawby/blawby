import { defineHandler } from 'nitro'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { conversationRequest } from '~/server/utils/conversation-request'
import { setConversationSeat } from '~/server/domain/guest-threads/repository'
import { publishConversationAck } from '~/server/cloudflare/guest-inbox-events'

/** A member mutes or stars a conversation for themselves alone; a guest has no seat to set and is refused as not finding it. */
export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { db, env, user, conversation } = await conversationRequest(event)
  const body = await readStrictBody<{ muted_at?: boolean; starred_at?: boolean }>(event, { muted_at: 'boolean', starred_at: 'boolean' })
  const seat = await setConversationSeat(db, { organizationId: conversation.organization_id, conversationId: conversation.id, userId: user.id, ...body })
  await publishConversationAck(env, { organizationId: conversation.organization_id, conversationId: conversation.id, targetUserId: user.id })
  return jsonResponse(seat)
})

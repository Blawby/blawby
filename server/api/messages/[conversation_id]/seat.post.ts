import { defineHandler } from 'nitro'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { conversationRequest } from '~/server/utils/conversation-request'
import { conversationAccessDenied, participantGuard } from '~/server/domain/conversations'
import { setConversationSeat } from '~/server/domain/guest-threads/repository'
import { publishConversationAck } from '~/server/cloudflare/guest-inbox-events'

/** A member mutes or stars a conversation for themselves alone: `muted_at` or `starred_at` true sets it now, false clears it. */
export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { db, env, user, conversation, role } = await conversationRequest(event)
  if (role !== 'member') conversationAccessDenied()
  const body = await readStrictBody<{ muted_at?: boolean; starred_at?: boolean }>(event, { muted_at: 'boolean', starred_at: 'boolean' })
  const seat = await setConversationSeat(db, { organizationId: conversation.organization_id, conversationId: conversation.id, userId: user.id, guard: participantGuard('c', user.id, role), ...body })
  await publishConversationAck(env, { organizationId: conversation.organization_id, conversationId: conversation.id, targetUserId: user.id })
  return jsonResponse(seat)
})

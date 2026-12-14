import { defineHandler, HTTPError } from 'nitro'
import { executeBatch } from '~/server/db'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { conversationRequest } from '~/server/utils/conversation-request'
import { conversationAccessDenied, participantGuard, seatFlagQuery } from '~/server/domain/conversations'
import { publishConversationAck } from '~/server/cloudflare/guest-inbox-events'

/** A member mutes or stars a conversation for themselves alone: `{ muted }` or `{ starred }`, one per request. */
export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { db, env, user, conversation, role } = await conversationRequest(event)
  if (role !== 'member') conversationAccessDenied()
  const body = await readStrictBody<{ muted?: boolean; starred?: boolean }>(event, { muted: 'boolean', starred: 'boolean' })
  const flags = (['muted', 'starred'] as const).filter(flag => typeof body[flag] === 'boolean')
  if (flags.length !== 1) throw new HTTPError({ statusCode: 422, message: 'Specify muted or starred', data: { code: 'INVALID_BODY_FIELD', field: 'muted' } })
  const flag = flags[0]!
  const on = body[flag]!
  const [written] = await executeBatch(db, [seatFlagQuery({ organizationId: conversation.organization_id, conversationId: conversation.id, userId: user.id,
    flag, on, guard: participantGuard('c', user.id, role), now: new Date().toISOString() })], { operation: on ? `Set conversation ${flag}` : `Clear conversation ${flag}` })
  if (!written?.meta?.changes) conversationAccessDenied()
  await publishConversationAck(env, { organizationId: conversation.organization_id, conversationId: conversation.id, targetUserId: user.id })
  return jsonResponse({ [flag]: on })
})

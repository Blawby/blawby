import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { applicationLocale } from '~/server/utils/localization'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { readScheduledMessagesScreen } from '~/server/utils/inbox-screen'
import { listScheduledGuestMessages } from '~/server/domain/guest-messaging'
import { messageText, messagingError, parseMessageListQuery } from '~/server/domain/guest-message-schedule'

export default defineHandler(async (event) => {
  const query = getQuery(event)
  if (query.path !== undefined) {
    if (Object.keys(query).some(key => key !== 'path')) messagingError(400, 'INVALID_MESSAGING_QUERY', 'Choose a single document path', 'path')
    return jsonResponse(await readScheduledMessagesScreen(event, query.path), { headers: { 'cache-control': 'private, no-store' } })
  }
  const page = parseMessageListQuery(query, ['conversation_id', 'product_id'])
  if ('conversation_id' in query && (typeof query.conversation_id !== 'string' || !query.conversation_id.trim())) messagingError(400, 'INVALID_MESSAGING_QUERY', 'conversation_id must identify a guest conversation', 'conversation_id')
  const conversationId = typeof query.conversation_id === 'string' ? query.conversation_id : null
  const productId = 'product_id' in query ? messageText(query.product_id, 'product_id', 200) : null
  const { db, env, organization } = await readDashboardMemberResources(event)
  return jsonResponse(await listScheduledGuestMessages(db, memberAccessPrincipal(organization, { env, event }), page, conversationId, productId, applicationLocale(event)))
})

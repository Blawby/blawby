import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { applicationLocale } from '~/server/utils/localization'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { readScheduledMessagesScreen } from '~/server/utils/inbox-screen'
import { prepareScheduledGuestMessageList, type ScheduledGuestMessageRow } from '~/server/domain/guest-messaging'
import { messageText, messagingError, parseMessageListQuery } from '~/server/domain/guest-message-schedule'
import { conversationAccessDenied, conversationAccessQuery, type ConversationAccessRow } from '~/server/domain/conversations'
import { stayAccessFor } from '~/server/domain/stays'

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
  const plan = prepareScheduledGuestMessageList(page, conversationId, productId)
  const { env, organization, rows } = await readDashboardMemberResources(event, undefined, [
    plan.statement,
    ...(conversationId === null ? [] : [conversationAccessQuery({ query: BATCH_VIEWER.user }, conversationId, { query: BATCH_VIEWER.organization })]),
  ])
  await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  if (conversationId !== null) {
    const conversation = rows[1]!.results[0] as ConversationAccessRow | undefined
    if (!conversation || conversation.kind === 'team') conversationAccessDenied()
  }
  return jsonResponse(plan.read(rows[0]!.results as ScheduledGuestMessageRow[], applicationLocale(event)))
})

import { defineHandler } from 'nitro'
import { executeBatch, type BatchQuery } from '~/server/db'
import { prepareConversationDetails } from '~/server/domain/guest-threads/inbox'
import { jsonResponse } from '~/server/utils/api-response'
import { dashboardSessionUserQuery, type DashboardAuthRead } from '~/server/utils/auth'
import { conversationIdParam, messageSession } from '~/server/utils/conversation-request'

export default defineHandler(async event => {
  const prepare = (user: string | BatchQuery) => prepareConversationDetails(conversationIdParam(event), user)
  let plan: ReturnType<typeof prepare> | undefined
  const document: DashboardAuthRead = { queries(token) { plan = prepare(dashboardSessionUserQuery(token)); return plan.queries } }
  const { db, env, user } = await messageSession(event, document)
  plan ??= prepare(user.id)
  const rows = document.results ?? await executeBatch(db, plan.queries, { operation: 'Read conversation details' })
  return jsonResponse(await plan.read(env, rows), { headers: { 'cache-control': 'private, no-store' } })
})

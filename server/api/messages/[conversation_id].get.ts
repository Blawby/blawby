import { applicationLocale } from '~/server/utils/localization'
import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { conversationIdParam, messageSession } from '~/server/utils/conversation-request'
import { parseTranscriptWindow } from '~/server/domain/conversations'
import { loadConversationPage } from '~/server/domain/conversation-history'
import { viewerTimeZone } from '~/server/utils/request-scope'
import { finalizeRequestMetrics, markTranscriptHandlerEntry, timeTranscriptPhase } from '~/server/utils/request-metrics'

export default defineHandler(async event => {
  markTranscriptHandlerEntry(event)
  const { db, env, user } = await timeTranscriptPhase(event, 'message_session', () => messageSession(event))
  const page = await timeTranscriptPhase(event, 'transcript', () =>
    loadConversationPage(db, env, { conversationId: conversationIdParam(event), userId: user.id, locale: applicationLocale(event), timezone: viewerTimeZone(event) }, parseTranscriptWindow(event.url.searchParams)),
  )
  return jsonResponse(finalizeRequestMetrics(event, 'conversation-page', page), { headers: { 'cache-control': 'private, no-store' } })
})

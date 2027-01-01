import { applicationLocale } from '~/server/utils/localization'
import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { conversationIdParam, messageBatch } from '~/server/utils/conversation-request'
import { parseTranscriptWindow } from '~/server/domain/conversations'
import { prepareConversationPage } from '~/server/domain/conversation-history'
import { finalizeRequestMetrics, markTranscriptHandlerEntry, timeTranscriptPhase } from '~/server/utils/request-metrics'

export default defineHandler(async event => {
  markTranscriptHandlerEntry(event)
  const query = event.url.searchParams
  const read = await timeTranscriptPhase(event, 'message_session', () => messageBatch(event, 'Read conversation', viewer =>
    prepareConversationPage({
      conversationId: conversationIdParam(event), userId: { query: viewer }, locale: applicationLocale(event), installedApp: query.get('view') !== 'thread',
    }, parseTranscriptWindow(query), undefined, query.get('message_id') ?? undefined)))
  const page = await timeTranscriptPhase(event, 'transcript', read)
  return jsonResponse(finalizeRequestMetrics(event, 'conversation-page', page), { headers: { 'cache-control': 'private, no-store' } })
})

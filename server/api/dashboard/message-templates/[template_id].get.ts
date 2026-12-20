import { defineHandler } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readMessageTemplateForm, readMessageTemplateScreen } from '~/server/utils/inbox-screen'
import { messageTemplateKind } from '~/server/utils/message-template-form'
import { messageText, messagingError } from '~/server/domain/guest-message-schedule'

export default defineHandler(async (event) => {
  const { view, org, product_id: productId, conversation_id: conversationId } = getQuery(event)
  const templateId = messageText(getRouterParam(event, 'template_id'), 'template_id', 200)
  if ((view !== 'screen' && view !== 'form') || typeof org !== 'string' || !org.trim() || (productId !== undefined && (typeof productId !== 'string' || !productId.trim()))
    || (conversationId !== undefined && (typeof conversationId !== 'string' || !conversationId.trim() || view !== 'form'))) {
    messagingError(400, 'INVALID_MESSAGING_QUERY', 'Choose the workspace screen or form', 'org')
  }
  const document = view === 'form' ? await readMessageTemplateForm(event, org, templateId, productId, messageTemplateKind(event), conversationId) : await readMessageTemplateScreen(event, org, templateId)
  return jsonResponse(document, { headers: { 'cache-control': 'private, no-store' } })
})

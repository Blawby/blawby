import { defineHandler } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readMessageTemplateForm } from '~/server/utils/inbox-screen'
import { nativeMessageTemplate } from '~/server/utils/message-template-form'
import { CONVERSATION_MAILBOXES, type ConversationMailbox } from '~/shared/inbox-screen'
import { getMessageTemplate, messageTemplate } from '~/server/domain/guest-messaging'
import { stayAccessFor } from '~/server/domain/stays'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { messageText, messagingError } from '~/server/domain/guest-message-schedule'

export default defineHandler(async (event) => {
  const { view, org, conversation_id: conversationId, mailbox, from_settings: fromSettings } = getQuery(event)
  const templateId = messageText(getRouterParam(event, 'template_id'), 'template_id', 200)
  if (view === undefined) {
    const { db, env, organization } = await readDashboardMemberResources(event)
    const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
    return jsonResponse({ template: nativeMessageTemplate(event, messageTemplate(await getMessageTemplate(db, access.organizationId, templateId))) })
  }
  if (view !== 'form' || typeof org !== 'string' || !org.trim()
    || (conversationId !== undefined && (typeof conversationId !== 'string' || !conversationId.trim()))
    || (fromSettings !== undefined && typeof fromSettings !== 'string')
    || (mailbox !== undefined && (conversationId === undefined || !CONVERSATION_MAILBOXES.includes(mailbox as ConversationMailbox)))) {
    messagingError(400, 'INVALID_MESSAGING_QUERY', 'Choose the workspace form', 'org')
  }
  const document = await readMessageTemplateForm(event, org, templateId, conversationId === undefined ? undefined : { conversationId: conversationId as string, ...mailbox !== undefined && { mailbox: mailbox as ConversationMailbox } }, fromSettings)
  return jsonResponse(document, { headers: { 'cache-control': 'private, no-store' } })
})

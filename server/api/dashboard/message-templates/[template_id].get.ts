import { defineHandler } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { getDashboardMemberContext } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { getMessageTemplate, messageTemplate } from '~/server/domain/guest-messaging'
import { readMessageTemplateScreen } from '~/server/utils/inbox-screen'
import { messageText, messagingError } from '~/server/domain/guest-message-schedule'

export default defineHandler(async (event) => {
  const { view, org } = getQuery(event)
  const templateId = messageText(getRouterParam(event, 'template_id'), 'template_id', 200)
  if (view !== undefined) {
    if (view !== 'screen' || typeof org !== 'string' || !org.trim()) messagingError(400, 'INVALID_MESSAGING_QUERY', 'Choose the workspace screen', 'org')
    return jsonResponse(await readMessageTemplateScreen(event, org, templateId), { headers: { 'cache-control': 'private, no-store' } })
  }
  const { db, env, organization } = await getDashboardMemberContext(event, {})
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  return jsonResponse({ template: messageTemplate(await getMessageTemplate(db, access.organizationId, templateId)) })
})

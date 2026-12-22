import { messageTemplateKind, nativeMessageTemplate } from '~/server/utils/message-template-form'
import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { readAutomaticMessagesScreen } from '~/server/utils/inbox-screen'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { listMessageTemplates } from '~/server/domain/guest-messaging'
import { messageScheduleLabel } from '~/server/utils/message-schedule-presentation'
import { applicationLocale } from '~/server/utils/localization'
import { messagingError, parseMessageListQuery } from '~/server/domain/guest-message-schedule'

export default defineHandler(async (event) => {
  const params = getQuery(event)
  if (params.path !== undefined) {
    if (Object.keys(params).some(key => key !== 'path')) messagingError(400, 'INVALID_MESSAGING_QUERY', 'Choose a single document path', 'path')
    return jsonResponse(await readAutomaticMessagesScreen(event, params.path), { headers: { 'cache-control': 'private, no-store' } })
  }
  const query = parseMessageListQuery(params, ['product_id', 'kind'])
  const productId = params.product_id
  if (productId !== undefined && (typeof productId !== 'string' || !productId.trim() || productId !== productId.trim())) {
    messagingError(400, 'INVALID_MESSAGING_QUERY', 'product_id must be one product ID', 'product_id')
  }
  const { db, env, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const page = await listMessageTemplates(db, access, query, productId, messageTemplateKind(event))
  return jsonResponse({
    ...page,
    can_manage: access.manage,
    templates: page.templates.map(template => ({ ...nativeMessageTemplate(event, template), schedule_label: template.schedule ? messageScheduleLabel(template.schedule, organization.vertical, applicationLocale(event)) : null })),
  })
})

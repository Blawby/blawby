import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { resendScheduledGuestMessage } from '~/server/domain/scheduled-guest-messages'
import { messageText } from '~/server/domain/guest-message-schedule'
import { DeliveryAlreadyResentError } from '~/server/domain/guest-threads/deliveries'
import { assertConversationOperation } from '~/server/domain/send-conversation-message'
import { applicationLocale } from '~/server/utils/localization'

export default defineHandler(async (event) => {
  const { db, env, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const message = await resendScheduledGuestMessage(db, env, access, messageText(getRouterParam(event, 'scheduled_message_id'), 'scheduled_message_id', 200)).catch((error: unknown) => {
    if (error instanceof DeliveryAlreadyResentError) assertConversationOperation({ ok: false, status: 409, reason: 'already_resent' }, applicationLocale(event))
    throw error
  })
  return jsonResponse({ message })
})

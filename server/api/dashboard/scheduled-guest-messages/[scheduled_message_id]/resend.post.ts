import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { resendScheduledGuestMessage } from '~/server/domain/scheduled-guest-messages'
import { messageText } from '~/server/domain/guest-message-schedule'

export default defineHandler(async (event) => {
  const { db, env, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  return jsonResponse({ message: await resendScheduledGuestMessage(db, env, access, messageText(getRouterParam(event, 'scheduled_message_id'), 'scheduled_message_id', 200)) })
})

import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { STAY_HOME_VOCABULARY } from '~/server/domain/stays'

export default defineHandler(async event => {
  await readDashboardMemberResources(event)
  return jsonResponse(STAY_HOME_VOCABULARY)
})

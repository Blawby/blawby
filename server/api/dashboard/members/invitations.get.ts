import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { readStaffInviteForm } from '~/server/utils/dashboard-members'

export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  return jsonResponse(await readStaffInviteForm(event, env, db, organization), { headers: { 'cache-control': 'private, no-store' } })
})

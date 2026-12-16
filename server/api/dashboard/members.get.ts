import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { getOrganizationMembersData, readStaffInviteForm } from '~/server/utils/dashboard-members'

export default defineHandler(async (event) => {
  if (event.url.searchParams.get('view') === 'invite') return jsonResponse(await readStaffInviteForm(event), { headers: { 'cache-control': 'private, no-store' } })
  const { env, organization, userId } = await readDashboardMemberResources(event)
  return jsonResponse(await getOrganizationMembersData(env, organization, userId))
})

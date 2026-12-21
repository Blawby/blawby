import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { getOrganizationMembersData, readStaffInviteForm } from '~/server/utils/dashboard-members'
import { applicationLocale } from '~/server/utils/localization'

export default defineHandler(async (event) => {
  // contract/1.9.6-74 builds read the invitation form here.
  if (event.url.searchParams.get('view') === 'invite') return jsonResponse(await readStaffInviteForm(event, true), { headers: { 'cache-control': 'private, no-store' } })
  const { env, organization, userId } = await readDashboardMemberResources(event)
  return jsonResponse(await getOrganizationMembersData(env, organization, userId, applicationLocale(event)))
})

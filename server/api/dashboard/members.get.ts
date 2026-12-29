import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { prepareOrganizationMembersData, readStaffInviteForm } from '~/server/utils/dashboard-members'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER } from '~/server/utils/member-access'

export default defineHandler(async (event) => {
  // contract/1.9.6-74 builds read the invitation form here.
  if (event.url.searchParams.get('view') === 'invite') return jsonResponse(await readStaffInviteForm(event, true), { headers: { 'cache-control': 'private, no-store' } })
  const team = prepareOrganizationMembersData({ query: BATCH_VIEWER.organization, params: [] })
  const { env, organization, userId, rows } = await readDashboardMemberResources(event, undefined, team.queries)
  return jsonResponse(await team.read(env, organization, userId, rows, applicationLocale(event)))
})

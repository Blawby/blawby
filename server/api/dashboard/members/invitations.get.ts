import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { readStaffInviteForm } from '~/server/utils/dashboard-members'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { staffListingsQuery } from '~/server/domain/listing-access'

export default defineHandler(async (event) => {
  // The listings a role's access may name are read in the membership's batch.
  const listings = staffListingsQuery(BATCH_VIEWER.organization, `(SELECT vertical FROM organization WHERE id = ${BATCH_VIEWER.organization})`)
  const { env, organization, rows } = await readDashboardMemberResources(event, undefined, [listings])
  return jsonResponse(await readStaffInviteForm(event, env, organization, rows[0]!.results as Array<{ listing_id: string; label: string }>), { headers: { 'cache-control': 'private, no-store' } })
})

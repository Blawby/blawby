import { defineHandler, HTTPError } from 'nitro'
import { stayAccessFor } from '~/server/domain/stays'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { removeStayHomeSetupDraft } from '~/server/utils/stay-home-setup-draft'

// DELETE /api/dashboard/stay-homes/setup?org= — remove the reader's unfinished home, the draft POST /api/dashboard/stay-homes/setup saved.
export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  if (!(await stayAccessFor(memberAccessPrincipal(organization, { env, event }))).manage) throw new HTTPError({ statusCode: 403, message: 'Only managers can remove an unfinished home' })
  await removeStayHomeSetupDraft(db, organization)
  return jsonResponse({ status: 'deleted' })
})

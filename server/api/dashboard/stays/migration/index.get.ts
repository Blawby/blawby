import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { stayMigrationContext } from '~/server/domain/stay-migration-review'

export default defineHandler(async (event) => {
  const { db, env, organization } = await readDashboardMemberResources(event)
  return jsonResponse(await stayMigrationContext(db, await stayAccessFor(memberAccessPrincipal(organization, { env, event }))))
})

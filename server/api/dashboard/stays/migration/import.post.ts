import { defineHandler } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { organizationEventContext } from '~/server/utils/organization-events'
import { stayAccessFor } from '~/server/domain/stays'
import { importStayMigrationReview } from '~/server/domain/stay-migration-review'

export default defineHandler(async (event) => {
  const { db, env, organization, session } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  access.audit = organizationEventContext(event, 'dashboard', session.user.id, session.session)
  const receipt = await importStayMigrationReview(db, env, access, await readRequiredBody(event))
  return jsonResponse(receipt)
})

import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { executeBatch } from '~/server/db'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { requireOrganizationMembership } from '~/server/utils/location-access'
import { assertRoleAllows, memberAccessPrincipal } from '~/server/utils/member-access'
import { organizationEventQuery } from '~/server/utils/organization-events'

/** "Not now" on the catalog announcement: the changes recorded before this are not suggested again. */
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) throw new HTTPError({ statusCode: 400, message: 'organization_id is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'organization_id' } })
  await readStrictBody<Record<string, never>>(event, {})
  const { db, env, organization } = await requireOrganizationMembership(event, organizationId)
  const principal = memberAccessPrincipal(organization.membership, { env, event })
  // The same decision Today's suggestions are.
  await assertRoleAllows({ ...principal, permissions: { task: ['assign'] } })
  await executeBatch(db, [organizationEventQuery({ organizationId: principal.organizationId, actorId: principal.userId, eventType: 'announcement.dismissed' })])
  return jsonResponse({ dismissed: true })
})

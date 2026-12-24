import { HTTPError, type H3Event } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { assertOrganizationWideAccess, assertRoleAllows, BATCH_VIEWER, memberAccessPrincipal, type OrganizationPermissions } from '~/server/utils/member-access'

const endpointsQuery = {
  query: `SELECT id, url, created_at FROM webhook_endpoints
    WHERE organization_id = ${BATCH_VIEWER.organization} ORDER BY created_at, id`,
}
const permissions: OrganizationPermissions = { settings: ['update'] }

export async function readWebhookSettings(event: H3Event, list = false) {
  const id = getRouterParam(event, 'organization_id')
  if (!id) throw new HTTPError({ statusCode: 400, message: 'Workspace ID required' })
  const resources = await readDashboardMemberResources(event, id, list ? [endpointsQuery] : [])
  const principal = memberAccessPrincipal(resources.organization, { env: resources.env, event })
  await assertRoleAllows({ ...principal, permissions })
  await assertOrganizationWideAccess(resources.db, principal)
  return resources
}

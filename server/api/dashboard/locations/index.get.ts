import { prepareDashboardLocationOverview } from '~/server/utils/dashboard-editor-resources'
import { readOrganizationLocationIndex, dashboardOrgQueryParam, prepareOrganizationLocations, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { listDashboardLocationsResource } from '~/server/utils/dashboard-locations-resource'

export default defineHandler(async (event) => {
  const query = getQuery(event)
  if (query.view === 'editor') {
    const slug = query.location_slug
    const organizationSlug = dashboardOrgQueryParam(event)
    if (typeof slug !== 'string' || !slug.trim() || !organizationSlug) throw new HTTPError({ statusCode: 400, message: 'A workspace and location slug are required' })
    const plan = prepareDashboardLocationOverview({ slug })
    const { rows, organization } = await readDashboardMemberResources(event, { slug: organizationSlug }, plan.queries)
    return jsonResponse(plan.read(rows, organization))
  }
  const organizationScoped = query.organization === 'true'

  if (organizationScoped) {
    const organizationSlug = dashboardOrgQueryParam(event)
    if (!organizationSlug) throw new HTTPError({ statusCode: 400, message: 'A workspace slug is required' })
    const plan = prepareOrganizationLocations(BATCH_VIEWER, query.status === 'all')
    const { rows, organization } = await readDashboardMemberResources(event, { slug: organizationSlug }, plan.queries)
    const { index } = await readOrganizationLocationIndex(organization, plan.read(rows, organization.id).locations)
    return jsonResponse(index)
  }

  return jsonResponse(await listDashboardLocationsResource(event))
})

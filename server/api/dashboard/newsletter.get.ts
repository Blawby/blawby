import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, cloudflareEnv } from '~/server/utils/api-response'
import { dashboardOrgQueryParam, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { prepareNewsletterDashboard } from '~/server/domain/newsletter'

export default defineHandler(async event => {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Choose a workspace', data: { code: 'ORGANIZATION_REQUIRED' } })
  const plan = prepareNewsletterDashboard({ sql: BATCH_VIEWER.organization }, cloudflareEnv(event), event)
  const { organization, rows } = await readDashboardMemberResources(event, { slug }, plan.queries)
  return jsonResponse(await plan.read(rows, organization))
})

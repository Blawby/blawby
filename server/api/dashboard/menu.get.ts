import { getQuery } from 'nitro/h3'
import { defineHandler, HTTPError } from 'nitro'
import { dashboardOrgQueryParam } from '~/server/utils/dashboard-context'
import { readDashboardMenu } from '~/server/utils/dashboard-menu'
import { jsonResponse } from '~/server/utils/api-response'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'

export default defineHandler(async event => {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const { native, view } = getQuery(event)
  if (view !== undefined && view !== 'screen') throw new HTTPError({ statusCode: 400, message: 'Unknown Menu view', data: { code: 'INVALID_MENU_VIEW', field: 'view' } })
  const menu = await readDashboardMenu(event, slug, native === '1')
  return jsonResponse(finalizeRequestMetrics(event, 'dashboard-menu', view === 'screen' ? menu.screen : menu), { headers: { 'cache-control': 'private, no-store' } })
})

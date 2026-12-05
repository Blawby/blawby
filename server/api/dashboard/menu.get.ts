import { applicationLocale } from '~/server/utils/localization'
import { getQuery } from 'nitro/h3'
import { defineHandler, HTTPError } from 'nitro'
import { dashboardOrgQueryParam, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { prepareDashboardMenu } from '~/server/utils/dashboard-menu'
import { jsonResponse } from '~/server/utils/api-response'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'

export default defineHandler(async event => {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const { native, view } = getQuery(event)
  if (view !== undefined && view !== 'screen') throw new HTTPError({ statusCode: 400, message: 'Unknown Menu view', data: { code: 'INVALID_MENU_VIEW', field: 'view' } })
  const plan = prepareDashboardMenu(native === '1', applicationLocale(event))
  const { organization, userId, rows, env, session } = await readDashboardMemberResources(event, { slug }, plan.queries)
  if (!env.NUXT_PUBLIC_HELP_URL) throw new HTTPError({ statusCode: 500, message: 'The help link is not configured', data: { code: 'INVALID_MENU_CONTEXT', field: 'NUXT_PUBLIC_HELP_URL' } })
  const menu = await plan.read(organization, userId, rows, { help_url: env.NUXT_PUBLIC_HELP_URL, impersonated: Boolean((session.session as { impersonatedBy?: string }).impersonatedBy) })
  return jsonResponse(finalizeRequestMetrics(event, 'dashboard-menu', view === 'screen' ? menu.screen : menu), { headers: { 'cache-control': 'private, no-store' } })
})

import { applicationLocale } from '~/server/utils/localization'
import { defineHandler, HTTPError } from 'nitro'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { dashboardOrgQueryParam, readMemberPane } from '~/server/utils/dashboard-context'
import { insightsPane } from '~/server/domain/insights'

export default defineHandler(async (event) => {
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const pane = insightsPane(slug, cloudflareEnv(event).DB, applicationLocale(event), event.url.pathname, event.url.searchParams)!
  return jsonResponse(await readMemberPane(event, pane), { headers: { 'cache-control': 'private, no-store' } })
})

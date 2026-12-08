import { applicationLocale } from '~/server/utils/localization'
import { defineHandler, HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { dashboardOrgQueryParam, getDashboardMemberContext, readMemberPane } from '~/server/utils/dashboard-context'
import { insightsPane, insightsReader, readInsightsPage } from '~/server/domain/insights'
import { insightsPage } from '~/shared/insights'

export default defineHandler(async (event) => {
  const query = getQuery(event)
  const value = (name: string) => {
    if (query[name] === undefined) return undefined
    if (typeof query[name] !== 'string') throw new HTTPError({ statusCode: 400, message: `${name} must be a string`, data: { code: 'INVALID_FILTER', field: name } })
    return query[name] as string
  }
  const pageId = `${getRouterParam(event, 'section')}/${getRouterParam(event, 'page')}`
  const filters = { kind: value('kind'), location_id: value('location_id'), currency: value('currency'), start_date: value('start_date'), end_date: value('end_date') }
  const env = cloudflareEnv(event)
  // A Marketing page's numbers: the provider's read, requested once the page is drawn.
  if (value('values') !== undefined) {
    if (value('values') !== 'true' || insightsPage(pageId)?.section !== 'marketing') throw new HTTPError({ statusCode: 400, message: 'Only a Marketing page reads its numbers apart', data: { code: 'INVALID_FILTER', field: 'values' } })
    const { db, userId, organization } = await getDashboardMemberContext(event, {})
    return jsonResponse(await readInsightsPage(db, await insightsReader(organization, userId, applicationLocale(event)), pageId, filters, env), { headers: { 'cache-control': 'private, no-store' } })
  }
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization is required', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  const pane = insightsPane(slug, env.DB, applicationLocale(event), `/api/dashboard/insights/${pageId}`, event.url.searchParams)!
  return jsonResponse(await readMemberPane(event, pane), { headers: { 'cache-control': 'private, no-store' } })
})

import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readMemberPane, readMemberPanes } from '~/server/utils/dashboard-context'
import { stayNightsPane } from '~/server/utils/stay-nights-screen'
import { resolveDashboardRoute } from '~/shared/dashboard-route'

export default defineHandler(async event => {
  const query = getQuery(event)
  const options = { headers: { 'cache-control': 'private, no-store' } }
  if (query.include_calendar === undefined) {
    return jsonResponse(await readMemberPane(event, stayNightsPane(event, String(query.org ?? ''), query)), options)
  }
  const { org, calendar, concern, include_calendar } = query
  if (include_calendar !== 'true' || concern !== undefined || typeof org !== 'string' || typeof calendar !== 'string') {
    throw new HTTPError({ statusCode: 400 })
  }
  if (!calendar.startsWith('/dashboard/')) throw new HTTPError({ statusCode: 404 })
  const grid = resolveDashboardRoute(calendar)
  if (grid?.screen !== 'business_calendar' || grid.org !== org) throw new HTTPError({ statusCode: 404 })
  const gridQuery = new URL(grid.documentPath, event.url.origin).searchParams
  if (gridQuery.get('path') !== calendar) throw new HTTPError({ statusCode: 404 })

  const summaryQuery = new URLSearchParams(event.url.search)
  summaryQuery.delete('include_calendar')
  const summaryPath = `${event.url.pathname}?${summaryQuery}`
  const summary = stayNightsPane(event, org, query)
  const { businessCalendarPane } = await import('~/server/utils/business-calendar')
  const calendarPane = businessCalendarPane(event, calendar, org, gridQuery.get('pagination') === 'grid')
  const result = await readMemberPanes(event, org, [{ path: summaryPath, pane: summary }, { path: grid.documentPath, pane: calendarPane }])
  const refused = result.refusals[summaryPath] ?? result.refusals[grid.documentPath]
  if (refused) {
    return jsonResponse({ message: refused.message, data: { code: 'SELECTED_NIGHTS_REFRESH_REFUSED', ...result } }, { ...options, status: refused.status })
  }
  return jsonResponse(result, options)
})

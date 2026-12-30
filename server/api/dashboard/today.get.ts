import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'

/** Today and Upcoming, or with `view=tasks` the task list, drawn with the same cards. */
export default defineHandler(async event => {
  const query = getQuery(event)
  const headers = { 'cache-control': 'private, no-store' }
  if (query.view === 'tasks') {
    const { dashboardOrgQueryParam, readMemberPane } = await import('~/server/utils/dashboard-context')
    const slug = dashboardOrgQueryParam(event)
    if (!slug) throw new HTTPError({ statusCode: 400, message: 'Organization context is required. Use /dashboard/{orgSlug} routes.', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
    const { tasksListPane } = await import('~/server/utils/tasks-screen')
    return jsonResponse(await readMemberPane(event, tasksListPane(event, slug, query)), { headers })
  }
  const { readDashboardToday } = await import('~/server/utils/dashboard-today')
  const { document, ...legacy } = await readDashboardToday(event)
  if (query.document === 'true' && !document) throw new Error('The Today document could not be composed')
  return jsonResponse(document ?? legacy, { headers })
})

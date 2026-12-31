import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readMemberPanes } from '~/server/utils/dashboard-context'
import { memberDocumentPane } from '~/server/utils/dashboard-first-paint'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'
import { DASHBOARD_PANES_LIMIT } from '~/shared/dashboard-route'

/** The documents of the panes one navigation opens, read in one batch. Each is the document its own path answers. Another workspace's path is refused, and so is
 * an Insights page, whose own read also asks Google and Meta. */
export default defineHandler(async event => {
  const org = event.url.searchParams.get('org')
  const paths = [...new Set(event.url.searchParams.getAll('path'))]
  if (!org || !paths.length || paths.length > DASHBOARD_PANES_LIMIT || paths.some(path => !path.startsWith('/api/'))) throw new HTTPError({ statusCode: 400, message: 'Choose the documents of one workspace' })
  const refused: Record<string, { status: number; message: string }> = {}
  const panes = paths.flatMap(path => {
    const own = new URL(path, event.url.origin)
    const pane = own.searchParams.get('org') === org && !own.pathname.startsWith('/api/dashboard/insights/') ? memberDocumentPane(event, org, path) : undefined
    if (pane?.slug === org) return [{ path, pane }]
    refused[path] = { status: 400, message: 'Choose the documents of one workspace' }
    return []
  })
  const { documents, refusals } = await readMemberPanes(event, org, panes)
  return jsonResponse(finalizeRequestMetrics(event, 'dashboard-documents', { documents, refusals: { ...refused, ...refusals } }), { headers: { 'cache-control': 'private, no-store' } })
})

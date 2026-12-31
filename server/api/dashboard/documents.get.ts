import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readMemberPanes } from '~/server/utils/dashboard-context'
import { memberDocumentPane } from '~/server/utils/dashboard-first-paint'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'
import { DASHBOARD_PANES_LIMIT } from '~/shared/dashboard-route'

/** The documents of the panes one navigation opens, read in one batch. Each is the document its own path answers. */
export default defineHandler(async event => {
  const org = event.url.searchParams.get('org')
  const paths = [...new Set(event.url.searchParams.getAll('path'))]
  if (!org || !paths.length || paths.length > DASHBOARD_PANES_LIMIT || paths.some(path => !path.startsWith('/api/'))) throw new HTTPError({ statusCode: 400, message: 'Choose the documents of one workspace' })
  const panes = paths.map(path => {
    const pane = memberDocumentPane(event, org, path)
    if (pane?.slug !== org) throw new HTTPError({ statusCode: 400, message: 'Choose the documents of one workspace' })
    return { path, pane }
  })
  return jsonResponse(finalizeRequestMetrics(event, 'dashboard-documents', await readMemberPanes(event, org, panes)), { headers: { 'cache-control': 'private, no-store' } })
})

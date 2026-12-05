import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'
import { loadDashboardCatalog, readDashboardCatalogPath } from '~/server/utils/dashboard-catalog'

export default defineHandler(async event => {
  const query = getQuery(event)
  let payload
  if (query.path !== undefined) {
    if (typeof query.path !== 'string') throw new HTTPError({ statusCode: 400, statusMessage: 'Choose one catalog document path' })
    payload = await readDashboardCatalogPath(event, query.path, query)
  } else {
    const { document, ...released } = await loadDashboardCatalog(event)
    payload = query.document === 'true' ? document : released
  }
  return jsonResponse(finalizeRequestMetrics(event, 'dashboard-catalog', payload), { headers: { 'cache-control': 'private, no-store' } })
})

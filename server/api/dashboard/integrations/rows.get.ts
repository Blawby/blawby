import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'
import { integrationProvider, managedAdsStep, readIntegrationRows, readVrboRows } from '~/server/utils/integration-screen'

/** A connection leaf's rows only its provider answers, read after the leaf paints from its stored connection. */
export default defineHandler(async event => {
  const query = getQuery(event)
  if (typeof query.org !== 'string' || !query.org) throw new HTTPError({ statusCode: 400, message: 'Choose a workspace', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  if (query.provider !== 'vrbo' && (typeof query.provider !== 'string' || !integrationProvider(query.provider))) throw new HTTPError({ statusCode: 404, message: 'Integration not found' })
  const rows = query.provider === 'vrbo' ? await readVrboRows(event, query.org)
    : await readIntegrationRows(event, query.org, query.provider, typeof query.account_id === 'string' ? query.account_id : null, managedAdsStep(query.org, query))
  return jsonResponse(finalizeRequestMetrics(event, 'dashboard-integration-rows', rows), { headers: { 'cache-control': 'private, no-store' } })
})

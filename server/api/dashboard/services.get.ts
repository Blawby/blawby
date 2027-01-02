import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { dashboardOrgQueryParam } from '~/server/utils/dashboard-context'
import { readOrganizationServices } from '~/server/utils/billing-read'
import { isFlatService } from '~/shared/billing-model'

export default defineHandler(async event => {
  const query = getQuery(event)
  const requested = query.requirements
  if (requested !== undefined && requested !== 'managed_ads' && !isFlatService(requested)) throw new HTTPError({ statusCode: 422, message: 'Unknown service requirements', data: { code: 'INVALID_QUERY', field: 'requirements' } })
  if (query.view !== undefined && query.view !== 'screen') throw new HTTPError({ statusCode: 400, message: 'Choose a valid service view', data: { code: 'INVALID_QUERY', field: 'view' } })
  if (query.view === 'screen' && !requested) throw new HTTPError({ statusCode: 400, message: 'Choose a service', data: { code: 'INVALID_QUERY', field: 'requirements' } })
  const slug = dashboardOrgQueryParam(event)
  if (!slug) throw new HTTPError({ statusCode: 400, message: 'Choose a workspace', data: { code: 'ORGANIZATION_REQUIRED', field: 'org' } })
  return jsonResponse(await readOrganizationServices(event, slug, requested, query.view === 'screen'), { headers: { 'cache-control': 'private, no-store' } })
})

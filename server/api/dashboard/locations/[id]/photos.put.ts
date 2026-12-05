// PUT /api/dashboard/locations/[id]/photos — write the location's gallery as one ordered list
import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam, readBody } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { getDashboardLocationContext } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { arrangeLocationPhotos } from '~/server/utils/media-placement'

const ids = (value: unknown, field: string) => {
  if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id)) throw new HTTPError({ statusCode: 400, message: `${field} must be a list of asset ids` })
  return value as string[]
}

export default defineHandler(async (event) => {
  const locationId = getRouterParam(event, 'id')
  if (!locationId) throw new HTTPError({ statusCode: 400, message: 'Location ID required' })
  const body = await readBody<{ from?: unknown; to?: unknown }>(event)
  const { env, db, organization, location } = await getDashboardLocationContext(event, locationId)
  if (location.organization_id !== organization.id) throw new HTTPError({ statusCode: 404, message: 'Location not found' })
  await arrangeLocationPhotos(db, { organizationId: organization.id, env, principal: memberAccessPrincipal(organization, { env, event }), locationId, from: ids(body?.from, 'from'), to: ids(body?.to, 'to') })
  return jsonResponse({ success: true })
})

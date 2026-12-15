import { defineHandler } from 'nitro'
import { getRouterParam, readBody } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { requireOrganizationAccess } from '~/server/utils/location-access'
import { setAirbnbReviewVisibility } from '~/server/utils/organization-reviews'

export default defineHandler(async event => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) return jsonResponse({ error: 'Organization ID is required' }, { status: 400 })
  const { db } = await requireOrganizationAccess(event, organizationId)
  const body = await readBody<{ show_airbnb_reviews?: unknown } | null>(event)
  return jsonResponse(await setAirbnbReviewVisibility(db, organizationId, body?.show_airbnb_reviews))
})

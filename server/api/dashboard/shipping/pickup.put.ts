import { defineHandler } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { requireRequestedOrganizationWideAccess } from '~/server/utils/location-access'
import { setLocationPickup } from '~/server/domain/goods'
import { purgePublicResourceCacheNow } from '~/server/utils/public-resource-cache'

export default defineHandler(async event => {
  const { db, env, organization } = await requireRequestedOrganizationWideAccess(event)
  const body = await readRequiredBody<{ location_id?: unknown; pickup_enabled?: unknown }>(event)
  if (typeof body.location_id !== 'string') return jsonResponse({ error: 'location_id is required', code: 'VALIDATION_ERROR', field: 'location_id' }, { status: 400 })
  await setLocationPickup(db, organization.id, body.location_id, body.pickup_enabled as boolean)
  await purgePublicResourceCacheNow(env, organization.id)
  return jsonResponse({ success: true })
})

import { memberAccessPrincipal } from '~/server/utils/member-access'
import { jsonResponse, readRequiredBody, rethrowHttpError } from '~/server/utils/api-response'
import { requireOrganizationAccess } from '~/server/utils/location-access'
import { parseMediaPlacementKey, setMediaPlacements } from '~/server/utils/media-placement'
import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { applicationLocale } from '~/server/utils/localization'

// A slot's whole ordered list of pictures: one for a logo or cover, several for a gallery, none to clear it.
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) return jsonResponse({ error: 'Organization ID required' }, { status: 400 })

  try {
    const { env, db, organization } = await requireOrganizationAccess(event, organizationId)
    const body = await readRequiredBody<{ placement?: unknown; asset_ids?: unknown }>(event)
    if (!Array.isArray(body.asset_ids) || body.asset_ids.some(id => typeof id !== 'string' || !id.trim())) {
      return jsonResponse({ error: 'asset_ids must be a list of asset ids' }, { status: 400 })
    }
    const result = await setMediaPlacements(db, {
      env,
      organizationId: organization.id,
      principal: memberAccessPrincipal(organization.membership, { env, event }),
      placement: parseMediaPlacementKey(body.placement),
      assetIds: body.asset_ids.map(id => String(id).trim()),
      locale: applicationLocale(event),
    })
    return jsonResponse(result)
  } catch (error) {
    rethrowHttpError(error)
    console.error('media_placement_update_failed', { organizationId, error: error instanceof Error ? error.message : String(error) })
    return jsonResponse({ error: 'Failed to update media placement' }, { status: 500 })
  }
})

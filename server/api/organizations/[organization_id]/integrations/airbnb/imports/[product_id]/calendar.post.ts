import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { requireOrganizationAccess } from '~/server/utils/location-access'
import { applicationLocale } from '~/server/utils/localization'
import { requestHomeAirbnbSync } from '~/server/integrations/channex/airbnb-sync'
import { platformText } from '~/shared/platform-locales'

// The released iPhone app's "Full sync" of one home: queues the home's Airbnb sync and answers that it is on its way.
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  const productId = getRouterParam(event, 'product_id')
  if (!organizationId || !productId) return jsonResponse({ error: 'Organization and product IDs are required', code: 'VALIDATION_ERROR', field: 'params' }, { status: 400 })
  const { env, session, organization } = await requireOrganizationAccess(event, organizationId)
  await requestHomeAirbnbSync(env, env.DB, organization.id, session.user.id, productId)
  return jsonResponse({ product_id: productId, channel_push: { state: 'pending', detail: platformText(applicationLocale(event), 'cms.waiting_to_sync') } }, { status: 202 })
})

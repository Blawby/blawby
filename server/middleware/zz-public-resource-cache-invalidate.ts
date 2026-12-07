// A successful dashboard editor write records the site change before the write
// reports success: the new revision is what the public caches key on.
import { onResponse } from 'nitro/h3'
import { cloudflareEnv } from '~/server/utils/api-response'
import { purgePublicResourceCacheNow } from '~/server/utils/public-resource-cache'

const EDITOR_ORGANIZATIONS_PREFIX = '/api/editor/organizations/'

export default onResponse(async (response, event) => {
  const request = event.req
  const path = new URL(request.url).pathname
  if (request.method === 'GET' || request.method === 'HEAD') return response
  if (!path.startsWith(EDITOR_ORGANIZATIONS_PREFIX)) return response
  if (response.status < 200 || response.status >= 300) return response

  const params = event.context.params
  const organizationId = params && typeof params.organization_id === 'string' ? params.organization_id : undefined
  if (!organizationId) throw new Error('Organization ID is required to invalidate a successful dashboard write')

  await purgePublicResourceCacheNow(cloudflareEnv(event), organizationId)
  return response
})

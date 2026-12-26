// Public revisions commit in the editor writes. Successful responses also notify open dashboards.
import { onResponse } from 'nitro/h3'
import { cloudflareEnv } from '~/server/utils/api-response'
import { publishBusinessInvalidation } from '~/server/cloudflare/guest-inbox-events'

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

  await publishBusinessInvalidation(cloudflareEnv(event), organizationId)
  return response
})

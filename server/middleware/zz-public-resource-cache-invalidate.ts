// A successful dashboard editor write tells open dashboards the business changed.
// The write recorded its site change (the public cache revision) in its own batch;
// the broadcast is sent after the response.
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
  if (!organizationId) throw new Error('Organization ID is required to announce a successful dashboard write')

  await publishBusinessInvalidation(cloudflareEnv(event), organizationId)
  return response
})

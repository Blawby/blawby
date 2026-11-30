import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { requireWebsiteAccess } from '~/server/utils/tenant-pages-api'
import { listRedirects } from '~/server/utils/content/redirects'

// The dashboard's half of list_redirects.
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) throw new HTTPError({ statusCode: 400, message: 'Organization ID is required' })
  const { db, organization } = await requireWebsiteAccess(event, organizationId)
  return jsonResponse({ redirects: await listRedirects(db, organization.id) })
})

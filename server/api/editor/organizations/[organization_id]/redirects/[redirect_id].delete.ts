import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { requireWebsiteAccess } from '~/server/utils/tenant-pages-api'
import { deleteRedirect } from '~/server/utils/content/redirects'

// The dashboard's half of delete_redirect.
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  const redirectId = getRouterParam(event, 'redirect_id')
  if (!organizationId || !redirectId) throw new HTTPError({ statusCode: 400, message: 'Organization ID and redirect ID are required' })
  const { db, organization } = await requireWebsiteAccess(event, organizationId)
  return jsonResponse({ deleted: await deleteRedirect(db, { organizationId: organization.id, redirectId }) })
})

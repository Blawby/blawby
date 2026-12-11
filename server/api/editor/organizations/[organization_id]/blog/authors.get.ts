import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { badRequest, jsonResponse } from '~/server/utils/api-response'
import { siteAuthorsQuery } from '~/server/utils/content/publishing'
import { requireWebsiteAccess, websiteEditorOrganization } from '~/server/utils/tenant-pages-api'

export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) badRequest('Organization ID is required')
  const { rows } = await requireWebsiteAccess(event, organizationId, [siteAuthorsQuery(websiteEditorOrganization)])
  return jsonResponse({ authors: rows[0]!.results })
})

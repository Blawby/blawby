import { defineHandler } from 'nitro'
import { getRouterParam, readBody } from 'nitro/h3'
import { badRequest, jsonResponse } from '~/server/utils/api-response'
import { createSiteAuthor } from '~/server/utils/content/publishing'
import { requireWebsiteAccess } from '~/server/utils/tenant-pages-api'

export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) badRequest('Organization ID is required')
  const { db } = await requireWebsiteAccess(event, organizationId)
  const body = await readBody<{ name?: unknown }>(event)
  return jsonResponse({ author: await createSiteAuthor(db, organizationId, body?.name) }, { status: 201 })
})

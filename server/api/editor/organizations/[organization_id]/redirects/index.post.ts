import { CLAIMED_PUBLIC_ROUTES } from '#claimed-public-routes'
import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse, readStrictBody } from '~/server/utils/api-response'
import { requireWebsiteAccess } from '~/server/utils/tenant-pages-api'
import { createRedirects } from '~/server/utils/content/redirects'

// The dashboard's half of create_redirects: every row is written or none.
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) throw new HTTPError({ statusCode: 400, message: 'Organization ID is required' })
  const { db, organization } = await requireWebsiteAccess(event, organizationId)
  const body = await readStrictBody<{ redirects: unknown }>(event, { redirects: 'unknown' })
  const redirects = await createRedirects(db, { organizationId: organization.id, redirects: body.redirects, claims: CLAIMED_PUBLIC_ROUTES })
  return jsonResponse({ redirects }, { status: 201 })
})

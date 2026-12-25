import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { requireWebsiteAccess } from '~/server/utils/tenant-pages-api'
import { slugifyTitle } from '~/server/utils/post-slugs'
import { createTenantPage } from '~/server/utils/content/pages'
import type { TenantPageEditorInput } from '~/server/utils/content/pages'

export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) return jsonResponse({ error: 'Organization ID required' }, { status: 400 })
  const { env, db, userId } = await requireWebsiteAccess(event, organizationId)
  const body = await readRequiredBody<Omit<TenantPageEditorInput, 'path'> & { path?: string }>(event)
  // A page made from its title alone is addressed by it.
  const slug = typeof body.title === 'string' ? slugifyTitle(body.title) : ''
  if (body.path === undefined && !slug) return jsonResponse({ error: 'Choose a more specific page title.' }, { status: 400 })
  return jsonResponse(await createTenantPage(db, {
    organizationId, userId, data: { ...body, path: body.path ?? `/${slug}` }, env, }), { status: 201 })
})
import { defineHandler } from 'nitro';
import { getRouterParam  } from 'nitro/h3';

import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { prepareTenantPageTranslation } from '~/server/utils/content/pages'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { pageTranslationValues, readTranslation } from '~/server/utils/dashboard-localization'
import { translationTarget } from '~/server/utils/dashboard-localization-request'
import { assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { websiteEditorOrganization } from '~/server/utils/tenant-pages-api'

// The translation of one record in one language, as the editor's fields show it.
export default defineHandler(async (event) => {
  const query = getQuery(event)
  const { resource_type, resource_id, locale } = query
  const page = resource_type === 'page' && typeof resource_id === 'string' && resource_id && typeof locale === 'string' && locale
    ? prepareTenantPageTranslation(websiteEditorOrganization, resource_id, locale)
    : null
  const { db, env, organization, rows } = await readDashboardMemberResources(event, undefined, page?.queries)
  await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
  const target = translationTarget(organization.id, query)
  const result = page ? pageTranslationValues(page.read(rows, organization.id)) : await readTranslation(env, db, target)
  return jsonResponse(result, { headers: { 'cache-control': 'private, no-store' } })
})

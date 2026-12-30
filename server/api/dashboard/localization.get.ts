import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { prepareTenantPageTranslation } from '~/server/utils/content/pages'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { documentTranslationValues, pageTranslationValues, readTranslation } from '~/server/utils/dashboard-localization'
import { translationTarget } from '~/server/utils/dashboard-localization-request'
import { prepareDocumentTranslation } from '~/server/utils/localization'
import { assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { websiteEditorOrganization } from '~/server/utils/tenant-pages-api'

// The translation of one record in one language, as the editor's fields show it.
export default defineHandler(async (event) => {
  const query = getQuery(event)
  const { resource_type, resource_id, locale } = query
  const hasTarget = typeof resource_id === 'string' && resource_id.length > 0 && typeof locale === 'string' && locale.length > 0
  const page = hasTarget && resource_type === 'page'
    ? prepareTenantPageTranslation(websiteEditorOrganization, resource_id, locale)
    : null
  const document = hasTarget && resource_type === 'content_document'
    ? prepareDocumentTranslation(websiteEditorOrganization, resource_id, locale)
    : null
  const { db, env, organization, rows } = await readDashboardMemberResources(event, undefined, (page ?? document)?.queries)
  await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
  const target = translationTarget(organization.id, query)
  const result = page ? pageTranslationValues(page.read(rows, organization.id))
    : document ? documentTranslationValues(document.read(rows, organization.id), target.fields)
    : await readTranslation(env, db, target)
  return jsonResponse(result, { headers: { 'cache-control': 'private, no-store' } })
})

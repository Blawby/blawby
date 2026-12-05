import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { readTranslation } from '~/server/utils/dashboard-localization'
import { translationTarget } from '~/server/utils/dashboard-localization-request'
import { assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'

// The translation of one record in one language, as the editor's fields show it.
export default defineHandler(async (event) => {
  const context = await getDashboardContext(event, {})
  if (!context.organization) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
  await assertOrganizationWideAccess(context.db, memberAccessPrincipal(context.organization, { env: context.env }))
  const query = getQuery(event)
  return jsonResponse(await readTranslation(context.env, context.db, translationTarget(context.organization.id, query)), { headers: { 'cache-control': 'private, no-store' } })
})

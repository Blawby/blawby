import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { writeTranslation, type TranslationValues } from '~/server/utils/dashboard-localization'
import { translationTarget } from '~/server/utils/dashboard-localization-request'
import { assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { isDemoOrganization } from '~/shared/demo'
import { hasPlatformEventPermission } from '~/server/utils/platform-admin-users'
import { isRecord } from '~/server/utils/type-guards'

// Saves the translation of one record in one language from the editor's fields.
export default defineHandler(async (event) => {
  const context = await getDashboardContext(event, {})
  if (!context.organization) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
  await assertOrganizationWideAccess(context.db, memberAccessPrincipal(context.organization, { env: context.env }))
  if (isDemoOrganization(context.organization) && !(await hasPlatformEventPermission(event, context.env, { platform: ['access'] }))) {
    throw new HTTPError({ statusCode: 403, message: 'Demo organization is read-only', data: { code: 'DEMO_ORGANIZATION_READ_ONLY' } })
  }
  const body = await readRequiredBody<Record<string, unknown>>(event)
  if (!isRecord(body.values)) throw new HTTPError({ statusCode: 400, message: 'Values are required', data: { code: 'INVALID_LOCALIZATION_REQUEST' } })
  await writeTranslation(context.env, context.db, translationTarget(context.organization.id, body), body.values as TranslationValues, typeof body.revision === 'string' ? body.revision : undefined, context.userId, applicationLocale(event))
  return jsonResponse({ success: true })
})

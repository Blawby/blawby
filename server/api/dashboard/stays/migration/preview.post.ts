import { advanceHostawayScreen } from '~/server/utils/hostaway-screen'
import { applicationLocale } from '~/server/utils/localization'
import { organizationEventContext } from '~/server/utils/organization-events'
import { isRecord } from '~/server/utils/type-guards'
import { platformText } from '~/shared/platform-locales'
import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { previewStayMigration } from '~/server/domain/stay-migration'

export default defineHandler(async (event) => {
  const { db, env, organization, session } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const body = await readRequiredBody(event)
  if (!isRecord(body) || typeof body.step !== 'string') return jsonResponse(await previewStayMigration(db, access, body))
  access.audit = organizationEventContext(event, 'dashboard', session.user.id, session.session)
  const locale = applicationLocale(event)
  try {
    return jsonResponse(await advanceHostawayScreen(db, env, access, locale, body))
  } catch (cause) {
    if (cause instanceof HTTPError && !cause.data && cause.statusCode < 500) throw cause
    throw new HTTPError({ statusCode: cause instanceof HTTPError ? cause.statusCode : 500,
      message: platformText(locale, 'cms.the_migration_could_not_be_completed'), cause })
  }
})

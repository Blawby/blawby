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
import { reviewStayMigration } from '~/server/domain/stay-migration-review'

const migrationMessages: Readonly<Record<string, string>> = Object.freeze({
  HOSTAWAY_CREDENTIALS_REFUSED: 'cms.check_hostaway_account_credentials',
  HOSTAWAY_CREDENTIALS_REQUIRED: 'cms.check_hostaway_account_credentials',
  HOSTAWAY_READ_FAILED: 'cms.the_hostaway_account_could_not_be_read',
  HOSTAWAY_EXPORT_INVALID: 'cms.hostaway_export_error',
  HOSTAWAY_EXPORT_COLUMNS: 'cms.hostaway_confirm_columns',
  HOSTAWAY_EXPORT_ROWS: 'cms.hostaway_stay_issue',
  MIGRATION_GAP_NIGHTS: 'cms.gap_nights_in_hostaway_empty_if_off',
  MIGRATION_HOMES_REQUIRED: 'cms.add_your_airbnb_homes_first',
  MIGRATION_BLOCKS_INVALID: 'cms.hostaway_check_blocks',
  MIGRATION_HOME_SHARED: 'cms.hostaway_unique_homes',
  MIGRATION_NEEDS_ATTENTION: 'cms.hostaway_correct_export',
  MIGRATION_VERIFY_SCOPE: 'cms.hostaway_match_homes',
  STAY_ROLE_REQUIRED: 'cms.the_migration_could_not_be_completed',
  STAYS_REQUIRED: 'cms.add_your_airbnb_homes_first',
})

export default defineHandler(async (event) => {
  const { db, env, organization, session } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const body = await readRequiredBody(event)
  const locale = applicationLocale(event)
  try {
    if (!isRecord(body) || typeof body.step !== 'string') return jsonResponse(await reviewStayMigration(db, env, access, body))
    access.audit = organizationEventContext(event, 'dashboard', session.user.id, session.session)
    return jsonResponse(await advanceHostawayScreen(db, env, access, locale, body))
  } catch (cause) {
    if (cause instanceof HTTPError && !cause.data && cause.statusCode < 500) throw cause
    const code = cause instanceof HTTPError && isRecord(cause.data) && typeof cause.data.code === 'string' ? cause.data.code : null
    const key = code && Object.hasOwn(migrationMessages, code) ? migrationMessages[code]! : 'cms.the_migration_could_not_be_completed'
    throw new HTTPError({ statusCode: cause instanceof HTTPError ? cause.statusCode : 500,
      message: platformText(locale, key), ...(code ? { data: { code } } : {}), cause })
  }
})

import { defineHandler, HTTPError } from 'nitro'
import { stayAccessFor } from '~/server/domain/stays'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { removeStayHomeSetupDraft } from '~/server/utils/stay-home-setup-draft'

// DELETE /api/dashboard/stay-homes/setup?org= — remove the reader's unfinished home, the draft POST /api/dashboard/stay-homes/setup saved.
export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const locale = applicationLocale(event)
  if (!(await stayAccessFor(memberAccessPrincipal(organization, { env, event }))).manage) throw new HTTPError({ statusCode: 403, message: platformText(locale, 'cms.only_managers_can_remove_listing'), data: { code: 'STAY_ROLE_REQUIRED' } })
  await removeStayHomeSetupDraft(db, organization, locale)
  return jsonResponse({ status: 'deleted' })
})

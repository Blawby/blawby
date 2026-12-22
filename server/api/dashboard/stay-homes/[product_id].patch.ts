import { dashboardStayHome } from '~/server/utils/dashboard-stay-homes'
import { defineHandler } from 'nitro'
import { isRecord } from '~/server/utils/type-guards'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor, updateStayHome } from '~/server/domain/stays'
import { applicationLocale } from '~/server/utils/localization'

// Change a place to stay's details, its time zone and who looks after it.
export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const result = await updateStayHome(env, db, access, getRouterParam(event, 'product_id') ?? '', body, applicationLocale(event), undefined, true)
  return jsonResponse({ ...result, home: dashboardStayHome(result.home, isRecord(body.calendar_rules) ? body.calendar_rules.weekend_price_minor : undefined) })
})

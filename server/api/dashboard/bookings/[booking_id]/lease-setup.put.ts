import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { saveLeaseSetup } from '~/server/domain/lease-setup'
import { stayAccessFor } from '~/server/domain/stays'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { applicationLocale } from '~/server/utils/localization'
import { memberAccessPrincipal } from '~/server/utils/member-access'

export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { db, env, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const body = await readRequiredBody<Record<string, unknown>>(event)
  return jsonResponse(await saveLeaseSetup(db, env, access, getRouterParam(event, 'booking_id') ?? '', body, applicationLocale(event)))
})

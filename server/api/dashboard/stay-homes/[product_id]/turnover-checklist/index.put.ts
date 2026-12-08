import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { saveHomeChecklist } from '~/server/domain/home-checklists'

// Replace a home's turnover checklist: { items: [...] } in order. Owners and admins.
export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const body = await readRequiredBody<Record<string, unknown>>(event)
  return jsonResponse({ checklist: await saveHomeChecklist(db, env, access, getRouterParam(event, 'product_id') ?? '', body) })
})

import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { stayAccessFor } from '~/server/domain/stays'
import { setHomeCleaning } from '~/server/domain/home-cleaning'

// { cleaner_ids?: [...first first], offer_cleans_to_all?: boolean, offer_cleans_on_decline?: boolean }.
export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const body = await readRequiredBody<Record<string, unknown>>(event)
  return jsonResponse({ team: await setHomeCleaning(db, env, access, getRouterParam(event, 'product_id') ?? '', body) })
})

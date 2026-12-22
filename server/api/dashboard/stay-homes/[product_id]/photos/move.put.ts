import { dashboardStayHome } from '~/server/utils/dashboard-stay-homes'
import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { airbnbUnsynced, moveStayPhotos, stayAccessFor } from '~/server/domain/stays'

export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const { home } = await moveStayPhotos(db, env, access, getRouterParam(event, 'product_id') ?? '', await readRequiredBody<unknown>(event))
  // Photos are Airbnb's to hold: a home syncing with Airbnb names where to change them there too.
  return jsonResponse({ home: dashboardStayHome(home), airbnb_unsynced: await airbnbUnsynced(env, home, ['photos']) })
})

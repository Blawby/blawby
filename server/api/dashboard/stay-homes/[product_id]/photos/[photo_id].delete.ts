import { dashboardStayHome } from '~/server/utils/dashboard-stay-homes'
import { defineHandler } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { airbnbUnsynced, removeStayHomePhotos, stayAccessFor } from '~/server/domain/stays'

// Take a photo off a place to stay; the file stays in the media library.
export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const principal = memberAccessPrincipal(organization, { env, event })
  const access = await stayAccessFor(principal)
  const home = await removeStayHomePhotos(db, env, access, principal, getRouterParam(event, 'product_id') ?? '', [getRouterParam(event, 'photo_id') ?? ''])
  // Photos are Airbnb's to hold: a home syncing with Airbnb names where to change them there too.
  return jsonResponse({ home: dashboardStayHome(home), airbnb_unsynced: await airbnbUnsynced(env, home, ['photos']) })
})

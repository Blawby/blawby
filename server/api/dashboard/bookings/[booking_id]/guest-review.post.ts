import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { hasPlatformEventPermission } from '~/server/utils/platform-admin-users'
import { requestNow } from '~/server/utils/request-scope'
import { submitGuestReview } from '~/server/utils/review-management'
import { isDemoOrganization } from '~/shared/demo'

export default defineHandler(async event => {
  const bookingId = getRouterParam(event, 'booking_id')
  if (!bookingId) throw new HTTPError({ status: 400, message: 'Booking ID is required' })
  const { db, env, organization } = await readDashboardMemberResources(event)
  const principal = memberAccessPrincipal(organization, { env, event })
  const platformAdmin = isDemoOrganization(organization) && await hasPlatformEventPermission(event, env, { platform: ['access'] })
  const body = await readRequiredBody<unknown>(event)
  return jsonResponse(await submitGuestReview(db, principal, bookingId, body, platformAdmin, requestNow(event)))
})

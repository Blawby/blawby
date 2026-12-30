import { defineHandler } from 'nitro'
import { nightBooking } from '~/server/utils/dashboard-bookings'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { queryFirst } from '~/server/db'
import { recordSessionPayment, recordStayPayment, stayAccessFor } from '~/server/domain/stays'

/** Money the host received outside Stripe: toward a stay, or a session's balance after its deposit (#2179). */
export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const bookingId = getRouterParam(event, 'booking_id') ?? ''
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const booking = await queryFirst<{ product_session_id: string | null }>(db, 'SELECT product_session_id FROM bookings WHERE organization_id = ? AND id = ?', [access.organizationId, bookingId])
  if (booking?.product_session_id) return jsonResponse(await recordSessionPayment(db, env, access, bookingId, body), { status: 201 })
  const { stay } = await recordStayPayment(db, env, access, bookingId, body)
  return jsonResponse({ booking: nightBooking(stay) }, { status: 201 })
})

import { defineHandler } from 'nitro'
import { nightBooking } from '~/server/utils/dashboard-bookings'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { queryFirst } from '~/server/db'
import { deleteSessionPayment, deleteStayPayment, stayAccessFor } from '~/server/domain/stays'

export default defineHandler(async (event) => {
  const { env, db, organization } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const bookingId = getRouterParam(event, 'booking_id') ?? ''
  const paymentId = getRouterParam(event, 'payment_id') ?? ''
  const booking = await queryFirst<{ product_session_id: string | null }>(db, 'SELECT product_session_id FROM bookings WHERE organization_id = ? AND id = ?', [access.organizationId, bookingId])
  if (booking?.product_session_id) return jsonResponse(await deleteSessionPayment(db, env, access, bookingId, paymentId))
  return jsonResponse({ booking: nightBooking(await deleteStayPayment(db, env, access, bookingId, paymentId)) })
})

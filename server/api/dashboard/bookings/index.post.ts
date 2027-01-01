import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { dashboardMemberQuery, dashboardOrgQueryParam } from '~/server/utils/dashboard-context'
import { createMemberBooking } from '~/server/domain/product-bookings'
import { resolvePublicTenantOrigin } from '~/server/utils/public-base'
import { nightBooking } from '~/server/utils/dashboard-bookings'

export default defineHandler(async event => {
  const dashboard = await dashboardMemberQuery(event)
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const { product_id, idempotency_key } = body
  if (typeof product_id !== 'string' || !product_id) throw new HTTPError({ statusCode: 400, message: 'Product ID is required' })
  if (typeof idempotency_key !== 'string' || !idempotency_key) throw new HTTPError({ statusCode: 400, message: 'Idempotency key is required' })
  const result = await createMemberBooking(event, {
    dashboard, productId: product_id, body,
    operator: { idempotencyKey: idempotency_key, source: 'dashboard', externalReference: null, guestAcknowledgement: body.guest_acknowledgement === true },
  })
  if (result.kind === 'stay') return jsonResponse({ booking: nightBooking(result.stay) }, { status: result.status })
  if (result.status >= 400) return jsonResponse(result.body, { status: result.status })
  const { body: booking } = result
  // A booking paid online is finished on the business's payment page, where its card and tax are taken.
  if (booking.status === 'checkout') {
    const origin = await resolvePublicTenantOrigin(dashboard.env.DB, dashboard.env, result.organizationId)
    if (!origin) throw new HTTPError({ statusCode: 409, message: 'This business’s website is unavailable for payment' })
    const pay = new URL(String(booking.pay_path), origin)
    pay.hash = String(booking.purchase_claim)
    return jsonResponse({ booking, return_to: pay.href }, { status: result.status, headers: { 'cache-control': 'private, no-store' } })
  }
  return jsonResponse({ booking, return_to: `/dashboard/${encodeURIComponent(dashboardOrgQueryParam(event)!)}/bookings/${encodeURIComponent(String(booking.booking_id))}` }, { status: result.status })
})

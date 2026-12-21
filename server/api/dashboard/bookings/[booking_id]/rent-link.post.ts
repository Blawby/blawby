import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { dashboardBookingContext } from '~/server/utils/dashboard-bookings'
import { assertRoleAllows } from '~/server/utils/member-access'
import { inviteRentAutopay, openStayRentInvoice, stopRentAutopay } from '~/server/domain/payments/installments'
import { configureRentReminders } from '~/server/domain/rent-reminders'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { isValidCalendarDate } from '~/shared/calendar-date'

export default defineHandler(async event => {
  requireFinancialBrowserOrAppRequest(event)
  const { db, env, organization, principal, access, booking, bookingId } = await dashboardBookingContext(event, 'update')
  if (!access.manage || booking.unit !== 'nights') throw new HTTPError({ statusCode: 403, message: 'Rent settings require access to manage this stay.' })
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const organizationId = organization.id
  if (body.operation === 'reminders' && typeof body.enabled === 'boolean') {
    return jsonResponse(await configureRentReminders(db, env, organizationId, bookingId, body.enabled))
  }
  await assertRoleAllows({ ...principal, permissions: { payments: ['read'] } })
  if (body.operation === 'stop_autopay') return jsonResponse(await stopRentAutopay(db, env, organizationId, bookingId))
  const { period_start, idempotency_key } = body
  if (!isValidCalendarDate(period_start)
    || (idempotency_key !== null && (typeof idempotency_key !== 'string' || !/^[0-9a-f-]{36}$/.test(idempotency_key)))) {
    throw new HTTPError({ statusCode: 422, message: 'Choose a rent period.' })
  }
  if (body.operation === 'invite_autopay' && idempotency_key) {
    return jsonResponse(await inviteRentAutopay(db, env, { organizationId, bookingId, periodStart: period_start, idempotencyKey: idempotency_key }))
  }
  if (body.operation !== 'payment_link') throw new HTTPError({ statusCode: 422, message: 'Choose a rent payment action.' })
  const result = await openStayRentInvoice(db, env, { organizationId, bookingId, periodStart: period_start, sendKey: idempotency_key })
  return jsonResponse(result, { headers: { 'cache-control': 'private, no-store' } })
})

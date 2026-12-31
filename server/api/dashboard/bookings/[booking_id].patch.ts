import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { dashboardBookingContext, savedStayResponse } from '~/server/utils/dashboard-bookings'
import { assertStayRequestEditable, updateStay } from '~/server/domain/stays'
import { updateTimedBooking } from '~/server/domain/bookings'
import { publishConversationEvent } from '~/server/cloudflare/guest-inbox-events'
import { timeRequestPhase } from '~/server/utils/request-metrics'
import { applicationLocale } from '~/server/utils/localization'

export default defineHandler(async event => {
  const { db, env, access, organization, principal, bookingId, booking, patchBody: body, stayEdit } = await dashboardBookingContext(event, 'update', true)
  if (!body) throw new HTTPError({ statusCode: 400, message: 'Request body is required', data: { code: 'INVALID_BODY', field: 'body' } })
  if (booking.unit === 'nights' && stayEdit) {
    return jsonResponse(savedStayResponse(await updateStay(db, env, access, bookingId, { ...body, version: body.version }, applicationLocale(event), stayEdit), Boolean(booking.can_read_payments)))
  }
  if (booking.unit === 'nights') {
    if (!access.manage) throw new HTTPError({ statusCode: 403, message: 'Booking update access is required' })
    assertStayRequestEditable(booking)
  }
  if (stayEdit) throw new HTTPError({ statusCode: 422, message: 'Use the booking move action to change an appointment' })
  const saved = await updateTimedBooking(db, env, { organizationId: organization.id, bookingId, principal }, body)
  await timeRequestPhase(event, 'booking_broadcast', () => publishConversationEvent(env, db, {
    conversationId: booking.conversation_id,
    type: 'MESSAGE_UPDATE',
    conversation: { id: booking.conversation_id, organization_id: organization.id, location_id: booking.conversation_location_id, kind: 'booking' },
  }))
  return jsonResponse({ booking: saved })
})

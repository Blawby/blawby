import { defineHandler } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { dashboardBookingContext, dashboardBookingDetails, savedStayResponse } from '~/server/utils/dashboard-bookings'
import { bookingScreenBase } from '~/server/utils/booking-detail-screen'
import { childAddress } from '~/shared/dashboard-route'
import { changeBooking } from '~/server/domain/guest-threads/booking-changes'
import { applicationLocale } from '~/server/utils/localization'

export default defineHandler(async event => {
  const { db, env, access, organization, bookingId, booking, userId } = await dashboardBookingContext(event, 'update')
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const result = await changeBooking(db, env, {
    organizationId: organization.id, bookingId, actorUserId: userId, body, apply: body.apply !== false, stayAccess: access,
    idempotencyKey: typeof body.idempotency_key === 'string' ? body.idempotency_key : undefined,
  }, applicationLocale(event))
  if (result.kind === 'stay') {
    const saved = savedStayResponse(result.stay, Boolean(booking.can_read_payments))
    // The page the dates form returns to, or, when its check-out moved later by something and the reader prices stays, the question of what the
    // added nights add to its total. It names the version this save made, so it is answered once: a later save, its own included, retires it.
    const back = bookingScreenBase(event, organization.slug, bookingId)
    const to = 'extension' in saved && saved.extension && saved.extension.amount_minor !== 0
      ? childAddress(back, 'extension', { extension_from: saved.extension.from, to: saved.booking.check_out_date, version: String(saved.booking.version) }) : back
    return jsonResponse({ ...saved, to })
  }
  return jsonResponse({ ...await dashboardBookingDetails(event), change_status: result.changeStatus })
})

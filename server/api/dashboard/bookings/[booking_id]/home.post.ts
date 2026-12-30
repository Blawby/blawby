import { defineHandler } from 'nitro'
import { moveStay } from '~/server/domain/stays'
import { dashboardBookingContext, nightBooking } from '~/server/utils/dashboard-bookings'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { applicationLocale } from '~/server/utils/localization'

/** Move a stay's guest to another of the business's homes, free for every night of the stay. */
export default defineHandler(async event => {
  const { db, env, access, bookingId } = await dashboardBookingContext(event, 'update')
  const body = await readRequiredBody<Record<string, unknown>>(event)
  return jsonResponse({ booking: nightBooking(await moveStay(db, env, access, bookingId, { version: body.version, product_id: body.product_id }, applicationLocale(event))) })
})

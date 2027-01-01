import { bookingScreenBase } from '~/server/utils/booking-detail-screen'
import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { dashboardBookingContext } from '~/server/utils/dashboard-bookings'
import { applicationLocale } from '~/server/utils/localization'
import { checkLeaseEndDate, finishLease, readFinalizedLease } from '~/server/domain/lease-terms'
import { bookingEditorPath } from '~/shared/messages-contract'
import { childAddress } from '~/shared/dashboard-route'
import { isValidCalendarDate } from '~/shared/calendar-date'

export default defineHandler(async event => {
  const { env, db, access, organization, bookingId } = await dashboardBookingContext(event, 'update')
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const root = bookingScreenBase(event, organization.slug, bookingId, body.back)
  if (body.operation === 'review_end' || body.operation === 'review_dates') {
    const term = await readFinalizedLease(db, organization.id, bookingId)
    const endDate = checkLeaseEndDate(term, body.check_out_date)
    const renewal = childAddress(root, 'lease-end/renew')
    if (body.operation === 'review_end') return jsonResponse({ to: childAddress(renewal, 'term', { lease_end_date: endDate }) })
    const { next_check_in_date, next_check_out_date } = body
    if (!isValidCalendarDate(next_check_in_date) || next_check_in_date < endDate || !isValidCalendarDate(next_check_out_date) || next_check_out_date <= next_check_in_date) {
      throw new HTTPError({ statusCode: 422, message: 'Choose new term dates that begin on or after the current end date.', data: { field: 'next_check_in_date' } })
    }
    return jsonResponse({ to: childAddress(renewal, 'rent', { lease_end_date: endDate, next_check_in_date, next_check_out_date }) })
  }
  const stay = await finishLease(env, access, bookingId, body, applicationLocale(event))
  return jsonResponse({ to: body.operation === 'renew' ? childAddress(bookingEditorPath(organization.slug, stay.id), 'agreement/prepare', { phase: 'document', intent: 'send' }) : childAddress(root, 'condition-reports/move_out') })
})

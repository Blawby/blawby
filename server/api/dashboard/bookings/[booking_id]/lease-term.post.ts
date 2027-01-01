import { bookingScreenBase, bookingScreenChild } from '~/server/utils/booking-detail-screen'
import { defineHandler } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { dashboardBookingContext } from '~/server/utils/dashboard-bookings'
import { applicationLocale } from '~/server/utils/localization'
import { checkLeaseEndDate, checkRenewalDates, finishLease, readFinalizedLease } from '~/server/domain/lease-terms'
import { assertStayCheckoutHorizon, homeToday } from '~/server/domain/stays'
import { bookingEditorPath } from '~/shared/messages-contract'
import { childAddress } from '~/shared/dashboard-route'

export default defineHandler(async event => {
  const { env, db, access, organization, bookingId } = await dashboardBookingContext(event, 'update')
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const root = bookingScreenBase(event, organization.slug, bookingId, body.back)
  if (body.operation === 'review_end' || body.operation === 'review_dates') {
    const term = await readFinalizedLease(db, organization.id, bookingId)
    const endDate = checkLeaseEndDate(term, body.check_out_date)
    const renewal = bookingScreenChild(organization.slug, bookingId, root, 'lease-end/renew')
    if (body.operation === 'review_end') return jsonResponse({ to: childAddress(renewal, 'term', { lease_end_date: endDate }) })
    const dates = checkRenewalDates(endDate, body)
    assertStayCheckoutHorizon(dates.next_check_out_date, homeToday(term.timezone))
    return jsonResponse({ to: childAddress(renewal, 'rent', { lease_end_date: endDate, ...dates }) })
  }
  const stay = await finishLease(env, access, bookingId, body, applicationLocale(event))
  return jsonResponse({ to: body.operation === 'renew' ? childAddress(bookingEditorPath(organization.slug, stay.id), 'agreement/prepare', { phase: 'document', intent: 'send' }) : bookingScreenChild(organization.slug, bookingId, root, 'condition-reports/move_out') })
})

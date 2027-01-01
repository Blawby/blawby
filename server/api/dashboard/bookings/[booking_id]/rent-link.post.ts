import { defineHandler, HTTPError } from 'nitro'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { dashboardBookingContext } from '~/server/utils/dashboard-bookings'
import { assertRoleAllows } from '~/server/utils/member-access'
import { inviteRentAutopay, openStayRentInvoice, stopRentAutopay } from '~/server/domain/payments/installments'
import { cancelStayMoneyRequest, requestStayMoney } from '~/server/domain/stays'
import { configureRentReminders, endOngoingRent } from '~/server/domain/rent-reminders'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { rentReviewKey, rentState, writeRentSetting } from '~/server/domain/rent-settings'
import { readStripeCheckoutSetup } from '~/server/utils/stripe-connect'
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
  if (body.operation === 'request_money') return jsonResponse(await requestStayMoney(db, env, access, bookingId, body))
  if (body.operation === 'cancel_request') {
    const { payment_id: paymentId } = body
    if (paymentId !== undefined && typeof paymentId !== 'string') throw new HTTPError({ statusCode: 422, message: 'Choose the payment to cancel.' })
    return jsonResponse(await cancelStayMoneyRequest(db, env, access, bookingId, paymentId))
  }
  if (body.operation === 'end_ongoing_rent') return jsonResponse(await endOngoingRent(db, env, organizationId, bookingId))
  if (body.operation === 'stop_autopay') {
    const { autopay_enabled } = await stopRentAutopay(db, env, organizationId, bookingId)
    return jsonResponse({ autopay_enabled })
  }
  if (body.operation === 'collect_outside_blawby') {
    const state = await rentState(db, organizationId, bookingId)
    if (!state) throw new HTTPError({ statusCode: 404, message: 'This reservation has no monthly rent.' })
    await writeRentSetting(db, { organizationId, bookingId, version: state.booking.version, key: 'collection_start', value: null })
    return jsonResponse({ collection_start: null })
  }
  const { period_start, idempotency_key } = body
  if (!isValidCalendarDate(period_start)
    || (idempotency_key != null && (typeof idempotency_key !== 'string' || !/^[0-9a-f-]{36}$/.test(idempotency_key)))) {
    throw new HTTPError({ statusCode: 422, message: 'Choose a rent period.' })
  }
  if (body.operation === 'invite_autopay' || body.operation === 'collect_in_blawby') {
    if (body.reviewed !== true || typeof body.review_key !== 'string' || !idempotency_key) {
      throw new HTTPError({ statusCode: 422, message: 'Review the rent ledger before switching how the tenant pays.' })
    }
    if (body.operation === 'invite_autopay') {
      return jsonResponse(await inviteRentAutopay(db, env, { organizationId, bookingId, periodStart: period_start, idempotencyKey: idempotency_key, reviewKey: body.review_key }))
    }
    const state = await rentState(db, organizationId, bookingId)
    if (!state || !state.stay.monthly_rate_minor || state.settings.rent_schedule?.stopped_on || body.review_key !== await rentReviewKey(state.booking.version, state.periods)
      || !state.periods.some(period => period.period_start === period_start && period.amount_minor > period.paid_minor)) {
      throw new HTTPError({ statusCode: 409, message: 'Confirm the lease terms and review the latest rent balances.' })
    }
    const setup = await readStripeCheckoutSetup(db, organizationId, env)
    if (setup.missing.length || !setup.connected?.stripe_account_id || setup.livemode === null) {
      throw new HTTPError({ statusCode: 409, message: 'Set up payments before switching rent collection to Blawby.' })
    }
    await writeRentSetting(db, { organizationId, bookingId, version: state.booking.version, key: 'collection_start', value: period_start })
    return jsonResponse({ collection_start: period_start })
  }
  if (body.operation !== 'payment_link') throw new HTTPError({ statusCode: 422, message: 'Choose a rent payment action.' })
  const result = await openStayRentInvoice(db, env, { organizationId, bookingId, periodStart: period_start })
  return jsonResponse(result, { headers: { 'cache-control': 'private, no-store' } })
})

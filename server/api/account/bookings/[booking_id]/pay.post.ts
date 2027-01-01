import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { createPaymentCheckout, readCheckoutAttempt } from '~/server/domain/payments/checkout'
import { ownedBuyerRequest } from '~/server/domain/payments/buyer'
import { shareWithVoucher, splitWithVoucher } from '~/server/domain/payments/tax'
import { voucherSpendAmount, voucherSpendFor } from '~/server/domain/gift-vouchers'
import { createReplayableReservationCancelToken } from '~/server/utils/reservation-cancel-token'
import { confirmGiftCoveredStay, readApprovedStayCheckout, saveStayVoucherReview } from '~/server/domain/stays'
import { cloudflareEnv, jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { getAuthSession } from '~/server/utils/auth'
import { notifyStayBooked } from '~/server/utils/notifications'
import { requireFinancialBrowserOrAppRequest } from '~/server/utils/financial-browser'
import { resolvePublicTenantOrigin } from '~/server/utils/public-base'

export default defineHandler(async event => {
  const env = cloudflareEnv(event)
  const session = await getAuthSession(event, env)
  if (!session) throw new HTTPError({ statusCode: 401, message: 'Sign in to pay for your stay' })
  requireFinancialBrowserOrAppRequest(event)
  const bookingId = getRouterParam(event, 'booking_id')
  if (!bookingId) throw new HTTPError({ statusCode: 400, message: 'Booking ID is required' })
  const buyerUserId = session.user.id
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const owned = await ownedBuyerRequest(env.DB, buyerUserId, bookingId, 'booking')
  if (owned.unit !== 'nights') throw new HTTPError({ statusCode: 404, message: 'Stay not found' })
  const organizationId = owned.organization_id
  const [approved, origin] = await Promise.all([
    readApprovedStayCheckout(env.DB, organizationId, bookingId, buyerUserId),
    resolvePublicTenantOrigin(env.DB, env, organizationId),
  ])
  if (!origin) throw new HTTPError({ statusCode: 409, message: 'This stay’s website is unavailable for payment' })
  const giftReceipt = async () => {
    await notifyStayBooked(env, env.DB, organizationId, bookingId)
    const receipt = new URL('/bookings/stay', origin)
    receipt.searchParams.set('id', approved.conversationId)
    receipt.hash = (await createReplayableReservationCancelToken(env.EMAIL_REPLY_SECRET, approved.conversationId)).token
    return jsonResponse({ pay_url: receipt.href }, { headers: { 'cache-control': 'private, no-store' } })
  }
  if (approved.status === 'confirmed') return giftReceipt()
  let key = `approved-stay:${bookingId}:${approved.version}`
  let previous = await readCheckoutAttempt(env.DB, organizationId, key)
  // A checkout whose voucher was refunded before it settled is over; the guest pays through a new one.
  while (previous?.hold_status === 'released' && JSON.parse(previous.price_snapshot_json).voucher) {
    key = `approved-stay:${bookingId}:${approved.version}:${previous.id}`
    previous = await readCheckoutAttempt(env.DB, organizationId, key)
  }
  const { currency, total_minor: due } = approved.quote
  const spend = !previous && approved.voucherCodeHash ? await voucherSpendFor(env.DB, {
    organization_id: organizationId, code_hash: approved.voucherCodeHash, product_id: approved.quote.product_id,
    location_id: approved.quote.location_id, currency, due_now: due, amount_per_unit: due,
  }) : null
  // A guest paying with a voucher reads what it pays, its tax and what is left before confirming.
  if (body.review === true) {
    const shared = spend && await shareWithVoucher(env.DB, env, organizationId, spend, due, {
      currency, tax_behavior: approved.quote.tax_behavior, tax_code: approved.taxCode, reference: bookingId, guestIp: event.req.headers.get('cf-connecting-ip'),
    })
    if (!previous) await saveStayVoucherReview(env.DB, organizationId, bookingId, approved.version,
      shared ? { covered: spend!.covered_amount === due, tax: shared.tax, voucher_minor: voucherSpendAmount(shared.voucher), card_minor: shared.card } : { covered: false, tax: null, voucher_minor: 0, card_minor: due })
    return jsonResponse({ success: true }, { headers: { 'cache-control': 'private, no-store' } })
  }
  if (spend && !approved.voucherReview) throw new HTTPError({ statusCode: 409, message: 'Review the payment again before confirming', data: { code: 'review_required' } })
  // A voucher that covers more than the guest was shown has no tax calculated yet, which the card page does.
  const covers = spend?.covered_amount === due
  const shared = spend && splitWithVoucher(spend, due, covers ? approved.voucherReview!.tax : null, currency, covers && !approved.voucherReview!.covered)
  const voucher = shared?.voucher ?? null
  const voucherTax = shared?.tax ?? null
  if (voucher && shared?.card === 0) {
    await confirmGiftCoveredStay(env.DB, { organizationId, bookingId, buyerUserId, approved, voucher, voucherTax })
    return giftReceipt()
  }
  const checkout = await createPaymentCheckout(env.DB, env, {
    unit: 'nights', organizationId, buyerUserId, buyer: session.user, requestId: approved.conversationId,
    requestFingerprint: key, idempotencyKey: key, previous, voucher, voucherTax, voucherUnavailable: !voucher && Boolean(approved.voucherCodeHash), quantity: 1, following: () => [],
    origin: { request: event.req, pageEventId: null },
    stay: approved.quote, guest: approved.guest, terms: { quote: approved.quote, policy: approved.policy, taxCode: approved.taxCode },
    approval: { bookingId, buyerUserId, version: approved.version, conversationId: approved.conversationId, expiresAt: approved.expiresAt },
  })
  const pay = new URL(checkout.pay_path, origin)
  pay.hash = checkout.purchase_claim
  return jsonResponse({ pay_url: pay.href }, { headers: { 'cache-control': 'private, no-store' } })
})

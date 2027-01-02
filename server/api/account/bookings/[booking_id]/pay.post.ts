import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { checkoutAttemptQuery, checkoutKey, createPaymentCheckout, type CheckoutAttempt } from '~/server/domain/payments/checkout'
import { ownedBuyerRequest } from '~/server/domain/payments/buyer'
import { cardRemainderTooSmall, giftVouchersQuery, voucherCardAmount, voucherSpendOf, type GiftVoucher } from '~/server/domain/gift-vouchers'
import { executeBatch } from '~/server/db'
import { readApprovedStayCheckout } from '~/server/domain/stays'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { getAuthSession } from '~/server/utils/auth'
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
  const owned = await ownedBuyerRequest(env.DB, buyerUserId, bookingId, 'booking')
  if (owned.unit !== 'nights') throw new HTTPError({ statusCode: 404, message: 'Stay not found' })
  const organizationId = owned.organization_id
  const [approved, origin] = await Promise.all([
    readApprovedStayCheckout(env.DB, organizationId, bookingId, buyerUserId),
    resolvePublicTenantOrigin(env.DB, env, organizationId),
  ])
  if (!origin) throw new HTTPError({ statusCode: 409, message: 'This stay’s website is unavailable for payment' })
  const base = `approved-stay:${bookingId}:${approved.version}`
  const { currency, total_minor: due } = approved.quote
  const purchase = approved.voucherCodeHash ? {
    organization_id: organizationId, code_hash: approved.voucherCodeHash, product_id: approved.quote.product_id,
    location_id: approved.quote.location_id, currency, due_now: due, amount_per_unit: due,
  } : null
  const [attempts, vouchers] = await executeBatch(env.DB, [
    checkoutAttemptQuery(organizationId, base, true),
    ...(purchase ? [giftVouchersQuery(organizationId, { code_hash: purchase.code_hash })] : []),
  ], { operation: 'Read stay checkout' })
  const byKey = new Map((attempts!.results as CheckoutAttempt[]).map(attempt => [attempt.idempotency_key, attempt]))
  let key = base
  let previous = byKey.get(checkoutKey(organizationId, key)) ?? null
  // A checkout whose voucher was refunded before it settled is over; the guest pays through a new one.
  while (previous?.hold_status === 'released' && JSON.parse(previous.price_snapshot_json).voucher) {
    key = `${base}:${previous.id}`
    previous = byKey.get(checkoutKey(organizationId, key)) ?? null
  }
  const held = !previous && purchase ? voucherSpendOf((vouchers?.results[0] ?? null) as GiftVoucher | null, purchase) : null
  // The guest still has to pay: a voucher that now leaves less than a card can be charged steps aside for the card.
  const voucher = held && !cardRemainderTooSmall(voucherCardAmount(due, held, null), currency) ? held : null
  const checkout = await createPaymentCheckout(env.DB, env, {
    unit: 'nights', organizationId, buyerUserId, buyer: session.user, requestId: approved.conversationId,
    requestFingerprint: key, idempotencyKey: key, previous, voucher, voucherUnavailable: !voucher && Boolean(approved.voucherCodeHash), quantity: 1, following: () => [],
    origin: { request: event.req, pageEventId: null },
    stay: approved.quote, guest: approved.guest, terms: { quote: approved.quote, policy: approved.policy, taxCode: approved.taxCode },
    approval: { bookingId, buyerUserId, version: approved.version, conversationId: approved.conversationId, expiresAt: approved.expiresAt },
  })
  const pay = new URL(checkout.pay_path, origin)
  pay.hash = checkout.purchase_claim
  return jsonResponse({ pay_url: pay.href }, { headers: { 'cache-control': 'private, no-store' } })
})

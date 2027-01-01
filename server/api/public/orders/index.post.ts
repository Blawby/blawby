import { defineHandler, HTTPError } from 'nitro'
import { cloudflareEnv, jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { ensureInteractionUser } from '~/server/utils/auth'
import { PUBLIC_PURCHASE_RATE_LIMIT_MESSAGE, publicPurchaseBuyerAllowed, publicPurchaseNetworkAllowed } from '~/server/utils/hourly-rate-limit'
import { readPageEventId } from '~/server/utils/organization-conversions'
import { createOrderCheckout } from '~/server/domain/goods'

/** Checks out a cart: the order is frozen on its payment and the buyer is handed to the pay page. */
export default defineHandler(async event => {
  const organizationId = event.context.organizationId as string | undefined
  if (!organizationId) return jsonResponse({ error: 'Organization not found' }, { status: 404 })
  const env = cloudflareEnv(event)
  const body = await readRequiredBody<Record<string, unknown>>(event)
  if (!await publicPurchaseNetworkAllowed(env.DB, event)) return jsonResponse({ error: PUBLIC_PURCHASE_RATE_LIMIT_MESSAGE }, { status: 429 })
  const buyer = await ensureInteractionUser(event, env)
  const handoff = await createOrderCheckout(env.DB, env, {
    organizationId, buyerUserId: buyer.id, buyer,
    admitNewPurchase: async () => {
      if (!await publicPurchaseBuyerAllowed(env.DB, organizationId, 'order', buyer.id)) {
        throw new HTTPError({ statusCode: 429, message: PUBLIC_PURCHASE_RATE_LIMIT_MESSAGE })
      }
    },
    lines: body.lines, delivery: body.delivery, shipping_details: body.shipping_details, quote_revision: body.quote_revision,
    guest: { name: body.guest_name, email: body.guest_email, phone: body.guest_phone }, note: body.note,
    recipient_email: body.recipient_email, gift_message: body.gift_message, voucher_code: body.voucher_code,
    idempotencyKey: typeof body.idempotency_key === 'string' ? body.idempotency_key : '',
    origin: { request: event.req, pageEventId: readPageEventId(body.page_event_id) },
  })
  return jsonResponse({ success: true, status: 'checkout', ...handoff }, { status: 201 })
})

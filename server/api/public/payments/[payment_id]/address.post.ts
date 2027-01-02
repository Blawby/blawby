import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { z } from 'zod'
import { cloudflareEnv, jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { calculateVoucherPayment } from '~/server/domain/payments/intent'

const text = z.string().trim().max(200).nullish()
/** An address as Stripe's Address Element gives it. */
const billingAddressSchema = z.object({ country: z.string().regex(/^[A-Z]{2}$/), line1: text, line2: text, city: text, state: text, postal_code: text })

/** The buyer gave their billing address: Stripe Tax says what tax it carries, and what the voucher pays of it and leaves for a card comes back. */
export default defineHandler(async (event) => {
  const organizationId = event.context.organizationId as string | undefined
  const paymentId = getRouterParam(event, 'payment_id')
  const body = await readRequiredBody<{ claim?: unknown; address?: unknown }>(event)
  if (!organizationId || !paymentId || typeof body.claim !== 'string') return jsonResponse({ error: 'Payment not found' }, { status: 404 })
  const address = billingAddressSchema.safeParse(body.address)
  if (!address.success) throw new HTTPError({ statusCode: 400, statusMessage: 'Enter your billing address', data: { code: 'customer_tax_location_invalid' } })
  const env = cloudflareEnv(event)
  return jsonResponse(await calculateVoucherPayment(env.DB, env, organizationId, paymentId, body.claim, address.data))
})

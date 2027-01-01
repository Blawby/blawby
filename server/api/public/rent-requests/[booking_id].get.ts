import { defineHandler, HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { readRentRequestPage } from '~/server/domain/payments/installments'

/** What a tenant was asked to pay, for whoever holds the link they were sent: the page it opens is named by its Checkout Session. */
export default defineHandler(async event => {
  const env = cloudflareEnv(event)
  const { session_id: sessionId } = getQuery(event)
  if (typeof sessionId !== 'string' || !sessionId) throw new HTTPError({ statusCode: 400, message: 'session_id is required', data: { code: 'VALIDATION_ERROR', field: 'session_id' } })
  return jsonResponse(await readRentRequestPage(env.DB, env, getRouterParam(event, 'booking_id') ?? '', sessionId), { headers: { 'cache-control': 'private, no-store' } })
})

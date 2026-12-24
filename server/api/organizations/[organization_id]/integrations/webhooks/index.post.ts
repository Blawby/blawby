import { defineHandler } from 'nitro'
import { createReservationWebhook } from '~/server/domain/reservation-webhooks'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { readWebhookSettings } from '~/server/utils/reservation-webhook-settings'

export default defineHandler(async event => {
  const { db, env, organization } = await readWebhookSettings(event)
  const endpoint = await createReservationWebhook(db, env, organization.id, await readRequiredBody<unknown>(event))
  return jsonResponse(endpoint, { status: 201, headers: { 'cache-control': 'no-store' } })
})

import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { disableReservationWebhook } from '~/server/domain/reservation-webhooks'
import { readWebhookSettings } from '~/server/utils/reservation-webhook-settings'

export default defineHandler(async event => {
  const { db, organization } = await readWebhookSettings(event)
  const endpoint = getRouterParam(event, 'endpoint_id')
  if (!endpoint) throw new HTTPError({ statusCode: 400, message: 'Webhook endpoint ID required' })
  await disableReservationWebhook(db, organization.id, endpoint)
  return new Response(null, { status: 204 })
})

import { defineHandler } from 'nitro'
import { jsonResponse } from '~/server/utils/api-response'
import { readWebhookSettings } from '~/server/utils/reservation-webhook-settings'

export default defineHandler(async event => {
  const { rows } = await readWebhookSettings(event, true)
  return jsonResponse({ endpoints: rows[0]!.results }, { headers: { 'cache-control': 'no-store' } })
})

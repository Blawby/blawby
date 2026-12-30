import { defineHandler } from 'nitro'
import { createReservationWebhook } from '~/server/domain/reservation-webhooks'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { readWebhookSettings } from '~/server/utils/reservation-webhook-settings'

export default defineHandler(async event => {
  const { db, env, organization } = await readWebhookSettings(event)
  const endpoint = await createReservationWebhook(db, env, organization.id, await readRequiredBody<unknown>(event))
  const message = platformText(applicationLocale(event), 'cms.webhook_signing_secret_value_1', { value_1: endpoint.signing_secret })
  return jsonResponse({ ...endpoint, message }, { status: 201, headers: { 'cache-control': 'no-store' } })
})

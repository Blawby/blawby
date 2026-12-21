import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { unsubscribeRentReminders } from '~/server/domain/rent-reminders'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'

export default defineHandler(async event => {
  const { organization, rentBooking, rentToken } = getQuery(event)
  if (typeof organization !== 'string' || typeof rentBooking !== 'string' || typeof rentToken !== 'string' || !/^[0-9a-f]{32}$/.test(rentToken)) {
    throw new HTTPError({ statusCode: 404, message: 'This rent reminder link is no longer valid.' })
  }
  const env = cloudflareEnv(event)
  return jsonResponse(await unsubscribeRentReminders(env.DB, env, organization, rentBooking, rentToken))
})

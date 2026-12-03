import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardToday } from '~/server/utils/dashboard-today'

export default defineHandler(async event => {
  const today = await readDashboardToday(event)
  return jsonResponse(getQuery(event).document === 'true' ? { screen: today.screen, notification_offer: today.notification_offer } : today, {
    headers: { 'cache-control': 'private, no-store' },
  })
})

import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readDashboardToday } from '~/server/utils/dashboard-today'

export default defineHandler(async event => {
  const { document, ...legacy } = await readDashboardToday(event)
  if (getQuery(event).document === 'true' && !document) throw new Error('The Today document could not be composed')
  return jsonResponse(document ?? legacy, { headers: { 'cache-control': 'private, no-store' } })
})

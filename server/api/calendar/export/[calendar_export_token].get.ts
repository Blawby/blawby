import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { exportStayCalendar } from '~/server/domain/stay-connected-calendars'
import { cloudflareEnv } from '~/server/utils/api-response'

export default defineHandler(async event => {
  const address = getRouterParam(event, 'calendar_export_token')
  if (!address?.endsWith('.ics')) throw new HTTPError({ statusCode: 404, message: 'Calendar not found.' })
  const { DB } = cloudflareEnv(event)
  return new Response(await exportStayCalendar(DB, address.slice(0, -4)), {
    headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  })
})

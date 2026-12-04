import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readBusinessCalendar } from '~/server/utils/business-calendar'
import { readDashboardCalendarSettings } from '~/server/utils/dashboard-calendar-settings'
import { dashboardBookingCalendar, readCalendarPlacePresence } from '~/server/utils/dashboard-bookings'

export default defineHandler(async event => {
  const query = getQuery(event)
  if (query.view === 'settings' || typeof query.path === 'string' && query.path.includes('/calendar/settings')) {
    if (typeof query.path !== 'string') throw new HTTPError({ statusCode: 400, message: 'A calendar settings path is required' })
    const { document, documents, location_editor } = await readDashboardCalendarSettings(event, query.path, query.org)
    return jsonResponse(query.bundle === 'true' ? { documents, location_editor } : document, { headers: { 'cache-control': 'private, no-store' } })
  }
  if (query.view === 'screen') return jsonResponse(await readBusinessCalendar(event, query.path, query.org), { headers: { 'cache-control': 'private, no-store' } })
  return jsonResponse(await (query.view === 'scope' ? readCalendarPlacePresence(event, query) : dashboardBookingCalendar(event, query)),
    { headers: { 'cache-control': 'private, no-store' } })
})

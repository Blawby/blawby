import { releasedAndroidApp, releasedApp } from '~/server/utils/app-version'
import { requestNow } from '~/server/utils/request-scope'
import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { applicationLocale } from '~/server/utils/localization'
import { jsonResponse } from '~/server/utils/api-response'
import { accountTodayPane } from '~/server/utils/dashboard-agenda'
import { readAccountPane } from '~/server/utils/dashboard-context'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'

/** The buyer's Today and Upcoming, scoped to the visits this account owns. */
export default defineHandler(async event => {
  const { range = 'today', document } = getQuery(event)
  if (range !== 'today' && range !== 'upcoming') {
    throw new HTTPError({ statusCode: 400, message: 'range must be today or upcoming', data: { code: 'INVALID_TODAY_QUERY', field: 'range' } })
  }
  const today = await readAccountPane(event, accountTodayPane(applicationLocale(event), range, document === 'true', requestNow(event), releasedApp(event) || releasedAndroidApp(event)))
  return jsonResponse(finalizeRequestMetrics(event, 'account-today', today), {
    headers: { 'cache-control': 'private, no-store' },
  })
})

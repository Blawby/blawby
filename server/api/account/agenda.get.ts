import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { accountAgendaPane, parseAgendaQuery } from '~/server/utils/dashboard-agenda'
import { accountCalendarPane } from '~/server/utils/account-calendar'
import { readAccountPane } from '~/server/utils/dashboard-context'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'

export default defineHandler(async event => {
  const query = getQuery(event)
  const payload = await readAccountPane<unknown>(event, query.path !== undefined ? accountCalendarPane(event, query.path) : accountAgendaPane(parseAgendaQuery(query)))
  return jsonResponse(finalizeRequestMetrics(event, 'account-agenda', payload), {headers: {'cache-control': 'private, no-store'}})
})

import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readAccountAgenda, parseAgendaQuery } from '~/server/utils/dashboard-agenda'
import { readAccountCalendar } from '~/server/utils/account-calendar'
import { finalizeRequestMetrics } from '~/server/utils/request-metrics'

export default defineHandler(async event => {
  const query = getQuery(event)
  const payload = query.path !== undefined ? await readAccountCalendar(event, query.path) : await readAccountAgenda(event, parseAgendaQuery(query), false)
  return jsonResponse(finalizeRequestMetrics(event, 'account-agenda', payload), {headers: {'cache-control': 'private, no-store'}})
})

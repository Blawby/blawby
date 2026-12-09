import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readMemberPane } from '~/server/utils/dashboard-context'
import { stayNightsPane } from '~/server/utils/stay-nights-screen'

export default defineHandler(async event => {
  const query = getQuery(event)
  return jsonResponse(await readMemberPane(event, stayNightsPane(event, String(query.org ?? ''), query)), { headers: { 'cache-control': 'private, no-store' } })
})

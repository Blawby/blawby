import { defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readMemberPane } from '~/server/utils/dashboard-context'
import { placeDatesPane } from '~/server/utils/place-dates-screen'

export default defineHandler(async event => {
  const query = getQuery(event)
  return jsonResponse(await readMemberPane(event, placeDatesPane(event, String(query.org ?? ''), query)), { headers: { 'cache-control': 'private, no-store' } })
})

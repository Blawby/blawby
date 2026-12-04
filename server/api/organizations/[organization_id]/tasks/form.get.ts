import { defineHandler, HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readTaskForm } from '~/server/utils/task-form'

export default defineHandler(async event => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) throw new HTTPError({ statusCode: 400, message: 'organization_id is required' })
  const { range } = getQuery(event)
  if (range !== 'today' && range !== 'upcoming') throw new HTTPError({ statusCode: 400, message: 'Choose Today or Upcoming' })
  return jsonResponse(await readTaskForm(event, organizationId, range), { headers: { 'cache-control': 'private, no-store' } })
})

import { defineHandler, HTTPError } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readTaskForm } from '~/server/utils/task-form'

export default defineHandler(async event => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) throw new HTTPError({ statusCode: 400, message: 'organization_id is required' })
  const { range, source_message_id: source } = getQuery(event)
  if (range !== 'today' && range !== 'upcoming') throw new HTTPError({ statusCode: 400, message: 'Choose Today or Upcoming' })
  if (source !== undefined && (typeof source !== 'string' || !source.trim())) throw new HTTPError({ statusCode: 400, message: 'Choose one guest message' })
  return jsonResponse(await readTaskForm(event, organizationId, range, source), { headers: { 'cache-control': 'private, no-store' } })
})

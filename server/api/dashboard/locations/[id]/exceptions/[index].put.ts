// PUT /api/dashboard/locations/[id]/exceptions/[index] — save one closure or dated-hours exception; `new` adds one
import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { writeLocationException } from '~/server/utils/location-exceptions'

export default defineHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  const index = getRouterParam(event, 'index')
  if (!id || !index) throw new HTTPError({ statusCode: 400, message: 'Location and exception are required' })
  return jsonResponse(await writeLocationException(event, id, index, 'save'))
})

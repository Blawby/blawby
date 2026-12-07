import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readInvitationScreen } from '~/server/utils/invitation-screen'

export default defineHandler(async event => {
  const { id } = getQuery(event)
  if (typeof id !== 'string' || !id) throw new HTTPError({ statusCode: 400, message: 'Choose an invitation', data: { code: 'INVITATION_REQUIRED', field: 'id' } })
  return jsonResponse(await readInvitationScreen(event, id), { headers: { 'cache-control': 'private, no-store' } })
})

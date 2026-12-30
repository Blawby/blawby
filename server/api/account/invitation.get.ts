import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { readInvitationScreen, readTeamNotificationScreen } from '~/server/utils/invitation-screen'

export default defineHandler(async event => {
  const { id, delivery_ref } = getQuery(event)
  if (id !== undefined && typeof id !== 'string') throw new HTTPError({ statusCode: 400, data: { code: 'INVITATION_REQUIRED', field: 'id' } })
  const screen = delivery_ref === undefined ? await readInvitationScreen(event, id) : await readTeamNotificationScreen(event, delivery_ref)
  return jsonResponse(screen, { headers: { 'cache-control': 'private, no-store' } })
})

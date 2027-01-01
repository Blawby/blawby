import { defineHandler, HTTPError } from 'nitro'
import { getRouterParam } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { readGuestStay, readStayLink } from '~/server/domain/stays'
import { hashReservationCancelToken, readBearerToken } from '~/server/utils/reservation-cancel-token'
import { buildBuyerRequestActivityUrl } from '~/server/utils/dashboard-notification-links'

/**
 * The guest's own stay on the business's site, opened as a booking's receipt
 * is: by the link its confirmation carries, from any browser. The link names
 * the stay and signs it; the stay is read as its owner reads it.
 */
export default defineHandler(async (event) => {
  const organizationId = event.context.organizationId as string | undefined
  const activityId = getRouterParam(event, 'activity_id')
  if (!organizationId || !activityId) throw new HTTPError({ statusCode: 404, statusMessage: 'Stay not found' })
  const token = readBearerToken(event.req.headers.get('authorization'))
  if (!token) throw new HTTPError({ statusCode: 401, statusMessage: 'Open your stay from the link in your confirmation email' })
  const env = cloudflareEnv(event)
  const link = await readStayLink(env, organizationId, activityId, await hashReservationCancelToken(token))
  if (!link) throw new HTTPError({ statusCode: 404, statusMessage: 'Stay not found' })
  const guest = await readGuestStay(env, { userId: link.userId, verifiedEmail: null }, activityId)
  const manageUrl = await buildBuyerRequestActivityUrl(env, env.DB, { organizationId, threadId: guest.stay.conversation_id })
  return jsonResponse({ ...guest, manage_url: manageUrl }, { headers: { 'cache-control': 'private, no-store' } })
})

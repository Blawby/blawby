import { HTTPError, defineHandler } from 'nitro'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { verifyMetaWebhookSignature } from '~/server/utils/meta-graph'
import { receiveMetaWebhook } from '~/server/domain/guest-threads/meta-messages'

/**
 * Comments and direct messages to connected Instagram accounts (`instagram`,
 * signed with the Instagram app's secret) and Facebook Pages (`page`, signed
 * with the Facebook app's). A failure answers an error, so Meta delivers again.
 */
export default defineHandler(async (event) => {
  const env = cloudflareEnv(event)
  const rawBody = await event.req.text()
  let body: unknown
  try {
    body = JSON.parse(rawBody)
  } catch {
    throw new HTTPError({ statusCode: 400, message: 'Malformed JSON payload', data: { code: 'INVALID_WEBHOOK', field: 'body' } })
  }
  const object = body && typeof body === 'object' ? (body as { object?: unknown }).object : undefined
  const secret = object === 'instagram' ? env.INSTAGRAM_APP_SECRET : object === 'page' ? env.FACEBOOK_APP_SECRET : undefined
  if (object !== 'instagram' && object !== 'page') throw new HTTPError({ statusCode: 400, message: 'The webhook is not an Instagram or Page event', data: { code: 'INVALID_WEBHOOK', field: 'object' } })
  if (!secret) throw new HTTPError({ statusCode: 500, message: `Missing ${object === 'instagram' ? 'INSTAGRAM_APP_SECRET' : 'FACEBOOK_APP_SECRET'} configuration` })
  if (!await verifyMetaWebhookSignature(rawBody, event.req.headers.get('x-hub-signature-256') ?? '', secret)) {
    throw new HTTPError({ statusCode: 403, message: 'Invalid signature', data: { code: 'INVALID_SIGNATURE', field: 'x-hub-signature-256' } })
  }
  return jsonResponse(await receiveMetaWebhook(env, body))
})

import { HTTPError, defineHandler } from 'nitro'
import { getQuery } from 'nitro/h3'
import { cloudflareEnv } from '~/server/utils/api-response'

/** Meta's subscription check for the app's Instagram and Page webhooks (the app's verify token, shared with WhatsApp's). */
export default defineHandler((event) => {
  const env = cloudflareEnv(event)
  const query = getQuery(event)
  if (!env.WHATSAPP_VERIFY_TOKEN) throw new HTTPError({ statusCode: 500, message: 'Missing WHATSAPP_VERIFY_TOKEN configuration' })
  if (query['hub.mode'] !== 'subscribe' || query['hub.verify_token'] !== env.WHATSAPP_VERIFY_TOKEN) throw new HTTPError({ statusCode: 403, message: 'Webhook verification failed' })
  const challenge = String(query['hub.challenge'] ?? '')
  if (!challenge.trim()) throw new HTTPError({ statusCode: 400, message: 'Webhook challenge is required' })
  return new Response(challenge, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
})

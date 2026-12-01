import { defineHandler, HTTPError } from 'nitro'
import { readValidatedBody } from 'nitro/h3'
import { z } from 'zod'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { readNewsletterOrganization, confirmNewsletterSubscription } from '~/server/domain/newsletter'

export default defineHandler(async event => {
  const organizationId = event.context.organizationId
  if (typeof organizationId !== 'string') throw new HTTPError({ statusCode: 404, message: 'Unknown tenant' })
  const env = cloudflareEnv(event)
  const input = await readValidatedBody(event, z.object({ token: z.string().uuid() }).strict())
  return jsonResponse(await confirmNewsletterSubscription(env, await readNewsletterOrganization(env.DB, organizationId, env), input.token))
})

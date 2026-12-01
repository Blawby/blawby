import { defineHandler, HTTPError } from 'nitro'
import { readValidatedBody } from 'nitro/h3'
import { z } from 'zod'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { readNewsletterOrganization, requestNewsletterSubscription } from '~/server/domain/newsletter'

export default defineHandler(async event => {
  const organizationId = event.context.organizationId
  if (typeof organizationId !== 'string') throw new HTTPError({ statusCode: 404, message: 'Unknown tenant' })
  const env = cloudflareEnv(event)
  const organization = await readNewsletterOrganization(env.DB, organizationId, env)
  const input = await readValidatedBody(event, z.object({ email: z.string().trim().email(), consent: z.literal(true), block_id: z.string().min(1) }).strict())
  return jsonResponse(await requestNewsletterSubscription(event, env, organization, input))
})

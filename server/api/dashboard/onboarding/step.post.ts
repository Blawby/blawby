import { defineHandler, HTTPError } from 'nitro'
import { readBody } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { getAuthSession } from '~/server/utils/auth'
import { submitOnboardingStep } from '~/server/utils/onboarding-screen'

/** One step of website setup, answered by the account screen `/dashboard/account/onboarding`. */
export default defineHandler(async (event) => {
  const env = cloudflareEnv(event)
  if (!env.DB) throw new HTTPError({ statusCode: 503, statusMessage: 'Database not available' })
  const session = await getAuthSession(event, env)
  if (!session?.user?.id) throw new HTTPError({ statusCode: 401, statusMessage: 'Authentication required' })
  return jsonResponse(await submitOnboardingStep(event, env, env.DB, session.user.id, await readBody(event)), { headers: { 'cache-control': 'private, no-store' } })
})

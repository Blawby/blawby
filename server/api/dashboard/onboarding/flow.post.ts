import { defineHandler, HTTPError } from 'nitro'
import { readBody } from 'nitro/h3'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { getAuthSession } from '~/server/utils/auth'
import { applicationLocale } from '~/server/utils/localization'
import { onboardingAnswers } from '~/server/utils/onboarding-flow'
import { readNativeOnboardingFlow } from '~/server/utils/onboarding-screen'

/** Website setup's next questions for the answers so far, in the native apps' own setup screens. */
export default defineHandler(async (event) => {
  const env = cloudflareEnv(event)
  const session = await getAuthSession(event, env)
  if (!session?.user.id) throw new HTTPError({ statusCode: 401, message: 'Authentication required', data: { code: 'AUTHENTICATION_REQUIRED' } })
  const answers = onboardingAnswers.safeParse(await readBody(event))
  if (!answers.success) throw new HTTPError({ statusCode: 400, message: 'Choose from the website setup options', data: { code: 'INVALID_BODY' } })
  return jsonResponse(await readNativeOnboardingFlow(env, applicationLocale(event), answers.data, { validateSubdomain: true }))
})

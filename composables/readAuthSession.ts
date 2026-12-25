import type { authClient } from '~/lib/auth-client'

type AuthSession = typeof authClient.$Infer.Session

/**
 * The visitor's Better Auth session. The server render reads it in process: a fetch of the Worker's own
 * /api/auth/get-session would arrive with Cloudflare's address instead of the visitor's, and every visitor would
 * share one sign-in rate-limit count.
 */
export async function readAuthSession() {
  if (import.meta.server) {
    const event = useRequestEvent()
    if (!event) throw new Error(useI18n().t('cms.sign_in_requires_the_current_request'))
    const [{ getAuthSession }, { cloudflareEnv }] = await Promise.all([
      import('~/server/utils/auth'),
      import('~/server/utils/api-response'),
    ])
    return await getAuthSession(event, cloudflareEnv(event))
  }
  return await applicationFetch<AuthSession | null>('/api/auth/get-session', {
    validate: (value): value is AuthSession | null => value === null || typeof value === 'object',
  })
}

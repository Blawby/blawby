import { authClient } from '~/lib/auth-client'

async function readPlatformAccount() {
  if (import.meta.server) {
    const event = useRequestEvent()!
    const { getSessionCookie } = await import('better-auth/cookies')
    if (!getSessionCookie(event.req.headers)) return { user: null }
    const [{ getAuthSession }, { cloudflareEnv }] = await Promise.all([
      import('~/server/utils/auth'),
      import('~/server/utils/api-response'),
    ])
    const session = await getAuthSession(event, cloudflareEnv(event))
    return { user: accountUser(session?.user) }
  }
  const { data, error } = await authClient.getSession()
  if (error) throw error
  return { user: accountUser(data?.user) }
}

function accountUser(user: { name: string; email: string; image?: string | null } | undefined) {
  return user ? { name: user.name, email: user.email, image: user.image } : null
}

export function usePlatformAccount() {
  return useAsyncData('platform-account', readPlatformAccount, { dedupe: 'defer' })
}

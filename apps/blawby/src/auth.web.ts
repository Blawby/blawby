import { networkFetch } from './network'
import { VIEWER_TIMEZONE_COOKIE } from '../../../shared/calendar-date'
import { createAuthClient } from 'better-auth/react'
import { adminClient } from 'better-auth/client/plugins/admin'
import { organizationClient } from 'better-auth/client/plugins/organization'
import { stripeClient } from '@better-auth/stripe/client'
import { readDashboardPage } from './page'

/** The browser's dashboard is served by the API's own origin: Better Auth's session cookie travels with every request. */
export const apiBaseUrl: string = window.location.origin

export const authClient = createAuthClient({
  baseURL: apiBaseUrl,
  plugins: [organizationClient(), adminClient(), stripeClient({ subscription: true })],
  fetchOptions: {
    customFetchImpl: networkFetch,
    // The same session can switch workspace in a native app while this browser is hidden: Better Auth's refresh on return reads the current
    // selection, not its cookie cache.
    onRequest(context) {
      const url = new URL(context.url, window.location.origin)
      if (context.method !== 'GET' || url.pathname !== '/api/auth/get-session') return
      url.searchParams.set('disableCookieCache', 'true')
      context.url = url
    },
  },
})

// The page carries the session the server read it for, so the shell draws without asking Better Auth again.
const session = readDashboardPage()?.paint?.session
if (session) authClient.hydrateSession(session as Parameters<typeof authClient.hydrateSession>[0])

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
// A page navigation sends no header: the cookie names the reader's zone to the next page the server draws (server/utils/request-scope.ts).
document.cookie = `${VIEWER_TIMEZONE_COOKIE}=${encodeURIComponent(timeZone)}; path=/; max-age=31536000; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`

/** The browser sends the session cookie and its languages itself; the server reads the day in the reader's own timezone. */
export async function requestInit(): Promise<{ credentials: RequestCredentials; headers: Record<string, string> }> {
  return { credentials: 'same-origin', headers: { 'x-blawby-timezone': timeZone } }
}

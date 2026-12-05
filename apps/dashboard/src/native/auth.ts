import Constants from 'expo-constants'
import * as SecureStore from 'expo-secure-store'
import { createAuthClient } from 'better-auth/react'
import { organizationClient } from 'better-auth/client/plugins'
import { expoClient } from '@better-auth/expo/client'

export const apiBaseUrl = String(Constants.expoConfig?.extra?.apiBaseUrl ?? '')
if (!apiBaseUrl) throw new Error('The app config has no apiBaseUrl')

/** Better Auth owns sign-in, the session cookie in secure storage, social providers and the active organization. */
export const authClient = createAuthClient({
  baseURL: apiBaseUrl,
  plugins: [
    expoClient({ scheme: 'krabiclaw', storagePrefix: 'blawby', storage: SecureStore }),
    organizationClient(),
  ],
})

/** A request to the server as the signed-in account, in the device's language and time zone. */
export async function serverFetch(path: string, init: { method?: string; signal?: AbortSignal; body?: Record<string, unknown>; requestId?: string } = {}) {
  const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions()
  return fetch(apiBaseUrl + path, {
    method: init.method ?? 'GET', signal: init.signal, credentials: 'omit',
    headers: {
      cookie: await authClient.getCookie(), accept: 'application/json', 'accept-language': locale, 'x-blawby-timezone': timeZone,
      ...(init.requestId && { 'x-request-id': init.requestId }),
      ...(init.body && { 'content-type': 'application/json' }),
    },
    ...(init.body && { body: JSON.stringify(init.body) }),
  })
}

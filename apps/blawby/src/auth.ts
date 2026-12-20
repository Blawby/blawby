import { networkFetch } from './network'
import { createAuthClient } from 'better-auth/react'
import { adminClient } from 'better-auth/client/plugins/admin'
import { organizationClient } from 'better-auth/client/plugins/organization'
import { stripeClient } from '@better-auth/stripe/client'
import { expoClient } from '@better-auth/expo/client'
import { getCalendars, getLocales } from 'expo-localization'
import * as SecureStore from 'expo-secure-store'

const configured = process.env.EXPO_PUBLIC_API_BASE_URL
if (!configured) throw new Error('EXPO_PUBLIC_API_BASE_URL is required')
export const apiBaseUrl: string = configured

export const authClient = createAuthClient({
  baseURL: apiBaseUrl,
  fetchOptions: { customFetchImpl: networkFetch },
  plugins: [expoClient({ scheme: 'blawby', storagePrefix: 'blawby', storage: SecureStore }), organizationClient(), adminClient(), stripeClient({ subscription: true })],
})

/**
 * The app sends Better Auth's cookie itself, the device's languages, most preferred first, from which the server picks the app language,
 * and, as the browser does, the device's timezone, in which the server reads the viewer's day and names a home's zone only when it differs.
 */
export async function requestInit(): Promise<{ credentials: RequestCredentials; headers: Record<string, string> }> {
  const timeZone = getCalendars()[0]?.timeZone
  return { credentials: 'omit', headers: { 'accept-language': getLocales().map(locale => locale.languageTag).join(', '), cookie: await authClient.getCookie(),
    ...(timeZone ? { 'x-blawby-timezone': timeZone } : {}) } }
}

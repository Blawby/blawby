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

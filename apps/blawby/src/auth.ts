import { createAuthClient } from 'better-auth/react'
import { adminClient, organizationClient } from 'better-auth/client/plugins'
import { stripeClient } from '@better-auth/stripe/client'
import { expoClient } from '@better-auth/expo/client'
import * as SecureStore from 'expo-secure-store'

const configured = process.env.EXPO_PUBLIC_API_BASE_URL
if (!configured) throw new Error('EXPO_PUBLIC_API_BASE_URL is required')
export const apiBaseUrl: string = configured

export const authClient = createAuthClient({
  baseURL: apiBaseUrl,
  plugins: [expoClient({ scheme: 'blawby', storagePrefix: 'blawby', storage: SecureStore }), organizationClient(), adminClient(), stripeClient({ subscription: true })],
})

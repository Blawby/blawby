import React, { useEffect } from 'react'
import { ActivityIndicator, Platform, Text } from 'react-native'
import { Slot, Stack } from 'expo-router'
import { buildLoginUrl } from '../../../shared/auth/return-target'
import { authClient } from '../src/auth'
import { useDashboardFonts } from '../src/fonts'
import { DashboardScreen } from './dashboard/[...path]'

const web = Platform.OS === 'web'

export default function Layout() {
  const session = authClient.useSession()
  const [fontsReady, fontError] = useDashboardFonts()
  const signedIn = Boolean(session.data)
  // The browser signs in on Blawby's own sign-in page, which returns to the address it was sent from.
  const signedOut = web && !session.isPending && !session.error && !signedIn
  useEffect(() => {
    if (signedOut) window.location.assign(buildLoginUrl({ redirect: window.location.pathname + window.location.search }))
  }, [signedOut])
  if (fontError) return <Text accessibilityRole="alert">{fontError.message}</Text>
  if (session.error) return <Text accessibilityRole="alert">{session.error.message}</Text>
  if (!fontsReady || session.isPending || signedOut) return <ActivityIndicator />
  // The browser keeps its own history and its reader is signed in by now. Its one dashboard screen follows the address, keeping what it has read
  // and drawn; the router beneath records each visit in the browser's history.
  if (web) return <><DashboardScreen /><Slot /></>
  return <Stack screenOptions={{ headerShown: false }}>
    <Stack.Protected guard={signedIn}>
      <Stack.Screen name="index" />
      <Stack.Screen name="dashboard/[...path]" />
    </Stack.Protected>
    <Stack.Protected guard={!signedIn}>
      <Stack.Screen name="sign-in" />
    </Stack.Protected>
  </Stack>
}

import React, { useEffect, useRef } from 'react'
import { ActivityIndicator, Platform, StatusBar, Text, useColorScheme } from 'react-native'
import { Slot, Stack } from 'expo-router'
import { buildLoginUrl } from '../../../shared/auth/return-target'
import { authClient } from '../src/auth'
import { useDashboardFonts } from '../src/fonts'
import { usePushTap } from '../src/use-push-tap'
import { DashboardScreen } from './dashboard/[...path]'

// A defect anywhere in the app is the framework's error screen, never a sentence of the app's own.
export { ErrorBoundary } from 'expo-router'

const web = Platform.OS === 'web'

export default function Layout() {
  const session = authClient.useSession()
  const [fontsReady, fontError] = useDashboardFonts()
  const dark = useColorScheme() === 'dark'
  const signedIn = Boolean(session.data)
  const sessionRestored = useRef(false)
  useEffect(() => {
    if (!session.isPending) sessionRestored.current = true
  }, [session.isPending])
  usePushTap(session.data?.user.id, session.data?.session.id, fontsReady && !session.isPending && !session.error)
  // The browser signs in on Blawby's own sign-in page, which returns to the address it was sent from.
  const signedOut = web && !session.isPending && !session.error && !signedIn
  useEffect(() => {
    if (signedOut) window.location.assign(buildLoginUrl({ redirect: window.location.pathname + window.location.search }))
  }, [signedOut])
  if (fontError) return <Text accessibilityRole="alert">{fontError.message}</Text>
  if (session.error) return <Text accessibilityRole="alert">{session.error.message}</Text>
  // Once the native stack is mounted, keep the invitation route in it while sign-in refreshes the session.
  if (!fontsReady || (session.isPending && (web || !sessionRestored.current)) || signedOut) return <ActivityIndicator />
  // The browser keeps its own history and its reader is signed in by now. Its one dashboard screen follows the address, keeping what it has read
  // and drawn; the router beneath records each visit in the browser's history.
  if (web) return <><DashboardScreen /><Slot /></>
  // Android draws the app under a transparent status bar whose icons are white unless asked otherwise; a sheet copies the app's choice.
  return <><StatusBar barStyle={dark ? 'light-content' : 'dark-content'} /><Stack screenOptions={{ headerShown: false }}>
    <Stack.Protected guard={signedIn}>
      <Stack.Screen name="index" />
      <Stack.Screen name="dashboard/[...path]" />
    </Stack.Protected>
    <Stack.Protected guard={!signedIn}>
      <Stack.Screen name="sign-in" />
    </Stack.Protected>
    <Stack.Screen name="invitation" />
  </Stack></>
}

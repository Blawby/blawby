import React, { useEffect, useRef } from 'react'
import { ActivityIndicator, Platform, StatusBar, useColorScheme } from 'react-native'
import { Slot, Stack } from 'expo-router'
import { buildLoginUrl } from '../../../shared/auth/return-target'
import { authClient } from '../src/auth'
// The browser's platform starts the arriving screens' code as it loads, ahead of the first draw.
import '../src/platform'
import { useDashboardFonts } from '../src/fonts'
import { usePushTap } from '../src/use-push-tap'
import { isUnreachable } from '@blawby/dashboard/host'
import { OfflineScreen } from '../src/AppStateScreen'
import { DashboardScreen } from './dashboard/[...path]'

// The browser draws the dashboard inside this layout, so its boundary is the dashboard's.
export { DashboardFailureScreen as ErrorBoundary } from '../src/AppStateScreen'

const web = Platform.OS === 'web'

/** A dashboard screen's address: its path and query, as the reader opened it. */
const dashboardAddress = (_name: string, params: Record<string, unknown>) =>
  JSON.stringify(Object.entries(params).sort(([a], [b]) => a < b ? -1 : 1).map(([key, value]) => [key, Array.isArray(value) ? value.join('/') : value]))

export default function Layout() {
  const session = authClient.useSession()
  const [fontsReady, fontError] = useDashboardFonts()
  const dark = useColorScheme() === 'dark'
  const signedIn = Boolean(session.data)
  const sessionRestored = useRef(false)
  useEffect(() => {
    if (!session.isPending) sessionRestored.current = true
  }, [session.isPending])
  usePushTap(session.data?.user.id, fontsReady && !session.isPending && !session.error)
  // The browser signs in on Blawby's own sign-in page, which returns to the address it was sent from.
  const signedOut = web && !session.isPending && !session.error && !signedIn
  useEffect(() => {
    if (signedOut) window.location.assign(buildLoginUrl({ redirect: window.location.pathname + window.location.search }))
  }, [signedOut])
  if (fontError) throw fontError
  if (isUnreachable(session.error) && !session.data) return <OfflineScreen retry={session.refetch} />
  if (session.error && !isUnreachable(session.error)) throw session.error
  // Once the native stack is mounted, keep the invitation route in it while sign-in refreshes the session.
  if (!fontsReady || (session.isPending && (web || !sessionRestored.current)) || signedOut) return <ActivityIndicator />
  // The browser keeps its own history and its reader is signed in by now. Its one dashboard screen follows the address, keeping what it has read
  // and drawn; the router beneath records each visit in the browser's history.
  if (web) return <><DashboardScreen /><Slot /></>
  // Android draws the app under a transparent status bar whose icons are white unless asked otherwise; a sheet copies the app's choice.
  return <><StatusBar barStyle={dark ? 'light-content' : 'dark-content'} /><Stack screenOptions={{ headerShown: false }}>
    <Stack.Protected guard={signedIn}>
      <Stack.Screen name="index" />
      {/* One screen per address, so leaving a sheet for the page under it goes back to that page as it was left (Expo Router's dismissTo). */}
      <Stack.Screen name="dashboard/[...path]" dangerouslySingular={dashboardAddress} />
    </Stack.Protected>
    <Stack.Protected guard={!signedIn}>
      <Stack.Screen name="sign-in" />
    </Stack.Protected>
    <Stack.Screen name="invitation" />
  </Stack></>
}

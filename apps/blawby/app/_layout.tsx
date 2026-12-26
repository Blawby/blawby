import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { ActivityIndicator, Platform, StatusBar, useColorScheme } from 'react-native'
import { Stack } from 'expo-router/stack'
import { Slot } from 'expo-router/build/views/Navigator'
import { usePathname } from 'expo-router/build/hooks/usePathname'
import { createDocuments, DashboardDocuments } from '@blawby/dashboard/native'
import { api, useUpdateRequired } from '../src/api'
import { reportExpoError } from '../src/error-report'
import { finishDashboardFrame } from '../../../shared/dashboard-frame'
import { buildLoginUrl } from '../../../shared/auth/return-target'
import { authClient } from '../src/auth'
// The browser's platform also starts the arriving screens' code as it loads, ahead of the first draw.
import { platform } from '../src/platform'
import { useDashboardFonts } from '../src/fonts'
import { usePushTap } from '../src/use-push-tap'
import { isUnreachable } from '@blawby/dashboard/host'
import { OfflineScreen, UpdateRequiredScreen } from '../src/AppStateScreen'
import { useDashboardPageUnavailable, DashboardScreen } from './dashboard/[...path]'
import { screenId } from '../src/host'

// The browser draws the dashboard inside this layout, so its boundary is the dashboard's.
export { DashboardFailureScreen as ErrorBoundary } from '../src/AppStateScreen'

const web = Platform.OS === 'web'

export default function Layout() {
  useLayoutEffect(finishDashboardFrame, [])
  const session = authClient.useSession()
  const [fontsReady, fontError] = useDashboardFonts()
  const dark = useColorScheme() === 'dark'
  const firstReadFailed = Boolean(useDashboardPageUnavailable()?.read_failure)
  const signedIn = Boolean(session.data)
  const updateRequired = useUpdateRequired()
  const sessionRestored = useRef(false)
  useEffect(() => {
    if (!session.isPending) sessionRestored.current = true
  }, [session.isPending])
  usePushTap(session.data?.user.id, fontsReady && !session.isPending && !session.error)
  // The browser signs in on Blawby's own sign-in page, which returns to the address it was sent from.
  const signedOut = web && !firstReadFailed && !session.isPending && !session.error && !signedIn
  useEffect(() => {
    if (signedOut) window.location.assign(buildLoginUrl({ redirect: window.location.pathname + window.location.search }))
  }, [signedOut])
  if (fontError) throw fontError
  if (updateRequired && fontsReady) return <UpdateRequiredScreen />
  if (firstReadFailed) return fontsReady ? <><DashboardScreen /><Slot /></> : <ActivityIndicator />
  if (isUnreachable(session.error) && !session.data) return <OfflineScreen retry={session.refetch} />
  if (session.error && !isUnreachable(session.error)) throw session.error
  // Once the native stack is mounted, keep the invitation route in it while sign-in refreshes the session.
  if (!fontsReady || (session.isPending && (web || !sessionRestored.current)) || signedOut) return <ActivityIndicator />
  // The browser keeps its own history and its reader is signed in by now. Its one dashboard screen follows the address, keeping what it has read
  // and drawn; the router beneath records each visit in the browser's history.
  if (Platform.OS === 'web') return <><DashboardScreen /><Slot /></>
  return <NativeStack signedIn={signedIn} dark={dark} sessionId={session.data?.session.id} userId={session.data?.user.id} />
}

function NativeStack({ signedIn, dark, sessionId, userId }: { signedIn: boolean; dark: boolean; sessionId?: string; userId?: string }) {
  const scope = usePathname().split('/')[2]
  const documents = useMemo(() => createDocuments(() => api, () => reportExpoError), [scope, sessionId, userId])
  // The connection ends with the session, and behind the update screen, which takes this stack away.
  useEffect(() => signedIn ? () => { void platform.ended(buildLoginUrl()) } : undefined, [signedIn])
  // Android draws the app under a transparent status bar whose icons are white unless asked otherwise; a sheet copies the app's choice.
  return <DashboardDocuments.Provider value={documents}><StatusBar barStyle={dark ? 'light-content' : 'dark-content'} /><Stack screenOptions={{ headerShown: false }}>
    <Stack.Protected guard={signedIn}>
      <Stack.Screen name="index" />
      <Stack.Screen name="dashboard/[...path]" dangerouslySingular={screenId} />
    </Stack.Protected>
    <Stack.Protected guard={!signedIn}>
      <Stack.Screen name="sign-in" />
    </Stack.Protected>
    <Stack.Screen name="invitation" />
  </Stack></DashboardDocuments.Provider>
}

import React, { useEffect, useMemo, useRef } from 'react'
import { ActivityIndicator, Platform, StatusBar, useColorScheme } from 'react-native'
import { Stack } from 'expo-router/stack'
import { Slot } from 'expo-router/build/views/Navigator'
import { usePathname } from 'expo-router/build/hooks/usePathname'
import { useLocales } from 'expo-localization'
import { useUnstableGlobalHref } from 'expo-router/build/hooks/useUnstableGlobalHref'
import { createDocuments, DashboardDocuments } from '@blawby/dashboard/native'
import { api, useUpdateRequired } from '../src/api'
import { reportExpoError } from '../src/error-report'
import { buildLoginUrl } from '../../../shared/auth/return-target'
import { authClient } from '../src/auth'
// The browser's platform also starts the arriving screens' code as it loads, ahead of the first draw.
import { platform } from '../src/platform'
import { useDashboardFonts } from '../src/fonts'
import { usePushTap } from '../src/use-push-tap'
import { readWorkspaces } from '../src/workspace'
import { isUnreachable } from '@blawby/dashboard/host'
import { OfflineScreen, RouteFailureScreen, UpdateRequiredScreen } from '../src/AppStateScreen'
import { dashboardPageUnavailable } from '../src/web/dashboard-page'

export { DashboardFailureScreen as ErrorBoundary } from '../src/AppStateScreen'

const web = Platform.OS === 'web'

export default function Layout() {
  const session = authClient.useSession()
  const [fontsReady, fontError] = useDashboardFonts()
  const dark = useColorScheme() === 'dark'
  const firstReadFailed = Boolean(dashboardPageUnavailable(useUnstableGlobalHref())?.read_failure)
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
  if (firstReadFailed) return fontsReady ? <Slot /> : <ActivityIndicator />
  if (isUnreachable(session.error) && !session.data) return <OfflineScreen retry={session.refetch} />
  if (session.error && !isUnreachable(session.error)) throw session.error
  // Once the native stack is mounted, keep the invitation route in it while sign-in refreshes the session.
  if (!fontsReady || (session.isPending && (web || !sessionRestored.current)) || signedOut) return <ActivityIndicator />
  // A route whose code fails to load has no boundary of its own. Caught above the navigator, it would unmount it, and the router would then
  // rewrite the address to `/`: it is caught inside, for this slot's screens and the ones nested in them.
  if (web) return <Slot unstable_screenErrorBoundary={RouteFailureScreen} />
  return <NativeStack signedIn={signedIn} dark={dark} sessionId={session.data?.session.id} userId={session.data?.user.id} />
}

function NativeStack({ signedIn, dark, sessionId, userId }: { signedIn: boolean; dark: boolean; sessionId?: string; userId?: string }) {
  const scope = usePathname().split('/')[2]
  // Android can change the app language without restarting. The server translates both the tabs and their documents.
  const languages = useLocales().map(locale => locale.languageTag).join(',')
  const previousLanguages = useRef(languages)
  useEffect(() => {
    if (previousLanguages.current === languages) return
    previousLanguages.current = languages
    if (sessionId) void readWorkspaces()
  }, [languages, sessionId])
  const documents = useMemo(() => createDocuments(() => api, () => (error, context, diagnostic) => reportExpoError(error, context, undefined, diagnostic)), [scope, sessionId, userId, languages])
  // The connection ends with the session, and behind the update screen, which takes this stack away.
  useEffect(() => signedIn ? () => { void platform.ended(buildLoginUrl()) } : undefined, [signedIn])
  // Android draws the app under a transparent status bar whose icons are white unless asked otherwise; a sheet copies the app's choice.
  return <DashboardDocuments.Provider value={documents}><StatusBar barStyle={dark ? 'light-content' : 'dark-content'} /><Stack screenOptions={{ headerShown: false }}>
    <Stack.Protected guard={signedIn}>
      <Stack.Screen name="index" />
      <Stack.Screen name="dashboard" />
    </Stack.Protected>
    <Stack.Protected guard={!signedIn}>
      <Stack.Screen name="sign-in" />
    </Stack.Protected>
    <Stack.Screen name="invitation" />
  </Stack></DashboardDocuments.Provider>
}

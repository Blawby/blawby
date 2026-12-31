import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, useColorScheme, useWindowDimensions, View } from 'react-native'
import { Text } from '@blawby/dashboard/typography'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { ErrorBoundaryProps } from 'expo-router'
import { useRouter } from 'expo-router/build/hooks/useRouter'
import { usePathname } from 'expo-router/build/hooks/usePathname'
import { FailureCard, inkOf, NotFound, Offline, OfflineBanner, retryScreen, ShellNav } from '@blawby/dashboard/native'
import { readRefused } from '@blawby/dashboard/host'
import { buildLoginUrl, buildPostLoginUrl, teamThreadAccountSwitchUrl } from '../../../shared/auth/return-target'
import { dashboardUnavailable, type DashboardPage } from '../../../shared/dashboard-first-paint'
import { finishDashboardFrame } from '../../../shared/dashboard-frame'
import { dashboardPresentation } from '../../../shared/dashboard-presentation'
export { appWords } from './app-words'
import { appWords } from './app-words'
import { apiBaseUrl, authClient } from './auth'
import { reportExpoError } from './error-report'
import { platform } from './platform'
import { useWorkspace } from './workspace'


const useInk = () => inkOf(dashboardPresentation, useColorScheme() === 'dark' ? 'dark' : 'light')

export function OfflineScreen({ retry }: { retry(): void }) {
  const ink = useInk()
  const { offline, retry: label } = appWords()
  return <SafeAreaView style={{ flex: 1, backgroundColor: ink.background }}>
    <OfflineBanner status={offline.status} ink={ink} />
    {/* Metro bundles this illustration so it is available during a cold offline start. */}
    {/* eslint-disable-next-line @typescript-eslint/no-require-imports */}
    <Offline {...offline} image={require('../../../public/images/empty-states/offline.webp')} ink={ink}
      retryLabel={label} retry={retry} connectivity={platform.connectivity} />
  </SafeAreaView>
}

function StateScreen({ title, detail, label, action, back, testID }: { title: string; detail?: string; label: string; action: 'back' | (() => void); back?: string; testID: string }) {
  const router = useRouter()
  const goBack = () => {
    if (router.canGoBack()) router.back()
    else void platform.land(Platform.OS === 'web' ? buildPostLoginUrl() : '/', router)
  }
  const ink = useInk()
  return <View testID={testID} style={{ flex: 1, gap: 16, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: ink.background }}>
    <Text accessibilityRole="header" style={{ color: ink.text, fontSize: 24, fontWeight: '600', textAlign: 'center' }}>{title}</Text>
    {detail ? <Text style={{ color: ink.secondary, textAlign: 'center' }}>{detail}</Text> : null}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 12 }}>
      <Pressable accessibilityRole="button" onPress={action === 'back' ? goBack : action} style={{ padding: 12, borderRadius: 8, backgroundColor: ink.text }}>
        <Text style={{ color: ink.background, fontWeight: '600' }}>{label}</Text>
      </Pressable>
      {back ? <Pressable accessibilityRole="button" testID="app-state-back" onPress={goBack} style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: ink.border }}>
        <Text style={{ color: ink.text, fontWeight: '600' }}>{back}</Text>
      </Pressable> : null}
    </View>
  </View>
}

/** The server no longer supports this version. It holds only iPhone builds to a minimum (server/middleware/00.app-version.ts). */
export function UpdateRequiredScreen() {
  const { title, detail, action } = appWords().updateRequired
  return <StateScreen testID="app-update-required" title={title} detail={detail} label={action} action={() => void Linking.openURL('https://apps.apple.com/app/id6823834381')} />
}

export function InvitationUnavailableScreen({ title }: { title: string }) {
  return <StateScreen testID="invitation-unavailable" title={title} label={appWords().back} action="back" />
}

/**
 * The dashboard route's boundary. A screen's document read the server refused (already reported where it was read) opens its status's screen,
 * with no Try again: 401 opens sign-in, 403 explains the scope refused, and 404 opens not found.
 * Anything else is the failure screen, as on every other route.
 */
export function DashboardFailureScreen(props: ErrorBoundaryProps) {
  useLayoutEffect(() => finishDashboardFrame('failure'), [])
  const refused = readRefused(props.error)
  if (refused?.status === 401) return <SessionEnded retry={props.retry} />
  const unavailable = dashboardUnavailable(refused?.status ?? 500, refused?.code)
  if (unavailable === 'business') return <BusinessUnavailableScreen />
  if (unavailable === 'forbidden') {
    const slug = (refused?.cause as { data?: { workspace_slug?: unknown } } | undefined)?.data?.workspace_slug
    return <PageForbiddenScreen to={typeof slug === 'string' ? `/dashboard/${encodeURIComponent(slug)}` : undefined} />
  }
  if (unavailable === 'page') {
    // A screen that knows what is missing says it, from the catalog, and names where Back goes.
    return <NotFoundScreen detail={refused?.details.detail} to={refused?.details.return_to} />
  }
  return <FailureScreen {...props} />
}

/** A screen of the web navigator that could not be drawn: the failure covers what its layout draws around it. */
export function RouteFailureScreen(props: ErrorBoundaryProps) {
  return <View style={StyleSheet.absoluteFill}><DashboardFailureScreen {...props} /></View>
}

/** The session ended: it is signed out here too, and sign-in returns to this address. A sign-out that fails says so once, here. */
function SessionEnded({ retry }: Pick<ErrorBoundaryProps, 'retry'>) {
  const pathname = usePathname()
  const [failure, setFailure] = useState<Error>()
  useEffect(() => {
    authClient.signOut(undefined, { throw: true }).then(() => platform.ended(buildLoginUrl({ redirect: pathname })))
      .catch((cause: unknown) => setFailure(cause instanceof Error ? cause : new Error('Sign-out failed', { cause })))
  }, [pathname])
  if (failure) return <FailureScreen error={failure} retry={retry} />
  return <View style={{ flex: 1 }} />
}

/** What a route that failed shows: reported here, with Try again. */
export function FailureScreen({ error, retry }: ErrorBoundaryProps) {
  const words = appWords()
  const pathname = usePathname()
  const reported = useRef<Error>(undefined)
  useEffect(() => {
    if (reported.current === error) return
    reported.current = error
    void reportExpoError(error, 'Expo Router error boundary', pathname)
  }, [error, pathname])
  return <StateScreen testID="app-failure" title={words.failed} detail={words.detail} label={words.retry} action={() => void retryScreen(error, retry)} back={words.back} />
}

/** An address naming a business the person isn't in: said plainly, with the way to the businesses they are in. */
export function BusinessUnavailableScreen() {
  return <NotFoundScreen businessMissing />
}

/** The workspace is available, but this page needs a different permission. */
export function PageForbiddenScreen({ to }: { to?: string }) {
  return <NotFoundScreen to={to} />
}

/** An address with nothing at it, with the way back: where the person came from, else where their session opens. */
export function NotFoundScreen({ businessMissing = false, to: returnTo, detail }: { businessMissing?: boolean; to?: string; detail?: string }) {
  const words = appWords()
  const { width } = useWindowDimensions()
  const pathname = usePathname()
  const scope = pathname.split('/')[2]
  const session = authClient.useSession()
  const { workspace, ready, failure } = useWorkspace(businessMissing || scope === 'account' ? null : scope ?? null, session.data?.session && { ...session.data.session, ...businessMissing && { activeOrganizationId: null } })
  const ink = useInk()
  const router = useRouter()
  const [switchFailure, setSwitchFailure] = useState(false)
  if (failure) throw failure.cause
  const to = returnTo ?? (businessMissing ? '/dashboard/select-organization' : scope && scope !== 'account' ? `/dashboard/${scope}` : workspace?.sections[0]?.to ?? '/dashboard/account')
  const go = (to: string) => router.replace(to as `/dashboard/${string}`)
  async function switchOnWeb(address: string) {
    try {
      await Linking.openURL(address)
    } catch {
      setSwitchFailure(true)
    }
  }
  const switchAccount = teamThreadAccountSwitchUrl(pathname)
  return <SafeAreaView style={{ flex: 1, backgroundColor: ink.background, flexDirection: width < 768 ? 'column-reverse' : 'column' }}>
    {ready && workspace ? <View><ShellNav workspace={workspace} tabs={businessMissing ? [] : workspace.sections} ink={ink} origin={apiBaseUrl} go={go} intent={() => {}} /></View> : null}
    {ready ? <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <NotFound ink={ink} origin={apiBaseUrl} title={words.notFound} detail={detail ?? words.notFoundDetail}
        back={{ label: businessMissing ? words.businessUnavailable.action : words.back, go: () => { if (to === pathname) void platform.land(to, router); else go(to) } }} />
      {switchAccount && <Pressable accessibilityRole="link" style={{ padding: 12 }} onPress={() => {
        if (Platform.OS === 'web') window.location.assign(teamThreadAccountSwitchUrl(window.location.pathname + window.location.search) ?? switchAccount)
        else void switchOnWeb(new URL(switchAccount, apiBaseUrl).href)
      }}><Text style={{ color: ink.accent }}>{words.switchAccount}</Text></Pressable>}
      {switchFailure && <Text accessibilityRole="alert" style={{ color: ink.text }}>{words.failed}</Text>}
    </View> : <ActivityIndicator />}
  </SafeAreaView>
}

/** The same failed-read card used in a pane, for a read that failed before the shell had any documents. */
export function DashboardReadFailureScreen({ failure, retry }: { failure: NonNullable<DashboardPage['read_failure']>; retry(): void }) {
  const ink = useInk()
  return <SafeAreaView style={{ flex: 1, backgroundColor: ink.background, alignItems: 'center', justifyContent: 'center', padding: 16 }}>
    <FailureCard testID="dashboard-first-paint-failure" ink={ink} origin={apiBaseUrl}
      failure={{ ...failure, message: failure.title, retry }} />
  </SafeAreaView>
}

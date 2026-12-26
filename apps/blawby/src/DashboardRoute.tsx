import React, { createContext, use, useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, Platform, View } from 'react-native'
import { Text } from '@blawby/dashboard/typography'
import { SafeAreaInsetsContext, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useLocalSearchParams } from 'expo-router/build/hooks/useLocalSearchParams'
import { usePathname } from 'expo-router/build/hooks/usePathname'
import { usePreventRemove } from 'expo-router/build/react-navigation/core/usePreventRemove'
import { useIsFocused } from 'expo-router/build/useIsFocused'
import type { NavigationState } from 'expo-router'
import { router } from 'expo-router/build/imperative-api'
import { useNavigationState } from 'expo-router/build/react-navigation/core/useNavigationState'
import { useRoute } from 'expo-router/build/react-navigation/core/useRoute'
import { AddressBoundary, DashboardShell, inkOf, ModalScope, shownDashboardLevels, useScopeModalShown } from '@blawby/dashboard/native'
import { isUnreachable, message } from '@blawby/dashboard/host'
import type { DashboardPage } from '../../../shared/dashboard-first-paint'
import { appWords, BusinessUnavailableScreen, DashboardFailureScreen, DashboardReadFailureScreen, PageForbiddenScreen, OfflineScreen, NotFoundScreen } from './AppStateScreen'
import { authClient } from './auth'
import { accountMenuOpener, createHost, createWriting, dashboardAddress, dashboardVisitAddress, dismiss, openerTab, screenAddress } from './host'
import { platform } from './platform'
import { readTodayWork, useWorkspace } from './workspace'

export { DashboardFailureScreen as ErrorBoundary } from './AppStateScreen'

export const WebVisit = createContext<{ state: NavigationState; writing: ReturnType<typeof createWriting>; unavailable: DashboardPage | null } | null>(null)

/** A browser restore supplies the navigation state it returns to. Device Back supplies a pop count. */
function leavingFor(state: NavigationState, action: { type: string; payload?: object }) {
  let route
  if (action.type === 'RESET') {
    const target = action.payload as NavigationState
    route = target.routes[target.index]
    while (route?.state) route = route.state.routes[route.state.index ?? 0]
  } else {
    const { count = 1 } = (action.payload ?? {}) as { count?: number }
    route = state.routes[state.index - count]
  }
  return route
}

/** The focused route attaches the layout's pending edits to Expo Router's removal and browser unload handling. */
function HeldWriting({ state, writing }: { state: NavigationState; writing: ReturnType<typeof createWriting> }) {
  const held = useSyncExternalStore(writing.subscribe, writing.held, () => false)
  const release = usePreventRemove(held, ({ data, repeat }) => {
    const target = leavingFor(state, data.action)
    const back = Platform.OS === 'web' && data.action.type === 'RESET'
      ? state.routes.findIndex((route, index) => index < state.index && route.key === target?.key) : -1
    // A browser restore resets the root, whose index is unchanged. Pop the dashboard visit to move the browser's history index too.
    void writing.leaves(dashboardVisitAddress(target), back < 0 ? repeat : () => {
      release()
      router.dismiss(state.index - back)
    })
  })
  useLayoutEffect(() => {
    writing.release = release
    return () => { if (writing.release === release) writing.release = undefined }
  }, [writing, release])
  return null
}

function WebRoute() {
  const visit = use(WebVisit)
  if (!visit) throw new Error('Dashboard route is outside its layout')
  const { unavailable: initial, state, writing } = visit
  if (initial?.unavailable?.state === 'business') return <BusinessUnavailableScreen />
  if (initial?.unavailable?.state === 'forbidden') return <PageForbiddenScreen to={initial.unavailable.return_to} />
  if (initial?.unavailable?.state === 'page') return <NotFoundScreen detail={initial.unavailable.detail} to={initial.unavailable.return_to} />
  if (initial?.unavailable?.state === 'read') {
    if (!initial.read_failure) throw new Error('Missing dashboard read failure details')
    return <DashboardReadFailureScreen failure={initial.read_failure} retry={() => window.location.reload()} />
  }
  return <HeldWriting state={state} writing={writing} />
}

function NativeRoute() {
  const { key, name } = useRoute()
  const url = dashboardAddress(name, useLocalSearchParams())
  const activeScope = usePathname().split('/')[2]
  const covered = !useIsFocused()
  const state = useNavigationState(state => state)
  const [writing] = useState(createWriting)
  return <DashboardRoute url={url} activeScope={activeScope} covered={covered} state={state} writing={writing} visit={key}>
    <HeldWriting state={state} writing={writing} />
  </DashboardRoute>
}

interface DashboardRouteProps {
  url: string
  activeScope?: string
  covered?: boolean
  state: NavigationState
  writing: ReturnType<typeof createWriting>
  visit?: string
  children?: React.ReactNode
}

/** Draws the server-defined panes. The web layout keeps this view mounted across the visits that share its panes. */
export function DashboardRoute(props: DashboardRouteProps) {
  return <AddressBoundary address={screenAddress(props.url)} caught={(error, retry) => <DashboardFailureScreen error={error} retry={retry} />}>
    <DashboardContent {...props} />
  </AddressBoundary>
}

function DashboardContent({ url, activeScope, covered = false, state, writing, visit, children }: DashboardRouteProps) {
  const [pathname, search] = url.split('?') as [string, string?]
  const query = Object.fromEntries(new URLSearchParams(search))
  const session = authClient.useSession()
  const scope = pathname.split('/')[2]
  const { workspace, business, routed, ready, failure, chrome, load } = useWorkspace(scope === 'account' ? null : scope ?? null, session.data?.session)
  const declared = useMemo(() => shownDashboardLevels(url), [url])
  const tab = visit && openerTab(state.routes, visit, declared)
  const levels = useMemo(() => tab && tab !== declared[0]?.tab ? declared.map(level => ({ ...level, tab })) : declared, [declared, tab])
  const user = session.data?.user
  const stack = useRef(state)
  stack.current = state
  const leave = useCallback((to: string) => dismiss(stack.current, to), [])
  const shell = platform.useShell({ pathname, url, levels, organizationId: business?.id ?? null, userId: user?.id, sessionId: session.data?.session.id, covered, dismiss: leave })
  const org = levels.at(-1)?.org ?? null
  // One host per business: a screen reads its document again for a new host, as for a new session, so moving between screens keeps this one.
  const here = useRef({ path: pathname, query })
  here.current = { path: pathname, query }
  const host = useMemo(() => ({ ...createHost({ org, organizationId: routed?.id ?? null, userId: user?.id, here, stack, writing }), loaded: (document: Parameters<typeof shell.loaded>[0]) => {
    shell.loaded(document)
    if (routed && typeof document.has_today_work === 'boolean') readTodayWork(routed.id, document.has_today_work)
  } }), [org, routed?.id, user?.id, writing])
  const insets = useSafeAreaInsets()
  const words = useMemo(appWords, [])
  const account = useMemo(() => user ? { name: user.name || user.email, image: user.image ?? null } : undefined, [user?.name, user?.email, user?.image])
  // A covered screen of another workspace stops drawing once its own sheet has left: taken away while up, iOS would still be dismissing it as
  // the next screen's opens.
  const modalScope = useRef({}).current
  const modalShown = useScopeModalShown(modalScope)
  if (covered && scope !== activeScope && !modalShown) {
    const menu = activeScope === 'account' ? state.routes[accountMenuOpener(state)] : undefined
    if (!menu || menu.key !== visit) return null
  }
  if (!levels.length) return <NotFoundScreen />
  // A business address the person's businesses don't include opens none of its tabs.
  if (org && ready && !business) return <BusinessUnavailableScreen />
  const transportFailure = isUnreachable(failure?.cause)
  if (transportFailure && !chrome) return <OfflineScreen retry={load} />
  const unreachable = chrome?.unreachable_label ?? words.unreachable
  const problem = failure && message(failure.cause, unreachable)
  const card = transportFailure && chrome ? {
    title: chrome.page_failure_label, message: unreachable, image: chrome.load_failure_image, retry_label: chrome.retry_label, retry: load,
  } : undefined
  const impersonated = (session.data?.session as { impersonatedBy?: string } | undefined)?.impersonatedBy
  return <View style={{ flex: 1, backgroundColor: workspace && inkOf(workspace.presentation, shell.colorScheme ?? 'light').background }}>
    {children}
    {/* The edges this view keeps clear are not kept clear again inside it: a footer that takes the bottom inset itself takes none here. */}
    <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}><SafeAreaInsetsContext.Provider value={{ ...insets, top: 0, bottom: 0 }}>
      {card || ready && !problem ? <ModalScope.Provider value={modalScope}><DashboardShell key={JSON.stringify([session.data?.session.id, user?.id, org, routed?.id])} host={host} url={url} levels={levels} failure={card} workspace={workspace} words={words} personal={!business} covered={covered} colorScheme={shell.colorScheme} unread={shell.unread} todayWork={business?.has_today_work}
        initialDocuments={shell.initialDocuments} account={account} impersonating={impersonated ? user?.email : undefined} /></ModalScope.Provider>
        : problem ? <Text accessibilityRole="alert">{problem}</Text> : <ActivityIndicator />}
    </SafeAreaInsetsContext.Provider></SafeAreaView>
  </View>
}

export default Platform.OS === 'web' ? WebRoute : NativeRoute

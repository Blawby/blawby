import React, { createContext, use, useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, Platform, useWindowDimensions, View } from 'react-native'
import { Text } from '@blawby/dashboard/typography'
import { SafeAreaInsetsContext, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import type { Href, NavigationState } from 'expo-router'
import { useLocalSearchParams } from 'expo-router/build/hooks/useLocalSearchParams'
import { usePathname } from 'expo-router/build/hooks/usePathname'
import { useRouter } from 'expo-router/build/hooks/useRouter'
import { useNavigationState } from 'expo-router/build/react-navigation/core/useNavigationState'
import { usePreventRemove } from 'expo-router/build/react-navigation/core/usePreventRemove'
import { useRoute } from 'expo-router/build/react-navigation/core/useRoute'
import { useIsFocused } from 'expo-router/build/useIsFocused'
import { AddressBoundary, DashboardShell, inkOf, ModalScope, shownDashboardLevels, useScopeModalShown } from '@blawby/dashboard/native'
import { isUnreachable, message } from '@blawby/dashboard/host'
import type { DashboardPage } from '../../../shared/dashboard-first-paint'
import { dashboardPresentation, dashboardWidths } from '../../../shared/dashboard-presentation'
import { handleDashboardLinks } from '../app/+native-intent'
import { appWords, BusinessUnavailableScreen, DashboardFailureScreen, DashboardReadFailureScreen, PageForbiddenScreen, OfflineScreen, NotFoundScreen } from './AppStateScreen'
import { authClient } from './auth'
import { accountMenuOpener, createHost, createWriting, dashboardAddress, dashboardVisitAddress, dismiss, openerTab, reservationOpener, screenAddress, sheetOpener } from './host'
import { platform } from './platform'
import { presentWorkspacePush } from './use-push-tap.ts'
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
function HeldWriting({ state, writing, covered }: { state: NavigationState; writing: ReturnType<typeof createWriting>; covered?: boolean }) {
  const router = useRouter()
  const held = useSyncExternalStore(writing.subscribe, writing.held, () => false)
  const release = usePreventRemove(held && !covered, ({ data, repeat }) => {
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
  const router = useRouter()
  const { key, name } = useRoute()
  const url = dashboardAddress(name, useLocalSearchParams())
  const activeScope = usePathname().split('/')[2]
  const covered = !useIsFocused()
  const state = useNavigationState((state: NavigationState<Record<string, { scope: string }>>) => state)
  const { width } = useWindowDimensions()
  const [openedCompact] = useState(width < dashboardWidths.lg)
  const [writing] = useState(createWriting)
  const modalScope = useRef({}).current
  const modalShown = useScopeModalShown(modalScope)
  // A phone pushes the reservation over its thread. Once both fit, reveal the original composer before a second one mounts.
  const revealPair = openedCompact && width >= dashboardWidths.lg && !covered && state.routes[state.index]?.key === key
    && !modalShown && !writing.held() && reservationOpener(state) !== undefined
  useLayoutEffect(() => {
    if (revealPair) router.dismiss()
  }, [revealPair, router])
  const scope = url.split('?')[0]?.split('/')[2]
  const visitIndex = state.routes.findIndex(route => route.key === key)
  const visitScope = state.routes[visitIndex]?.params.scope
  // A new push into a workspace keeps only the contiguous visits beneath it mounted.
  const inActiveWorkspace = scope === activeScope
    && state.routes.slice(visitIndex + 1, state.index + 1).every(route => route.params.scope === visitScope)
  // A covered workspace's dialog gets its dismissal callback before the workspace unmounts.
  const showVisit = !covered || inActiveWorkspace || modalShown
    || (activeScope === 'account' && state.routes[accountMenuOpener(state)]?.key === key)
  const [linkFailure, setLinkFailure] = useState<{ cause: unknown }>()
  useLayoutEffect(() => {
    if (covered) return
    let focused = true
    const unlisten = handleDashboardLinks(async to => {
      if (screenAddress(url) === screenAddress(to)) return true
      // A push keeps this visit in history, so ask before leaving held edits. A clean visit can enqueue before focus changes.
      try {
        if (writing.held() && !await writing.leaves(to)) return false
        if (!focused) return false
        router.push(to as Href)
        return true
      } catch (cause) {
        setLinkFailure({ cause })
        return false
      }
    })
    return () => { focused = false; unlisten() }
  }, [covered, url, writing, router])
  if (linkFailure) throw linkFailure.cause
  return <>
    <HeldWriting state={state} writing={writing} covered={covered} />
    {showVisit && !revealPair ? <ModalScope.Provider value={modalScope}>
      <DashboardRoute url={url} covered={covered} state={state} writing={writing} visit={key} />
    </ModalScope.Provider> : null}
  </>
}

interface DashboardRouteProps {
  url: string
  covered?: boolean
  state: NavigationState
  writing: ReturnType<typeof createWriting>
  visit?: string
}

/** Draws the server-defined panes. The web layout keeps this view mounted across the visits that share its panes. */
export function DashboardRoute(props: DashboardRouteProps) {
  return <AddressBoundary address={screenAddress(props.url)} caught={(error, retry) => <DashboardFailureScreen error={error} retry={retry} />}>
    <DashboardContent {...props} />
  </AddressBoundary>
}

function DashboardContent({ url, covered = false, state, writing, visit }: DashboardRouteProps) {
  const router = useRouter()
  const [pathname, search] = url.split('?') as [string, string?]
  const query = Object.fromEntries(new URLSearchParams(search))
  const session = authClient.useSession()
  const scope = pathname.split('/')[2]
  const { workspace, business, routed, ready, mailboxes, failure, chrome, load } = useWorkspace(scope === 'account' ? null : scope ?? null, session.data?.session)
  const declared = useMemo(() => shownDashboardLevels(url), [url])
  const tab = visit && openerTab(state.routes, visit, declared)
  const levels = useMemo(() => tab && tab !== declared[0]?.tab ? declared.map(level => ({ ...level, tab })) : declared, [declared, tab])
  const user = session.data?.user
  const pushUserId = !session.isPending && !session.error ? user?.id : undefined
  const visibleBusinessId = !covered && levels.length ? business?.id : undefined
  useLayoutEffect(() => {
    if (Platform.OS === 'ios' && pushUserId && visibleBusinessId) {
      return presentWorkspacePush(pushUserId, visibleBusinessId)
    }
  }, [pushUserId, visibleBusinessId])
  const stack = useRef(state)
  stack.current = state
  const leave = useCallback((to: string) => dismiss(router, stack.current, to), [router])
  const shell = platform.useShell({ pathname, url, levels, organizationId: business?.id ?? null, workspaceReady: ready, mailboxes, userId: user?.id, sessionId: session.data?.session.id, covered, dismiss: leave })
  const org = levels.at(-1)?.org ?? null
  // One host per business: a screen reads its document again for a new host, as for a new session, so moving between screens keeps this one.
  const here = useRef({ path: pathname, query })
  here.current = { path: pathname, query }
  const host = useMemo(() => ({ ...createHost(router, { org, organizationId: routed?.id ?? null, userId: user?.id, here, stack, writing }), answered: (document: Parameters<typeof shell.answered>[0]) => {
    shell.answered(document)
    if (routed && typeof document.has_today_work === 'boolean') readTodayWork(routed.id, document.has_today_work)
  } }), [org, routed?.id, user?.id, writing, router])
  const insets = useSafeAreaInsets(Platform.OS === 'ios' && Platform.isPad ? { cornerAdaptation: 'vertical' } : undefined)
  const words = useMemo(appWords, [])
  const account = useMemo(() => user ? { name: user.name || user.email, image: user.image ?? null } : undefined, [user?.name, user?.email, user?.image])
  const visits = state.routes.filter(route => !route.isPreloaded)
  const at = visits.findIndex(route => route.key === visit)
  const current = visits[at]
  const nextAddress = current ? dashboardVisitAddress(visits[at + 1]) : undefined
  const nextLayer = nextAddress ? sheetOpener(current, nextAddress) : undefined
  const opener = sheetOpener(visits[at - 1], url) !== undefined
  const coveredByStep = nextLayer === 'step'
  const native = useMemo(() => visit ? { top: insets.top, bottom: insets.bottom, initial: at === 0, opener, coveredByStep } : undefined,
    [visit, insets.top, insets.bottom, at, opener, coveredByStep])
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
  const content = card || ready && !problem ? <DashboardShell key={JSON.stringify([session.data?.session.id, user?.id, org, routed?.id])} host={host} url={url} levels={levels} failure={card} workspace={workspace} words={words} personal={!business} covered={covered} colorScheme={shell.colorScheme} unread={shell.unread} todayWork={business?.has_today_work}
    native={native}
    initialDocuments={shell.initialDocuments} account={account} impersonating={impersonated ? user?.email : undefined} /> : problem ? <Text accessibilityRole="alert">{problem}</Text> : <ActivityIndicator />
  const body = <SafeAreaInsetsContext.Provider value={{ ...insets, top: 0, bottom: 0 }}>{content}</SafeAreaInsetsContext.Provider>
  if (visit && (card || ready && !problem)) return body
  return <View style={{ flex: 1, backgroundColor: inkOf(workspace?.presentation ?? dashboardPresentation, shell.colorScheme ?? 'light').background }}>
    <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}>{body}</SafeAreaView>
  </View>
}

export default Platform.OS === 'web' ? WebRoute : NativeRoute

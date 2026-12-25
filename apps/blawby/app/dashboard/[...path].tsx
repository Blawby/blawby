import React, { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, Platform, View } from 'react-native'
import { Text } from '@blawby/dashboard/typography'
import { SafeAreaInsetsContext, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useGlobalSearchParams } from 'expo-router/build/hooks/useGlobalSearchParams'
import { useLocalSearchParams } from 'expo-router/build/hooks/useLocalSearchParams'
import { usePathname } from 'expo-router/build/hooks/usePathname'
import { useUnstableGlobalHref } from 'expo-router/build/hooks/useUnstableGlobalHref'
import { usePreventRemove } from 'expo-router/build/react-navigation/core/usePreventRemove'
import { useIsFocused } from 'expo-router/build/useIsFocused'
import { useNavigation } from 'expo-router/build/useNavigation'
import { useNavigationState } from 'expo-router/build/react-navigation/core/useNavigationState'
import { useRoute } from 'expo-router/build/react-navigation/core/useRoute'
import { DashboardShell, inkOf, ModalScope, shownDashboardLevels, useScopeModalShown } from '@blawby/dashboard/native'
import { isUnreachable, message, readRefused } from '@blawby/dashboard/host'
import { appWords, BusinessUnavailableScreen, DashboardFailureScreen, DashboardReadFailureScreen, PageForbiddenScreen, OfflineScreen, NotFoundScreen } from '../../src/AppStateScreen'
import { authClient } from '../../src/auth'
import { createHost, createWriting, dashboardAddress, dismiss, openerTab } from '../../src/host'
import { platform } from '../../src/platform'
import { readDashboardPage } from '../../src/page'
import { readTodayWork, useWorkspace } from '../../src/workspace'

const web = Platform.OS === 'web'

// The browser draws one screen for every address; the apps draw one for each.
const browserWriting = web ? createWriting() : undefined

interface Routes { key: string; index: number; routes: readonly { key: string; name: string; params?: object; state?: object }[] }
/** Where a step back leads: how many screens it closes, and the address left on top. The browser's Back names the whole navigation it returns to. */
function wayBack(state: Routes, action: { payload?: object }) {
  let to = action.payload as Partial<Routes> | undefined
  while (to?.routes && to.key !== state.key) to = to.routes[to.index!]?.state as Partial<Routes> | undefined
  const count = to?.routes ? state.index - to.index! : (action.payload as { count?: number } | undefined)?.count ?? 1
  const route = state.routes[state.index - count]
  return { count, to: route?.name === 'dashboard/[...path]' ? dashboardAddress({ ...route.params }) : undefined }
}

/** Keeps the reader on what is not saved when they leave by the device's or the browser's own Back, or close the page. */
function HeldWriting({ writing }: { writing: ReturnType<typeof createWriting> }) {
  const navigation = useNavigation()
  const held = useSyncExternalStore(writing.subscribe, writing.held, () => false)
  const release = usePreventRemove(held, ({ data, repeat }) => {
    const { count, to } = wayBack(navigation.getState() as Routes, data.action)
    void writing.leaves(to).then(leaves => {
      if (!leaves) return
      if (count > 0) navigation.dispatch({ type: 'POP', payload: { count } })
      else repeat()
    })
  })
  useLayoutEffect(() => {
    writing.release = release
    return () => { if (writing.release === release) writing.release = undefined }
  }, [writing, release])
  return null
}

/**
 * Every dashboard URL: resolved to its panes by the dashboard's route table and drawn by the shared shell, under the workspace's own tabs. The apps
 * stack one per screen they push; the browser draws one, from the root layout, that follows its address (app/_layout.tsx).
 */
export function useDashboardPageUnavailable() {
  const href = useUnstableGlobalHref()
  const page = web ? readDashboardPage() : null
  if (!page?.unavailable || !href) return null
  // Expo publishes the new address before it updates browser history.
  const address = (value: string) => {
    const url = new URL(value, window.location.origin)
    url.searchParams.sort()
    return url.pathname + url.search
  }
  return address(page.unavailable.url) === address(href) ? page : null
}

// Keep the router mounted while its dashboard shows a refused read. Its next
// address can then replace the refusal without resetting a healthy dashboard.
class DashboardRouteBoundary extends React.Component<React.PropsWithChildren<{ address: string }>, { address: string; error?: Error }> {
  state: { address: string; error?: Error } = { address: this.props.address }
  static getDerivedStateFromError(error: Error) { return { error } }
  static getDerivedStateFromProps({ address }: { address: string }, state: { address: string; error?: Error }) {
    return address === state.address ? null : { address, error: readRefused(state.error) ? undefined : state.error }
  }
  private retry = () => new Promise<void>(resolve => this.setState({ error: undefined }, resolve))
  render() {
    const { error } = this.state
    return error ? <DashboardFailureScreen error={error} retry={this.retry} /> : this.props.children
  }
}

function useNativeDashboardAddress() {
  return dashboardAddress(useLocalSearchParams())
}
const useDashboardAddress = web ? useUnstableGlobalHref : useNativeDashboardAddress

export function DashboardScreen() {
  const url = new URL(useDashboardAddress() ?? '/', 'https://dashboard.local')
  url.searchParams.sort()
  return <DashboardRouteBoundary address={url.pathname + url.search}><DashboardContent /></DashboardRouteBoundary>
}

function DashboardContent() {
  const pathname = usePathname()
  const initial = useDashboardPageUnavailable()
  if (initial?.unavailable?.state === 'business') return <BusinessUnavailableScreen />
  if (initial?.unavailable?.state === 'forbidden') return <PageForbiddenScreen to={initial.unavailable.return_to} />
  if (initial?.unavailable?.state === 'page') return <NotFoundScreen title={initial.unavailable.title} detail={initial.unavailable.detail} to={initial.unavailable.return_to} />
  if (initial?.read_failure) return <DashboardReadFailureScreen failure={initial.read_failure} retry={() => window.location.reload()} />
  return <DashboardRoute top={pathname} />
}

function DashboardRoute({ top }: { top: string }) {
  const { path, ...params } = (web ? useGlobalSearchParams : useLocalSearchParams)<{ path: string[] } & Record<string, string>>()
  // The router's pathname is the top screen's; a screen the apps stack under another keeps drawing its own address.
  const pathname = web ? top : dashboardAddress({ path })
  const session = authClient.useSession()
  // A screen the app has pushed another over keeps its sheet closed; the browser has one screen.
  const covered = !(web || useIsFocused())
  const query = Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  const url = pathname + (Object.keys(query).length ? '?' + new URLSearchParams(query) : '')
  const scope = pathname.split('/')[2]
  const { workspace, business, routed, ready, failure, chrome, load } = useWorkspace(scope === 'account' ? null : scope ?? null, session.data?.session)
  const declared = useMemo(() => shownDashboardLevels(url), [url])
  // The browser's address is all it knows of where a record was opened from; the apps light the tab of the screen under it.
  const tab = web ? undefined : openerTab(useNavigationState(state => state.routes), useRoute().key, declared)
  const levels = useMemo(() => tab && tab !== declared[0]?.tab ? declared.map(level => ({ ...level, tab })) : declared, [declared, tab])
  const user = session.data?.user
  const navigation = useNavigation()
  const stack = useRef(navigation)
  stack.current = navigation
  const leave = useCallback((to: string) => dismiss(stack.current, to), [])
  const shell = platform.useShell({ pathname, url, levels, organizationId: business?.id ?? null, userId: user?.id, sessionId: session.data?.session.id, covered, dismiss: leave })
  const org = levels.at(-1)?.org ?? null
  // One host per business: a screen reads its document again for a new host, as for a new session, so moving between screens keeps this one.
  const here = useRef({ path: pathname, query })
  here.current = { path: pathname, query }
  const [writing] = useState(() => browserWriting ?? createWriting())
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
  if (covered && scope !== top.split('/')[2] && !modalShown) return null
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
    {web ? null : <HeldWriting writing={writing} />}
    {/* The edges this view keeps clear are not kept clear again inside it: a footer that takes the bottom inset itself takes none here. */}
    <SafeAreaView style={{ flex: 1 }} edges={['top', 'bottom']}><SafeAreaInsetsContext.Provider value={{ ...insets, top: 0, bottom: 0 }}>
      {card || ready && !problem ? <ModalScope.Provider value={modalScope}><DashboardShell key={JSON.stringify([session.data?.session.id, user?.id, org, routed?.id])} host={host} url={url} levels={levels} failure={card} workspace={workspace} words={words} personal={!business} covered={covered} colorScheme={shell.colorScheme} unread={shell.unread} todayWork={business?.has_today_work}
        initialDocuments={shell.initialDocuments} account={account} impersonating={impersonated ? user?.email : undefined} /></ModalScope.Provider>
        : problem ? <Text accessibilityRole="alert">{problem}</Text> : <ActivityIndicator />}
    </SafeAreaInsetsContext.Provider></SafeAreaView>
  </View>
}

// The browser's history moves through this route while the root layout's one screen draws each address.
export default browserWriting ? () => <HeldWriting writing={browserWriting} /> : DashboardScreen

export { DashboardFailureScreen as ErrorBoundary } from '../../src/AppStateScreen'

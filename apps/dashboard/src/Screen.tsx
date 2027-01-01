import { ReadFailure } from './ReadFailure'
import React, { Suspense, startTransition, use, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DocumentReadAddress, useMessage, Said } from './catalog/ink'
import { type Pressable, type ScrollView, ActivityIndicator, Platform, useColorScheme, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Text } from './Typography'
import { CONVERSATION_LEVEL_ID, resolveDashboardLevels, resolveDashboardRoute } from '../../../shared/dashboard-route'
import type { TodayScreenResponse } from '../../../shared/today-screen'
import type { DashboardLayoutAction, DashboardLayoutNode, LayoutDocument } from '../../../shared/dashboard-layout'
import { appendLayoutPage, findLayoutNode, matchesExpectedFields, nextLayoutPage } from './layout-actions'
import type { DashboardProps, DeviceCommand, DeviceSnapshot, RouteAction } from './host'
import { DeviceView, Layout, type ItemFailure } from './Layout'
import { DocumentSheet } from './DocumentSheet'
import { dialogOpen, DialogsHidden } from './Dialog'
import { FieldScroll } from './KeyboardSpace'
import { usePull } from './pull'
import { useDeadline } from './deadline'
// A form's code is the catalog's, which the browser downloads when a form first opens.
import { FormSheet, loadLayoutReader } from './screens'
import { SurfaceBack, SurfaceFit } from './SaveBar'
import { inkOf } from './ink'
import { useBreakpoints } from './shell/breakpoints'

type ScreenDocument = TodayScreenResponse | LayoutDocument
type LayoutRoute = Extract<DashboardLayoutAction, { kind: 'route' }>
function routeKey(path: string, origin: string) {
  const url = new URL(path, origin)
  url.searchParams.sort()
  return url.origin + url.pathname + url.search
}
function findDialog(node: DashboardLayoutNode, route: string, origin: string): RouteAction | undefined {
  const actions = [node.action, ...(node.options ?? []).map(option => option.action)]
  for (const action of actions) {
    if (action?.kind === 'route' && action.presentation === 'dialog' && routeKey(action.to, origin) === route) return action
  }
  for (const child of node.children ?? []) {
    const result = findDialog(child, route, origin)
    if (result) return result
  }
}
/** Where each document was last scrolled to. A browser visit unmounts the screen it leaves, so Back draws it again here. */
const scrolled = new Map<string, number>()

/** One server layout document: Today, the Inbox and the screens they open, with its dialogs, actions and paging. */
export function Screen({ host, screen: kind, documentPath, route, initialDocument, served, revalidate, colorScheme }: DashboardProps) {
  const say = useMessage(undefined, host)
  const paneDismiss = useContext(SurfaceBack)
  const fitted = useContext(SurfaceFit)
  const paneDocument = useContext(DocumentReadAddress)
  const { lg } = useBreakpoints()
  // The height of what floats over the content, which scrolls clear of it.
  const [floatingHeight, setFloatingHeight] = useState(0)
  const [path, setPath] = useState(documentPath)
  // The inline document draws before the decoder downloads and is read by it once drawn. Every other document is read before it draws.
  const webReader = Platform.OS === 'web' && initialDocument !== undefined && !served ? loadLayoutReader() : undefined
  const seedReader = initialDocument !== undefined && !served
    ? webReader ? webReader.exports ?? use(webReader)
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      : require('./layout-reader') as typeof import('./layout-reader')
    : undefined
  const readSeed = () => seedReader ? seedReader.readLayout(kind, initialDocument) : initialDocument as ScreenDocument | undefined
  const [address, setAddress] = useState(documentPath)
  const [document, setDocument] = useState<ScreenDocument | undefined>(readSeed)
  const lastRead = useRef(initialDocument)
  const pages = useRef(1)
  const views = useRef(new Map<string, number>())
  // A page opened from this screen starts at its top; a filter that replaces it keeps the reader's place.
  const opening = useRef(false)
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const offset = useRef(scrolled.get(documentPath) ?? 0)
  const restoreOffset = useRef<number | undefined>(scrolled.get(documentPath))
  const [device, setDevice] = useState<DeviceSnapshot>()
  // A failed read keeps its cause: drawn, a refusal says its sentence and anything else throws to the framework's error boundary.
  const [documentError, setDocumentError] = useState<string | null>(null)
  const [deviceError, setDeviceError] = useState(false)
  const [pageError, setPageError] = useState('')
  const [actionError, setActionError] = useState<{ detail: string } | null>(null)
  const [failures, setFailures] = useState<ReadonlyMap<string, ItemFailure>>(new Map())
  const [nativeDialogRoute, setNativeDialogRoute] = useState(route)
  // Each running action holds the control it started from; another card or row on the screen stays usable meanwhile.
  const [acting, setActing] = useState<ReadonlySet<string>>(new Set())
  const running = useRef(new Set<string>())
  const latest = useRef(0)
  // The refresh in flight, which an appended page supersedes and then repeats.
  const refreshing = useRef(0)
  // The read an append started last: it reads the document again once its page joins.
  const appended = useRef(0)
  const seededPath = useRef(initialDocument === undefined || revalidate ? undefined : path)
  const loadedPath = useRef(initialDocument === undefined ? undefined : path)
  const wasServed = useRef(served)
  const currentHost = useRef(host)
  currentHost.current = host
  const { subscribeRefresh } = host
  const painted = useRef(false)
  const deviceRevision = useRef(0)
  const systemScheme = useColorScheme()
  const scheme = colorScheme ?? systemScheme
  if (address !== documentPath) {
    views.current.set(path, pages.current)
    scrolled.set(path, offset.current)
    pages.current = views.current.get(documentPath) ?? 1
    restoreOffset.current = opening.current ? 0 : scrolled.get(documentPath) ?? offset.current
    opening.current = false
    setAddress(documentPath)
    setPath(documentPath)
    lastRead.current = initialDocument
    seededPath.current = initialDocument !== undefined && !revalidate && pages.current === 1 ? documentPath : undefined
    loadedPath.current = initialDocument !== undefined && pages.current === 1 ? documentPath : undefined
    if (initialDocument !== undefined) setDocument(readSeed())
  }
  function restoreScroll() {
    const view = scroll.current
    const target = restoreOffset.current
    if (!view || target === undefined || loadedPath.current !== path) return
    // A web pane can be mounted before it has a viewport. Its layout callback restores the visit when it is shown.
    if (Platform.OS === 'web' && !(view.getScrollableNode() as unknown as HTMLElement | null)?.clientHeight) return
    view.scrollTo({ y: target, animated: false })
    restoreOffset.current = undefined
  }
  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return restoreScroll()
    const frame = requestAnimationFrame(restoreScroll)
    return () => cancelAnimationFrame(frame)
  }, [document, path])
  const covered = useContext(DialogsHidden)
  const origin = host.apiBaseUrl
  const routeUrl = route ? new URL(route, origin) : undefined
  const searchOpen = routeUrl?.searchParams.get('search') === '1' || Boolean(routeUrl?.searchParams.get('q'))
  const searchRoute = searchOpen && route ? routeKey(route, origin) : undefined
  const pendingSearch = useRef<{
    key: string
    to: string
    sentTo?: string
    timer?: ReturnType<typeof setTimeout>
    apply(target: LayoutRoute): LayoutRoute
  }>(undefined)
  const cancelSearch = useCallback(() => {
    const pending = pendingSearch.current
    pendingSearch.current = undefined
    clearTimeout(pending?.timer)
    return pending
  }, [])
  useLayoutEffect(() => {
    // Discard the edit as soon as browser history moves, before the restored route commits.
    if (Platform.OS === 'web' && searchOpen && !covered) window.addEventListener('popstate', cancelSearch)
    return () => {
      if (Platform.OS === 'web' && searchOpen && !covered) window.removeEventListener('popstate', cancelSearch)
      cancelSearch()
    }
  }, [cancelSearch, covered, routeUrl?.pathname, searchOpen])
  useLayoutEffect(() => {
    const pending = pendingSearch.current
    if (pending && pending.sentTo !== searchRoute) cancelSearch()
  }, [cancelSearch, searchRoute])
  const due = useRef<string | undefined>(undefined)
  const refresh = useCallback(async () => {
    due.current = undefined
    const read = ++latest.current
    refreshing.current = read
    try {
      const reader = currentHost.current
      const response = await reader.request(path)
      if (pages.current === 1 && lastRead.current === response) {
        if (latest.current === read) setDocumentError(null)
        return
      }
      const { readLayout } = await loadLayoutReader()
      let parsed = readLayout(kind, response)
      // A refresh keeps the pages already loaded, in their current order.
      for (let count = 1; count < pages.current && latest.current === read; count++) {
        const next = nextLayoutPage(parsed.screen.layout.body)
        if (!next) break
        parsed = appendLayoutPage(parsed, readLayout('layout', await reader.request(next.document.endpoint)), next)
      }
      if (latest.current === read) {
        const shown = lastRead.current !== undefined
        lastRead.current = response
        loadedPath.current = path
        if (shown) startTransition(() => setDocument(parsed))
        else setDocument(parsed)
        setDocumentError(null)
      }
    } catch (cause) {
      if (latest.current === read) setDocumentError(say(cause, 'document'))
    } finally { if (refreshing.current === read) refreshing.current = 0 }
  }, [kind, path, say])
  useEffect(() => {
    if (document && loadedPath.current === documentPath) currentHost.current.loaded?.(document)
  }, [document, documentPath])
  // A late action completion refreshes whatever document is on screen now.
  const current = useRef({ refresh, readDevice: async () => {}, available: false })
  useEffect(() => {
    // A seed the host stops serving (a write changed its document) is read again.
    const expired = wasServed.current && !served
    wasServed.current = served
    if (seededPath.current !== path || expired) {
      seededPath.current = undefined
      void refresh()
    } else if (served) {
      const read = latest.current
      loadLayoutReader().then(({ readLayout }) => readLayout(kind, lastRead.current)).catch((cause: unknown) => {
        if (latest.current === read) setDocumentError(say(cause, 'document'))
      })
    }
    return () => { latest.current++ }
  }, [path, refresh, served, kind, say])
  useEffect(() => {
    // A signal that arrives during a read is read once, when that read ends.
    let subscribed = true, reading = false, stale = false
    async function signalled() {
      if (reading) { stale = true; return }
      reading = true
      do {
        stale = false
        const pending = refresh()
        const read = latest.current
        await pending
        // An append that started during this read reads again once its page joins; another read now would drop that page.
        if (appended.current > read) break
      } while (stale && subscribed)
      reading = false
    }
    const unsubscribe = subscribeRefresh(() => void signalled())
    return () => { subscribed = false; unsubscribe() }
  }, [subscribeRefresh, refresh])
  // A covered visit refreshes when it comes back into view.
  const onDeadline = useEffectEvent(() => {
    if (covered) due.current = path
    else void refresh()
  })
  useEffect(() => {
    if (!covered && due.current === path) void refresh()
  }, [covered, path, refresh])
  useDeadline(document?.screen.stale_at, onDeadline, path)
  const sheet = document && 'sheet' in document.screen ? document.screen.sheet : undefined
  const platform = Platform.OS
  const available = Boolean(sheet && (platform === 'web' || platform === 'ios' || platform === 'android') && sheet.platforms[platform])
  const readDevice = useCallback(async (retry = false) => {
    const read = ++deviceRevision.current
    try {
      const snapshot = await host.device('notificationState', retry)
      if (read === deviceRevision.current) { setDevice(snapshot); setDeviceError(false) }
    } catch (cause) {
      if (read === deviceRevision.current) {
        setDevice(undefined)
        setDeviceError(true)
        void host.reportError(cause, 'Check browser notifications')
      }
    }
  }, [host])
  useEffect(() => { current.current = { refresh, readDevice, available } }, [refresh, readDevice, available])
  useEffect(() => {
    if (!available) { setDevice(undefined); setDeviceError(false); return }
    const unsubscribe = host.subscribeDevice(() => void readDevice())
    void readDevice()
    return () => { deviceRevision.current++; unsubscribe() }
  }, [host, available, readDevice])
  useEffect(() => {
    if (Platform.OS !== 'web') setNativeDialogRoute(route)
  }, [route])
  const dialogRoute = Platform.OS === 'web' ? route : nativeDialogRoute
  const dialog = document && dialogRoute
    ? findDialog(document.screen.layout.header, routeKey(dialogRoute, host.apiBaseUrl), host.apiBaseUrl)
    : undefined

  async function act(run: () => Promise<void>, node = 'screen', failure?: { item: string; title: string; dismiss: string }) {
    if (running.current.has(node)) return
    running.current.add(node)
    setActing(new Set(running.current))
    // A change made from an item says its failure on that item, until the item is acted on again; anything else says it over the screen.
    if (failure) setFailures(current => { const next = new Map(current); next.delete(failure.item); return next })
    else setActionError(null)
    try { await run() }
    catch (cause) {
      const detail = say(cause, failure ? 'write' : undefined)
      if (failure) setFailures(current => new Map(current).set(failure.item, { title: failure.title, detail, dismiss: failure.dismiss }))
      else setActionError({ detail })
    }
    finally { running.current.delete(node); setActing(new Set(running.current)) }
  }
  function perform(action: DashboardLayoutAction, node?: string, item?: string) {
    // Released native hosts switch agenda ranges in place. The Expo shell follows the URL and retains each visit for Back.
    const embeddedAgenda = paneDocument === undefined && Platform.OS !== 'web' && action.kind === 'route' && action.document?.kind === 'agenda' ? action.document : undefined
    if (action.kind === 'route' && action.presentation === 'page' && !embeddedAgenda) {
      if (actionError) setActionError(null)
      opening.current = !action.replace
      if (Platform.OS === 'web') {
        const view = scroll.current?.getScrollableNode() as unknown as HTMLElement | undefined
        if (view) {
          offset.current = view.scrollTop
          scrolled.set(path, view.scrollTop)
        }
      }
      return host.openRoute(action).catch(cause => setActionError({ detail: say(cause) }))
    }
    return act(async () => {
      if (action.kind === 'route') {
        if (embeddedAgenda && route && new URL(action.to, host.apiBaseUrl).pathname === new URL(route, host.apiBaseUrl).pathname) {
          setPath(embeddedAgenda.endpoint)
        } else if (action.document && action.presentation === 'dialog') {
          if (Platform.OS === 'web') await host.openRoute(action)
          else setNativeDialogRoute(action.to)
        } else {
          await host.openRoute(action)
        }
      } else if (action.kind === 'submit') {
        const response = await host.request(action.endpoint, action.method, action.body)
        if (!matchesExpectedFields(response, action.expect)) throw new Said(action.failure.unconfirmed)
        const task = action.expect.task
        const workspace = route?.split('?')[0]?.split('/').slice(0, 3).join('/')
        const documents = workspace && task && typeof task === 'object' && typeof task.id === 'string'
          ? resolveDashboardLevels(`${workspace}/tasks/${encodeURIComponent(task.id)}`).map(level => level.documentPath)
          : []
        host.changed?.({ documents })
        await current.current.refresh()
      } else if (action.kind === 'append') {
        const first = document
        if (!first) return
        // The page joins the document on screen now; a refresh landing first would be overwritten, so it is superseded,
        // and read again once the page has joined, so a change it was carrying (an archived conversation) still shows.
        const interrupted = refreshing.current !== 0
        const read = ++latest.current
        appended.current = read
        setPageError('')
        let raw: unknown
        try { raw = await host.request(action.document.endpoint) }
        catch (cause) { if (latest.current === read) setPageError(say(cause, 'read')); return }
        const { readLayout } = await loadLayoutReader()
        const next = readLayout('layout', raw)
        if (latest.current !== read) return
        setDocument(appendLayoutPage(first, next, action))
        pages.current++
        if (interrupted) await current.current.refresh()
      } else if (action.kind === 'dismiss_notification_offer') {
        await updateDevice('dismissNotifications')
      }
    }, node, action.kind === 'submit' ? { item: item ?? node ?? 'screen', title: action.failure.title, dismiss: action.failure.dismiss } : undefined)
  }
  async function updateDevice(command: DeviceCommand) {
    const revision = ++deviceRevision.current
    const snapshot = await host.device(command)
    if (deviceRevision.current === revision) { setDevice(snapshot); setDeviceError(false) }
    else if (current.current.available) await current.current.readDevice()
  }
  function deviceAction(command: DeviceCommand) {
    return act(() => command === 'notificationState' ? readDevice(true) : updateDevice(command), 'device')
  }
  const screen = document?.screen
  async function closeDialog(returnTo: string | undefined, saved?: boolean, onCancelled?: () => void) {
    if (Platform.OS === 'web') {
      if (!returnTo) throw new Error('The dialog has no return route')
      await host.openRoute({ to: returnTo, presentation: 'page', replace: true, onCancelled })
    } else setNativeDialogRoute(undefined)
    if (saved) await refresh()
  }
  const ink = screen && inkOf(screen.presentation, scheme === 'dark' ? 'dark' : 'light')
  // The layout's nodes draw again only for props of their own, so what the screen hands them keeps its identity across the screen's own renders:
  // its colours, and handlers that run the screen's latest actions.
  const layoutInk = useMemo(() => ink && { ...ink, error: ink.accent }, [ink])
  const handlers = useRef({ perform, deviceAction })
  handlers.current = { perform, deviceAction }
  const layoutHandlers = useMemo(() => ({
    action: (value: DashboardLayoutAction, node: DashboardLayoutNode, item?: string) => {
      if (value.kind === 'route') {
        const pending = cancelSearch()
        if (pending && value.presentation === 'page') {
          if (node.kind === 'text' && (node.selected !== undefined || node.input_key === pending.key)) value = pending.apply(value)
          else {
            const destination = resolveDashboardRoute(value.to)
            if (destination?.id === 'organization-task' || (destination?.id === CONVERSATION_LEVEL_ID && destination.over !== undefined)) {
              // A task or linked job in the previous results carries that search's Back target.
              const detail = new URL(value.to, origin)
              const results = new URL(pending.to, origin)
              if (results.searchParams.has('category')) detail.searchParams.set('back', pending.to)
              else detail.search = results.search
              value = { ...value, to: detail.pathname + detail.search }
            }
          }
        }
      }
      void handlers.current.perform(value, node.id, item)
    },
    search: (target: LayoutRoute, key: string, query: string, immediate: boolean) => {
      const previous = cancelSearch()
      const text = query.trim()
      // A URL with only a query can open the field too. Keep it open when a chip applies a cleared query.
      const open = new URL(target.to, origin).searchParams.get('search')
      const withQuery = (address: string) => {
        const url = new URL(address, origin)
        if (open !== null) url.searchParams.delete('search')
        if (text) url.searchParams.set(key, text)
        else url.searchParams.delete(key)
        if (open !== null) url.searchParams.set('search', open)
        return url.pathname + url.search
      }
      const apply = (route: LayoutRoute): LayoutRoute => ({
        ...route, to: withQuery(route.to),
        ...(route.document && { document: { ...route.document, endpoint: withQuery(route.document.endpoint) } }),
      })
      const next = apply({ ...target, replace: true })
      const pending: NonNullable<typeof pendingSearch.current> = { key, to: next.to, apply, sentTo: previous?.sentTo }
      pendingSearch.current = pending
      const navigate = () => {
        pending.timer = undefined
        pending.sentTo = routeKey(next.to, origin)
        void handlers.current.perform(next)
      }
      if (immediate) navigate()
      else pending.timer = setTimeout(navigate, 250)
    },
    deviceAction: (command: DeviceCommand) => void handlers.current.deviceAction(command),
    dismissFailure: (item: string) => setFailures(current => { const next = new Map(current); next.delete(item); return next }),
  }), [cancelSearch, origin])
  const deviceView = useMemo(() => ({ device, states: sheet?.states }), [device, sheet?.states])
  const head = screen?.layout.header
  const searchButton = useRef<React.ComponentRef<typeof Pressable>>(null)
  const searchToggle = head && findLayoutNode(head, node => node.kind === 'icon' && Boolean(node.input_key) && node.action?.kind === 'route')
  const isSearchField = (node: DashboardLayoutNode) => node.kind === 'search' && node.input_key === searchToggle?.input_key
  const searchField = screen && searchToggle &&
    (findLayoutNode(screen.layout.header, isSearchField) || findLayoutNode(screen.layout.body, isSearchField))
  const searchExpanded = Boolean(searchOpen && searchField)
  const routeQuery = searchField?.input_key ? routeUrl?.searchParams.get(searchField.input_key) ?? '' : undefined
  useLayoutEffect(() => {
    // The address can commit while the previous results and their actions are still on screen.
    const pending = pendingSearch.current
    if (pending?.sentTo && pending.timer === undefined && pending.sentTo === searchRoute && searchField?.text === routeQuery) cancelSearch()
  }, [cancelSearch, routeQuery, searchField?.text, searchRoute])
  const searchTrigger = useMemo(() => searchToggle && { id: searchToggle.id, ref: searchButton, expanded: searchExpanded }, [searchToggle, searchExpanded])
  function renderNode(node: DashboardLayoutNode) {
    if (!screen || !layoutInk) return null
    return <Layout key={node.id} node={node} styles={screen.layout.styles}
      ink={layoutInk} origin={origin} here={routeUrl?.pathname} embeddingOrigin={host.embeddingOrigin}
      acting={acting} failures={failures} suggestedReplies={host.suggestedReplies} searchTrigger={node === head ? searchTrigger : undefined} {...layoutHandlers} />
  }
  function onPaint(_width: number, height: number) {
    if (height <= 0) return
    restoreScroll()
    if (painted.current) return
    painted.current = true
    host.rendered?.().catch(cause => setActionError({ detail: say(cause) }))
  }
  function onScroll(event: Parameters<NonNullable<React.ComponentProps<typeof FieldScroll>['onScroll']>>[0]) {
    // The web ScrollView can report its reset after React has detached the departing viewport.
    const view = scroll.current
    if (!view || Platform.OS === 'web' && !(view.getScrollableNode() as unknown as HTMLElement | null)?.isConnected) return
    offset.current = event.nativeEvent.contentOffset.y
    scrolled.set(path, offset.current)
  }
  const pull = usePull(refresh, ink?.secondary)
  const formEndpoint = dialog?.document?.endpoint
  const [formOpened, setFormOpened] = useState(false)
  if (formEndpoint && !formOpened) setFormOpened(true)
  const showSheet = available && !dialog && sheet && device && !device.dismissed && !device.registered && sheet.states[device.status].show_in_offer
  // The search field can sit below the pushed header. React Native Web stops its key events from bubbling.
  const closeSearch = searchToggle?.action
  const searchKeys = Platform.OS === 'web' && searchExpanded && searchToggle && closeSearch && !covered && !showSheet && !dialog ? {
    onKeyDownCapture: (event: Parameters<NonNullable<React.ComponentProps<typeof View>['onKeyDownCapture']>>[0]) => {
      const { nativeEvent } = event
      if (nativeEvent.key !== 'Escape' || dialogOpen() || ('isComposing' in nativeEvent && nativeEvent.isComposing)) return
      event.preventDefault()
      event.stopPropagation()
      searchButton.current?.focus()
      layoutHandlers.action(closeSearch, searchToggle)
    },
  } : undefined
  const alertStyle = { color: ink?.text, padding: 16 }
  const deviceReadFailure = deviceError && sheet?.states.check_failed
  const alerts = <>
    {documentError && <View style={{ padding: 16 }}><ReadFailure message={documentError} color={ink?.text} retry={() => void refresh()} /></View>}
    {deviceReadFailure && <ReadFailure message={deviceReadFailure.detail} color={ink?.text} retry={() => void readDevice(true)} label={deviceReadFailure.actions[0]?.label} />}
    {!!actionError && <Text accessibilityRole="alert" style={alertStyle}>{actionError.detail}</Text>}
  </>
  const column = <>
    {screen && ink ? <FieldScroll ref={scroll} refreshControl={pull.control} onScroll={onScroll} scrollEventThrottle={16} style={fitted?.scroll ?? { flex: 1 }} contentContainerStyle={{ alignItems: 'center', paddingBottom: screen.floating ? floatingHeight : 0 }} keyboardShouldPersistTaps="handled" onLayout={restoreScroll} onContentSizeChange={onPaint}>
      {head && (screen.header_dismiss ? <View style={{ width: '100%', ...screen.beside ? { paddingTop: 16 } : { paddingLeft: 16, alignItems: 'center', flexDirection: 'row' } }}>
        {screen.beside ? <View style={{ paddingHorizontal: 16, alignItems: 'flex-start' }}>{paneDismiss}</View> : paneDismiss}
        <View style={screen.beside ? null : { flex: 1, minWidth: 0 }}>{renderNode(head)}</View>
      </View> : renderNode(head))}
      {renderNode(screen.layout.body)}
      {pageError && <ReadFailure message={pageError} color={ink.accent} retry={() => { const next = nextLayoutPage(screen.layout.body); if (next) void perform(next) }} />}
    </FieldScroll> : documentError === null && <ActivityIndicator />}
    {screen?.floating && <SafeAreaView edges={['bottom']} pointerEvents="box-none" onLayout={event => setFloatingHeight(event.nativeEvent.layout.height)}
      style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}><View pointerEvents="box-none" style={{ alignItems: 'center', paddingTop: 12, paddingBottom: 24 }}>{renderNode(screen.floating)}</View></SafeAreaView>}
  </>
  return <DeviceView.Provider value={deviceView}><View {...searchKeys} style={{ ...fitted?.column ?? { flex: 1 }, backgroundColor: ink?.background, minHeight: 0 }}>
    {!showSheet && alerts}
    {screen?.beside ? <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
      <View style={{ minHeight: 0, ...lg ? { width: 480, borderRightWidth: 1, borderRightColor: ink?.border } : { flex: 1 } }}>{column}</View>
      {lg ? <View style={{ flex: 1, justifyContent: 'center', padding: 24 }}>{renderNode(screen.beside)}</View> : null}
    </View> : column}
    <DocumentSheet visible={Boolean(showSheet)} sheet={sheet} ink={ink} surface="card" busy={acting.size > 0}
      dismiss={() => { if (sheet) void perform(sheet.dismiss_action) }}>
      {/* The installed iPhone builds draw the title from the content; here the sheet's header says it. */}
      {() => <>{sheet ? renderNode({ ...sheet.content, children: sheet.content.children?.filter(child => child.role !== 'heading') }) : null}{alerts}</>}
    </DocumentSheet>
    {/* The form's code is loaded the first time a form opens; from then the sheet stays mounted, so iOS reports its dismissal (Dialog.tsx). */}
    {formOpened ? <Suspense fallback={<ActivityIndicator />}><FormSheet host={host} colorScheme={colorScheme} endpoint={formEndpoint} refresh={refresh}
      close={(returnTo, saved, onCancelled) => closeDialog(returnTo ?? dialog?.return_to, saved, onCancelled)} /></Suspense> : null}
  </View></DeviceView.Provider>
}

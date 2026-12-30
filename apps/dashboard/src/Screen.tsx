import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Modal, Platform, Pressable, ScrollView, Text, useColorScheme, View } from 'react-native'
import { todayScreenResponseSchema, type TodayScreenResponse } from '../../../shared/today-screen'
import { appendLayoutPage, layoutDocumentSchema, matchesExpectedFields, nextLayoutPage, type DashboardLayoutAction, type DashboardLayoutNode, type LayoutDocument } from '../../../shared/dashboard-layout'
import type { DashboardProps, DeviceCommand, DeviceSnapshot, RouteAction } from './host'
import { Layout } from './Layout'
import { DocumentSheet } from './DocumentSheet'
import { DocumentForm } from './DocumentForm'

type ScreenDocument = TodayScreenResponse | LayoutDocument
const parse = (screen: DashboardProps['screen'], value: unknown): ScreenDocument =>
  screen === 'today' ? todayScreenResponseSchema.parse(value) : layoutDocumentSchema.parse(value)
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
/** One server layout document: Today, the Inbox and the screens they open, with its dialogs, actions and paging. */
export function Screen({ host, screen: kind, documentPath, route, initialDocument, colorScheme, dismiss }: DashboardProps & { dismiss?(): void }) {
  const [path, setPath] = useState(documentPath)
  const [document, setDocument] = useState<ScreenDocument | undefined>(() =>
    initialDocument === undefined ? undefined : parse(kind, initialDocument))
  const pages = useRef(1)
  const [device, setDevice] = useState<DeviceSnapshot>()
  const [documentError, setDocumentError] = useState('')
  const [deviceError, setDeviceError] = useState('')
  const [actionError, setActionError] = useState('')
  const [nativeDialogRoute, setNativeDialogRoute] = useState(route)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const pendingSearch = useRef<{ url: URL; key: string; timer: ReturnType<typeof setTimeout> }>(undefined)
  const cancelSearch = useCallback(() => {
    const pending = pendingSearch.current
    clearTimeout(pending?.timer)
    pendingSearch.current = undefined
    return pending
  }, [])
  useLayoutEffect(() => {
    if (Platform.OS === 'web') window.addEventListener('popstate', cancelSearch)
    return () => {
      if (Platform.OS === 'web') window.removeEventListener('popstate', cancelSearch)
      cancelSearch()
    }
  }, [host, cancelSearch])
  const latest = useRef(0)
  const seededScope = useRef(initialDocument === undefined ? undefined : { host, path })
  const shownHost = useRef(host)
  const painted = useRef(false)
  const deviceRevision = useRef(0)
  const systemScheme = useColorScheme()
  const scheme = colorScheme ?? systemScheme
  useEffect(() => { pages.current = 1; setPath(documentPath) }, [documentPath])
  const refresh = useCallback(async () => {
    const read = ++latest.current
    try {
      let parsed = parse(kind, await host.request(path))
      // A refresh keeps the pages already loaded, in their current order.
      for (let count = 1; count < pages.current && latest.current === read; count++) {
        const next = nextLayoutPage(parsed.screen.layout.body)
        if (!next) break
        parsed = appendLayoutPage(parsed, layoutDocumentSchema.parse(await host.request(next.document.endpoint)), next)
      }
      if (latest.current === read) { setDocument(parsed); setDocumentError('') }
    } catch (cause) {
      if (latest.current === read) {
        if (cause instanceof Error && 'statusCode' in cause && (cause.statusCode === 401 || cause.statusCode === 403 || cause.statusCode === 404)) {
          setDocument(undefined)
        }
        setDocumentError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }, [host, kind, path])
  useEffect(() => { if (document) host.loaded?.(document) }, [host, document])
  // A late action completion refreshes whatever document is on screen now.
  const current = useRef({ refresh, readDevice: async () => {}, available: false })
  useEffect(() => {
    if (seededScope.current?.host !== host || seededScope.current.path !== path) {
      // A new host is a new session and shows nothing it has not read; a new path keeps the current screen until its read lands.
      if (shownHost.current !== host) setDocument(undefined)
      shownHost.current = host
      seededScope.current = undefined
      void refresh()
    }
    // A signal that arrives during a read is read once, when that read ends.
    let subscribed = true, reading = false, stale = false
    async function signalled() {
      if (reading) { stale = true; return }
      reading = true
      do { stale = false; await current.current.refresh() } while (stale && subscribed)
      reading = false
    }
    const unsubscribe = host.subscribeRefresh(() => void signalled())
    return () => { subscribed = false; latest.current++; unsubscribe() }
  }, [host, refresh])
  useEffect(() => {
    const interval = document?.screen.refresh_interval_seconds
    if (!interval) return
    const timer = setInterval(() => { if (AppState.currentState === 'active' || Platform.OS === 'web' && globalThis.document?.visibilityState === 'visible') void refresh() }, interval * 1000)
    return () => clearInterval(timer)
  }, [document?.screen.refresh_interval_seconds, refresh])
  const sheet = document && 'sheet' in document.screen ? document.screen.sheet : undefined
  const platform = Platform.OS
  const available = Boolean(sheet && (platform === 'web' || platform === 'ios' || platform === 'android') && sheet.platforms[platform])
  const readDevice = useCallback(async (retry = false) => {
    const read = ++deviceRevision.current
    try {
      const snapshot = await host.device('notificationState', retry)
      if (read === deviceRevision.current) { setDevice(snapshot); setDeviceError('') }
    } catch (cause) {
      if (read === deviceRevision.current) {
        setDevice(undefined)
        setDeviceError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }, [host])
  useEffect(() => { current.current = { refresh, readDevice, available } }, [refresh, readDevice, available])
  useEffect(() => {
    if (!available) { setDevice(undefined); setDeviceError(''); return }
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

  async function act(run: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setActionError('')
    try { await run() }
    catch (cause) { setActionError(cause instanceof Error ? cause.message : String(cause)) }
    finally { lock.current = false; setBusy(false) }
  }
  function search(node: DashboardLayoutNode, value: string, mode: 'edit' | 'submit') {
    if (node.action?.kind !== 'route' || !node.input_key) throw new Error('Missing search action')
    cancelSearch()
    const key = node.input_key
    const url = new URL(node.action.to, host.apiBaseUrl)
    const query = value.trim()
    if (query) url.searchParams.set(key, query)
    else url.searchParams.delete(key)
    const action = { ...node.action, to: url.pathname + url.search + url.hash, replace: true }
    const navigate = () => { void perform(action) }
    if (mode === 'edit') pendingSearch.current = { url, key, timer: setTimeout(navigate, 250) }
    else navigate()
  }
  function perform(action: DashboardLayoutAction, keepsSearch = false) {
    if (action.kind === 'route') {
      const pending = cancelSearch()
      const webAgenda = Platform.OS === 'web' && action.document?.kind === 'agenda'
      const url = webAgenda || (keepsSearch && action.document) ? new URL(action.to, host.apiBaseUrl) : undefined
      const taskDetail = webAgenda && url?.searchParams.has('task_id')
        && (url.searchParams.get('view') === 'tasks' || url.searchParams.has('category'))
      if (url && (keepsSearch || taskDetail)) {
        // The URL already has the committed query even while its document is loading.
        const agendaRoute = webAgenda && route ? new URL(route, host.apiBaseUrl) : undefined
        const source = pending?.url ?? (agendaRoute?.searchParams.get('view') === 'tasks' ? agendaRoute : undefined)
        if (source) {
          const key = pending?.key ?? 'q'
          const query = source.searchParams.get(key)
          // A count's unfiltered detail omits the view and may omit the range it requires.
          if ((query || taskDetail) && source.searchParams.get('view') === 'tasks' && !url.searchParams.has('view')) {
            url.searchParams.set('view', 'tasks')
            const range = source.searchParams.get('range')
            if (taskDetail && range && !url.searchParams.has('range')) url.searchParams.set('range', range)
          }
          if (taskDetail) {
            if (source.searchParams.get('search') === '1') url.searchParams.set('search', '1')
            if (pending || query !== url.searchParams.get(key)) url.searchParams.delete('after')
          }
          if (query) url.searchParams.set(key, query)
          else url.searchParams.delete(key)
          action = { ...action, to: url.pathname + url.search + url.hash }
        }
      }
    }
    return act(async () => {
      if (action.kind === 'route') {
        if (action.document?.kind === 'agenda') {
          if (Platform.OS === 'web') await host.openRoute(action)
          else setPath(action.document.endpoint)
        } else if (action.document && action.presentation === 'dialog') {
          if (Platform.OS === 'web') await host.openRoute(action)
          else setNativeDialogRoute(action.to)
        } else await host.openRoute(action)
      } else if (action.kind === 'submit') {
        const response = await host.request(action.endpoint, action.method, action.body)
        if (!matchesExpectedFields(response, action.expect)) throw new Error('The server did not confirm the requested change')
        await current.current.refresh()
      } else if (action.kind === 'append') {
        const first = document
        if (!first) return
        // The page joins the document on screen now; a refresh landing first would be overwritten, so it is superseded.
        const read = ++latest.current
        const next = layoutDocumentSchema.parse(await host.request(action.document.endpoint))
        if (latest.current !== read) return
        setDocument(appendLayoutPage(first, next, action))
        pages.current++
      } else if (action.kind === 'dismiss_notification_offer') {
        await updateDevice('dismissNotifications')
      }
    })
  }
  async function updateDevice(command: DeviceCommand) {
    const revision = ++deviceRevision.current
    const snapshot = await host.device(command, command === 'notificationState')
    if (deviceRevision.current === revision) { setDevice(snapshot); setDeviceError('') }
    else if (current.current.available) await current.current.readDevice()
  }
  function deviceAction(command: DeviceCommand) {
    return act(() => updateDevice(command))
  }
  const screen = document?.screen
  async function closeDialog(returnTo: string | undefined, saved?: boolean) {
    if (Platform.OS === 'web') {
      if (!returnTo) throw new Error('The dialog has no return route')
      await host.openRoute({ to: returnTo, presentation: 'page', replace: true })
    } else setNativeDialogRoute(undefined)
    if (saved) await refresh()
  }
  const ink = screen?.presentation[scheme === 'dark' ? 'dark' : 'light']
  function renderNode(node: DashboardLayoutNode) {
    if (!screen || !ink) return null
    return <Layout key={node.id} node={node} styles={screen.layout.styles}
      ink={{ ...ink, error: ink.accent }} origin={host.apiBaseUrl} embeddingOrigin={host.embeddingOrigin} deviceStates={sheet?.states} device={device}
      busy={busy} suggestedReplies={host.suggestedReplies} action={perform} search={search} deviceAction={deviceAction} />
  }
  function onPaint(_width: number, height: number) {
    if (height <= 0 || painted.current) return
    painted.current = true
    host.rendered?.().catch(cause => setActionError(cause instanceof Error ? cause.message : String(cause)))
  }
  const showSheet = available && !dialog && sheet && device && !device.dismissed && !device.registered && sheet.states[device.status].show_in_offer
  const alertStyle = { color: ink?.text, padding: 16 }
  const alerts = <>
    {!!documentError && <Pressable accessibilityRole="button" onPress={() => void refresh()}>
      <Text accessibilityRole="alert" style={alertStyle}>{documentError}</Text>
    </Pressable>}
    {!!deviceError && <Pressable accessibilityRole="button" onPress={() => void readDevice(true)}>
      <Text accessibilityRole="alert" style={alertStyle}>{deviceError}</Text>
    </Pressable>}
    {!!actionError && <Text accessibilityRole="alert" style={alertStyle}>{actionError}</Text>}
  </>
  return <View style={{ flex: 1, backgroundColor: ink?.background, minHeight: 0 }}>
    {!showSheet && alerts}
    {screen?.dismiss_label && dismiss && <Pressable accessibilityRole="button" onPress={dismiss} style={{ alignSelf: 'flex-end', padding: 16 }}>
      <Text style={{ color: ink?.text }}>{screen.dismiss_label}</Text></Pressable>}
    {screen && ink ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ alignItems: 'center' }} keyboardShouldPersistTaps="handled" onContentSizeChange={onPaint}>
      {renderNode(screen.layout.header)}
      {renderNode(screen.layout.body)}
    </ScrollView> : !documentError && <ActivityIndicator />}
    {showSheet && sheet && ink && <DocumentSheet sheet={sheet} background={ink.card} foreground={ink.text} busy={busy}
      dismiss={() => void perform(sheet.dismiss_action)}>
      {renderNode(sheet.content)}
      {alerts}
    </DocumentSheet>}
    {dialog?.document?.kind === 'layout' && <Modal visible animationType="slide" presentationStyle="pageSheet"
      onRequestClose={() => void act(() => closeDialog(dialog.return_to))}>
      <Screen key={dialog.document.endpoint} host={host} screen="layout" documentPath={dialog.document.endpoint} colorScheme={colorScheme}
        dismiss={() => void act(() => closeDialog(dialog.return_to))} />
    </Modal>}
    {dialog?.document && dialog.document.kind !== 'layout' && <DocumentForm key={dialog.document.endpoint} host={host} colorScheme={colorScheme} endpoint={dialog.document.endpoint}
      close={(returnTo, saved) => closeDialog(returnTo ?? dialog.return_to, saved)} />}
  </View>
}

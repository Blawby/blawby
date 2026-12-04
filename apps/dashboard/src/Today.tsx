import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, AppState, Platform, Pressable, ScrollView, Text, useColorScheme, View } from 'react-native'
import { todayScreenResponseSchema, type TodayScreenResponse } from '../../../shared/today-screen'
import type { DashboardLayoutAction, DashboardLayoutNode, ExpectedFields } from '../../../shared/dashboard-layout'
import type { DashboardProps, DeviceCommand, DeviceSnapshot, RouteAction } from './host'
import { Layout } from './Layout'
import { DocumentSheet } from './DocumentSheet'
import { DocumentForm } from './DocumentForm'

function matches(value: unknown, fields: ExpectedFields): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(fields).every(([key, expected]) => {
    const actual = (value as Record<string, unknown>)[key]
    return typeof expected === 'object' ? matches(actual, expected) : actual === expected
  })
}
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
export function Today({ host, documentPath, route, initialDocument, colorScheme }: DashboardProps) {
  const [path, setPath] = useState(documentPath)
  const [document, setDocument] = useState<TodayScreenResponse | undefined>(() =>
    initialDocument === undefined ? undefined : todayScreenResponseSchema.parse(initialDocument))
  const [device, setDevice] = useState<DeviceSnapshot>()
  const [documentError, setDocumentError] = useState('')
  const [deviceError, setDeviceError] = useState('')
  const [actionError, setActionError] = useState('')
  const [nativeDialogRoute, setNativeDialogRoute] = useState(route)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const latest = useRef(0)
  const seededScope = useRef(initialDocument === undefined ? undefined : { host, path })
  const painted = useRef(false)
  const deviceRevision = useRef(0)
  const systemScheme = useColorScheme()
  const scheme = colorScheme ?? systemScheme
  const refresh = useCallback(async () => {
    const read = ++latest.current
    try {
      const value = await host.request(path)
      const parsed = todayScreenResponseSchema.parse(value)
      if (latest.current === read) { setDocument(parsed); setDocumentError('') }
    } catch (cause) {
      if (latest.current === read) {
        if (cause instanceof Error && 'statusCode' in cause && (cause.statusCode === 401 || cause.statusCode === 403 || cause.statusCode === 404)) {
          setDocument(undefined)
        }
        setDocumentError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }, [host, path])
  // A late action completion refreshes whatever document is on screen now.
  const current = useRef({ refresh, readDevice: async () => {}, available: false })
  current.current.refresh = refresh
  useEffect(() => {
    if (seededScope.current?.host !== host || seededScope.current.path !== path) {
      seededScope.current = undefined
      setDocument(undefined)
      void refresh()
    }
    const unsubscribe = host.subscribeRefresh(() => void refresh())
    return () => { latest.current++; unsubscribe() }
  }, [host, refresh])
  useEffect(() => {
    const interval = document?.screen.refresh_interval_seconds
    if (!interval) return
    const timer = setInterval(() => { if (AppState.currentState === 'active' || Platform.OS === 'web' && globalThis.document?.visibilityState === 'visible') void refresh() }, interval * 1000)
    return () => clearInterval(timer)
  }, [document?.screen.refresh_interval_seconds, refresh])
  const sheet = document?.screen.sheet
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
  current.current.readDevice = readDevice
  current.current.available = available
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
  function perform(action: DashboardLayoutAction) {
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
        if (!matches(response, action.expect)) throw new Error('The server did not confirm the requested change')
        await current.current.refresh()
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
  const ink = screen?.presentation[scheme === 'dark' ? 'dark' : 'light']
  function renderNode(node: DashboardLayoutNode) {
    if (!screen || !ink) return null
    return <Layout key={node.id} node={node} styles={screen.layout.styles}
      ink={{ ...ink, error: ink.accent }} origin={host.apiBaseUrl} embeddingOrigin={host.embeddingOrigin} deviceStates={sheet?.states} device={device}
      busy={busy} action={perform} deviceAction={deviceAction} />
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
    {screen && ink ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ alignItems: 'center' }} keyboardShouldPersistTaps="handled" onContentSizeChange={onPaint}>
      {renderNode(screen.layout.header)}
      {renderNode(screen.layout.body)}
    </ScrollView> : !documentError && <ActivityIndicator />}
    {showSheet && sheet && ink && <DocumentSheet sheet={sheet} background={ink.card} foreground={ink.text} busy={busy}
      dismiss={() => void perform(sheet.dismiss_action)}>
      {renderNode(sheet.content)}
      {alerts}
    </DocumentSheet>}
    {dialog?.document && <DocumentForm key={dialog.document.endpoint} host={host} colorScheme={colorScheme} endpoint={dialog.document.endpoint}
      close={async (returnTo, saved) => {
        if (Platform.OS === 'web') {
          const to = returnTo ?? dialog.return_to
          if (!to) throw new Error('The dialog has no return route')
          await host.openRoute({ to, presentation: 'page', replace: true })
        } else setNativeDialogRoute(undefined)
        if (saved) await refresh()
      }} />}
  </View>
}

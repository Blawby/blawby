import React, { useEffect, useMemo, useSyncExternalStore } from 'react'
import { ActivityIndicator, Platform } from 'react-native'
import { useFonts } from 'expo-font'
import { Jost_400Regular } from '@expo-google-fonts/jost/400Regular'
import { Jost_600SemiBold } from '@expo-google-fonts/jost/600SemiBold'
import { Jost_700Bold } from '@expo-google-fonts/jost/700Bold'
import { Poppins_400Regular } from '@expo-google-fonts/poppins/400Regular'
import { Poppins_500Medium } from '@expo-google-fonts/poppins/500Medium'
import { Poppins_600SemiBold } from '@expo-google-fonts/poppins/600SemiBold'
import * as Brownfield from 'expo-brownfield'
import { uuid } from 'expo'
import Constants from 'expo-constants'
import { BROWSER_ERROR_PATH, confirmErrorReport, expoErrorReport } from '../../../shared/error-telemetry'
import { Dashboard } from './Dashboard'
import { newRequestId } from './requestId'
import { apiPath, handRouteDraft, type DashboardHost, type DashboardProps, type DeviceSnapshot } from './host'

interface NativeProps extends Omit<DashboardProps, 'host'> {
  hostId: string
  apiBaseUrl: string
  calendarModeSelection?: boolean
}

const appearanceKey = 'blawby.appearance.colorScheme'
function subscribeAppearance(notify: () => void) {
  const subscription = Brownfield.addSharedStateListener(appearanceKey, notify)
  return () => subscription.remove()
}
function readAppearance() {
  return Brownfield.getSharedStateValue<'light' | 'dark'>(appearanceKey)
}

function connect({ hostId, apiBaseUrl, calendarModeSelection }: NativeProps) {
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>()
  const refresh = new Set<() => void>()
  const deviceListeners = new Set<() => void>()
  let connected = false

  function rpc(type: string, data: Record<string, unknown> = {}, signal?: AbortSignal): Promise<unknown> {
    if (!connected) return Promise.reject(new Error('Dashboard host is closed'))
    return new Promise((resolve, reject) => {
      const id = newRequestId()
      const cancel = () => { pending.delete(id); reject(new Error('Dashboard request cancelled')) }
      if (signal?.aborted) { cancel(); return }
      signal?.addEventListener('abort', cancel, { once: true })
      const cleanup = () => signal?.removeEventListener('abort', cancel)
      pending.set(id, {
        resolve(value) { cleanup(); resolve(value) },
        reject(error) { cleanup(); reject(error) },
      })
      try {
        Brownfield.sendMessage({ id, hostId, payload: JSON.stringify({ type, ...data }) })
      } catch (error) {
        pending.delete(id)
        cleanup()
        reject(error)
      }
    })
  }
  const host: DashboardHost = {
    apiBaseUrl,
    // The shared report, posted to the collector through the native app's own requests; a report that cannot be delivered is said on the console, as the app's own reporter does.
    async reportError(error, context) {
      const report = expoErrorReport(error, context, { event_id: uuid.v4(), platform: Platform.OS, app_version: Constants.expoConfig?.version, path: '/dashboard' })
      await rpc('request', { path: apiPath(BROWSER_ERROR_PATH, apiBaseUrl), method: 'POST', body: report }).then(result => confirmErrorReport(result, report.event_id)).then(undefined, (cause: unknown) => {
        console.error('Expo error report delivery failed', report.event_id, cause instanceof Error ? cause.name : 'transport')
      })
    },
    ...(Platform.OS === 'ios' && { async rendered() { await rpc('rendered') } }),
    request: (path, method = 'GET', body, signal) => rpc('request', { path: apiPath(path, apiBaseUrl), method, ...(body && { body }) }, signal),
    // The draft also rides in the action, for a destination the native app draws itself; a navigation that failed hands nothing over.
    async openRoute(action) {
      handRouteDraft(action.to, action.draft)
      try { await rpc('openRoute', { action }) } catch (cause) { handRouteDraft(action.to, undefined); throw cause }
    },
    async dismiss(to) { await rpc('openRoute', { action: { to, presentation: 'page', replace: true } }) },
    selectCalendarMode: calendarModeSelection ? async (mode, date) => { await rpc('selectCalendarMode', { mode, date }) } : undefined,
    async device(command, retry) { return await rpc(command, retry ? { retry: true } : {}) as DeviceSnapshot },
    subscribeRefresh(fn) { refresh.add(fn); return () => refresh.delete(fn) },
    subscribeDevice(fn) { deviceListeners.add(fn); return () => deviceListeners.delete(fn) },
  }
  function start() {
    connected = true
    const subscription = Brownfield.addMessageListener(message => {
      if (message.hostId !== hostId) return
      if (message.type === 'refresh') { refresh.forEach(fn => fn()); return }
      if (message.type === 'notificationChanged') { deviceListeners.forEach(fn => fn()); return }
      if (message.type !== 'response') return
      const waiter = pending.get(message.id)
      if (!waiter) return
      pending.delete(message.id)
      if (typeof message.error === 'string') waiter.reject(Object.assign(new Error(message.error), { statusCode: message.statusCode }))
      else waiter.resolve(message.value)
    })
    return () => {
      connected = false
      subscription.remove()
      for (const waiter of pending.values()) waiter.reject(new Error('Dashboard host is closed'))
      pending.clear()
    }
  }
  return { host, start }
}

function NativeToday(props: DashboardProps) {
  const [fontsReady, fontError] = useFonts({
    'Jost-400': Jost_400Regular, 'Jost-600': Jost_600SemiBold, 'Jost-700': Jost_700Bold,
    'Poppins-400': Poppins_400Regular, 'Poppins-500': Poppins_500Medium, 'Poppins-600': Poppins_600SemiBold,
  })
  if (fontError) throw fontError
  if (!fontsReady) return <ActivityIndicator />
  return <Dashboard {...props} />
}

export function NativeDashboard(props: NativeProps) {
  const appearance = useSyncExternalStore(subscribeAppearance, readAppearance)
  const connection = useMemo(() => connect(props), [props.hostId, props.apiBaseUrl, props.calendarModeSelection])
  const [active, setActive] = React.useState<typeof connection>()
  useEffect(() => {
    const stop = connection.start()
    setActive(connection)
    return stop
  }, [connection])
  if (active !== connection) return null
  const Screen = props.screen === 'all_homes' || props.screen === 'insights' || props.screen === 'preview' ? Dashboard : NativeToday
  return <Screen {...props} host={connection.host} colorScheme={appearance ?? props.colorScheme} />
}

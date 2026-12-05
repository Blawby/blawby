import { AppState, Linking, Platform } from 'react-native'
import { getIosPushNotificationServiceEnvironmentAsync } from 'expo-application'
import { getLocales } from 'expo-localization'
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import * as WebBrowser from 'expo-web-browser'
import { router, type Href } from 'expo-router'
import { apiPath, type DashboardHost, type DeviceSnapshot } from '@blawby/dashboard/host'
import { apiBaseUrl, authClient } from './auth'

const dismissedKey = 'blawby.notifications.dismissed'
const registeredKey = 'blawby.notifications.registered'

/** The device's languages, most preferred first; the server picks the app language from them. */
export function acceptLanguage() {
  return getLocales().map(locale => locale.languageTag).join(', ')
}

export async function api(path: string, method = 'GET', body?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(apiBaseUrl + apiPath(path, apiBaseUrl), {
    method, signal, credentials: 'omit',
    headers: {
      accept: 'application/json', 'accept-language': acceptLanguage(), cookie: await authClient.getCookie(),
      ...(body && { 'content-type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    const failure = Object.assign(new Error(response.statusText || `HTTP ${response.status}`), { statusCode: response.status })
    if (response.headers.get('content-type')?.includes('application/json')) {
      const value: unknown = await response.json()
      if (typeof value === 'object' && value && 'message' in value && typeof value.message === 'string') failure.message = value.message
    }
    throw failure
  }
  return response.status === 204 ? null : await response.json() as unknown
}

const devices = new Set<() => void>()

interface Registration { token: string; session_id: string }

async function sessionId() {
  const { data, error } = await authClient.getSession()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('Sign in to manage notifications')
  return data.session.id
}

/** This device's server registration, only while it belongs to the session that made it. */
async function registration(): Promise<Registration | null> {
  const stored = await SecureStore.getItemAsync(registeredKey)
  if (!stored) return null
  const value = JSON.parse(stored) as Registration
  return value.session_id === await sessionId() ? value : null
}

async function snapshot(): Promise<DeviceSnapshot> {
  const [permission, dismissed, registered] = await Promise.all([
    Notifications.getPermissionsAsync(), SecureStore.getItemAsync(dismissedKey), registration(),
  ])
  const status = permission.granted ? (registered ? 'on' : 'off') : permission.canAskAgain ? 'off' : 'permission_denied'
  return { status, dismissed: dismissed === 'true', registered: registered !== null }
}

async function register() {
  const permission = await Notifications.requestPermissionsAsync()
  if (!permission.granted) return
  const token = await Notifications.getDevicePushTokenAsync()
  if (token.type !== 'ios') throw new Error(`${Platform.OS} notifications register through Firebase in the Android push step of #2296`)
  // The provisioning profile's aps-environment decides which APNs gateway accepts this token;
  // the simulator has no profile and registers with the sandbox.
  const environment = await getIosPushNotificationServiceEnvironmentAsync() === 'production' ? 'production' : 'sandbox'
  await api('/api/dashboard/devices', 'POST', { token: token.data, environment })
  await SecureStore.setItemAsync(registeredKey, JSON.stringify({ token: token.data, session_id: await sessionId() } satisfies Registration))
}

async function unregister() {
  const registered = await registration()
  if (!registered) return
  await api('/api/dashboard/devices', 'DELETE', { token: registered.token })
  await SecureStore.deleteItemAsync(registeredKey)
}

/** Each dashboard route the app has a screen for, from the website path the server hands out. */
export function appPath(to: string) {
  const url = new URL(to, apiBaseUrl)
  const match = url.pathname.match(/^\/dashboard\/(account|[^/]+)(?:\/(calendar(?:\/(?:nights|dates|sessions\/[^/]+))?))?\/?$/)
  if (!match) throw new Error(`The Blawby app has no screen for ${url.pathname} yet`)
  const [, org, section] = match
  const path = org === 'account' ? '/' : section ? `/dashboard/${org}/${section}` : `/dashboard/${org}`
  return path + url.search
}

/** The one host every dashboard screen in the app shares. */
export const host: DashboardHost = {
  apiBaseUrl,
  request: api,
  async openRoute(action) {
    if (action.presentation === 'external') {
      const url = new URL(action.to, apiBaseUrl)
      if (url.protocol !== 'https:') throw new Error('Invalid destination')
      await WebBrowser.openBrowserAsync(url.href)
      return
    }
    if (!action.to.startsWith('/dashboard/')) throw new Error('Invalid dashboard destination')
    const path = appPath(action.to) as Href
    if (action.replace) router.replace(path)
    else router.push(path)
  },
  async device(command) {
    if (command === 'enableNotifications') await register()
    else if (command === 'disableNotifications') await unregister()
    else if (command === 'dismissNotifications') await SecureStore.setItemAsync(dismissedKey, 'true')
    else if (command === 'openSettings') await Linking.openSettings()
    const value = await snapshot()
    if (command !== 'notificationState') devices.forEach(fn => fn())
    return value
  },
  subscribeRefresh(fn) {
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') fn() })
    return () => subscription.remove()
  },
  subscribeDevice(fn) {
    devices.add(fn)
    // Permission can change in Settings while the app is in the background.
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') fn() })
    return () => { devices.delete(fn); subscription.remove() }
  },
}

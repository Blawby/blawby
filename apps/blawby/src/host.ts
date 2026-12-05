import { AppState, Linking, Platform } from 'react-native'
import { getLocales } from 'expo-localization'
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import * as WebBrowser from 'expo-web-browser'
import type { useRouter } from 'expo-router'

type Router = ReturnType<typeof useRouter>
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
  const value: unknown = response.status === 204 ? null : await response.json()
  if (!response.ok) {
    const message = typeof value === 'object' && value && 'message' in value && typeof value.message === 'string' ? value.message : response.statusText
    throw Object.assign(new Error(message), { statusCode: response.status })
  }
  return value
}

const devices = new Set<() => void>()

async function snapshot(): Promise<DeviceSnapshot> {
  const [permission, dismissed, registered] = await Promise.all([
    Notifications.getPermissionsAsync(), SecureStore.getItemAsync(dismissedKey), SecureStore.getItemAsync(registeredKey),
  ])
  const status = permission.granted ? (registered ? 'on' : 'off') : permission.canAskAgain ? 'off' : 'permission_denied'
  return { status, dismissed: dismissed === 'true', registered: registered !== null }
}

async function register() {
  const permission = await Notifications.requestPermissionsAsync()
  if (!permission.granted) return
  const token = await Notifications.getDevicePushTokenAsync()
  if (token.type !== 'ios') throw new Error(`${Platform.OS} notifications register through Firebase in the Android push step of #2296`)
  await api('/api/dashboard/devices', 'POST', { token: token.data, environment: __DEV__ ? 'sandbox' : 'production' })
  await SecureStore.setItemAsync(registeredKey, token.data)
}

async function unregister() {
  const token = await SecureStore.getItemAsync(registeredKey)
  if (!token) return
  await api('/api/dashboard/devices', 'DELETE', { token })
  await SecureStore.deleteItemAsync(registeredKey)
}

/** Each dashboard route the app has a screen for, from the website path the server hands out. */
export function appPath(to: string) {
  const url = new URL(to, apiBaseUrl)
  const match = url.pathname.match(/^\/dashboard\/(account|[^/]+)(?:\/(calendar))?\/?$/)
  if (!match) throw new Error(`The Blawby app has no screen for ${url.pathname} yet`)
  const [, org, section] = match
  const path = org === 'account' ? '/' : section ? `/dashboard/${org}/${section}` : `/dashboard/${org}`
  return path + url.search
}

export function createHost(router: Router): DashboardHost {
  return {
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
      const path = appPath(action.to) as Parameters<Router['push']>[0]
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
    subscribeDevice(fn) { devices.add(fn); return () => { devices.delete(fn) } },
  }
}

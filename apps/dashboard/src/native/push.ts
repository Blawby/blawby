import { Linking, Platform } from 'react-native'
import Constants from 'expo-constants'
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import type { DeviceCommand, DeviceSnapshot } from '../host'
import { authClient, apiBaseUrl } from './auth'

const dismissedKey = 'blawby.notifications.dismissed'
const listeners = new Set<() => void>()
export const notificationListeners = { subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener) } }

async function deviceRequest(method: 'POST' | 'DELETE', token: string) {
  const response = await fetch(`${apiBaseUrl}/api/dashboard/devices`, {
    method, credentials: 'omit',
    headers: { cookie: authClient.getCookie(), 'content-type': 'application/json' },
    body: JSON.stringify({ token, ...(method === 'POST' && { environment: Constants.expoConfig?.extra?.pushEnvironment }) }),
  })
  if (!response.ok) throw new Error(`Device registration failed (${response.status})`)
}

/** The APNs token registers with the account's session, as the native iOS app does. Android registers when its Firebase setup lands. */
async function deviceToken() {
  const token = await Notifications.getDevicePushTokenAsync()
  if (token.type !== 'ios') throw new Error('Push is available on iOS only')
  return token.data as string
}

async function snapshot(): Promise<DeviceSnapshot> {
  const dismissed = SecureStore.getItem(dismissedKey) === '1'
  if (Platform.OS !== 'ios') return { status: 'unsupported', dismissed, registered: false }
  const { status } = await Notifications.getPermissionsAsync()
  if (status === 'undetermined') return { status: 'off', dismissed, registered: false }
  if (status === 'denied') return { status: 'permission_denied', dismissed, registered: false }
  await deviceRequest('POST', await deviceToken())
  return { status: 'on', dismissed, registered: true }
}

export async function deviceCommand(command: DeviceCommand): Promise<DeviceSnapshot> {
  if (command === 'disableNotifications') {
    await deviceRequest('DELETE', await deviceToken())
    listeners.forEach(listener => listener())
    return { status: 'off', dismissed: SecureStore.getItem(dismissedKey) === '1', registered: false }
  }
  if (command === 'openSettings') await Linking.openSettings()
  else if (command === 'dismissNotifications') SecureStore.setItem(dismissedKey, '1')
  else if (command === 'enableNotifications') await Notifications.requestPermissionsAsync()
  const result = await snapshot()
  if (command !== 'notificationState') listeners.forEach(listener => listener())
  return result
}

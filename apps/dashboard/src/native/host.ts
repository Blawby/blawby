import { Linking, Platform } from 'react-native'
import { router } from 'expo-router'
import { authClient, apiBaseUrl } from './auth'
import { apiPath, type DashboardHost } from '../host'
import { newRequestId } from '../requestId'
import { deviceCommand, notificationListeners } from './push'

const refresh = new Set<() => void>()
export const refreshScreens = () => refresh.forEach(listener => listener())

/** The workspace a dashboard path belongs to: an organization slug, or null for the personal workspace. */
function workspaceOf(path: string) {
  const slug = /^\/dashboard\/([^/?#]+)/.exec(path)?.[1]
  return slug === undefined ? undefined : slug === 'account' ? null : decodeURIComponent(slug)
}

async function request(path: string, method: string, body: Record<string, unknown> | undefined, signal?: AbortSignal) {
  const response = await fetch(new URL(apiPath(path, apiBaseUrl), apiBaseUrl), {
    method, signal, credentials: 'omit',
    headers: {
      cookie: authClient.getCookie(), accept: 'application/json', 'accept-language': Intl.DateTimeFormat().resolvedOptions().locale,
      'x-blawby-timezone': Intl.DateTimeFormat().resolvedOptions().timeZone, 'x-request-id': newRequestId(),
      ...(body && { 'content-type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  const value = text ? JSON.parse(text) as Record<string, unknown> : null
  if (!response.ok) {
    const message = typeof value?.message === 'string' ? value.message : typeof value?.statusMessage === 'string' ? value.statusMessage : `Request failed (${response.status})`
    throw Object.assign(new Error(message), { statusCode: response.status })
  }
  return value
}

export const host: DashboardHost = {
  apiBaseUrl,
  request: (path, method = 'GET', body, signal) => request(path, method, body, signal),
  async openRoute(action) {
    if (action.presentation === 'external') { await Linking.openURL(action.to); return }
    const workspace = workspaceOf(action.to)
    if (workspace !== undefined) {
      const switched = workspace === null
        ? await authClient.organization.setActive({ organizationId: null })
        : await authClient.organization.setActive({ organizationSlug: workspace })
      if (switched.error) throw new Error(switched.error.message)
    }
    if (action.document?.kind === 'layout') router.push({ pathname: '/screen', params: { endpoint: action.document.endpoint } })
    else if (/^\/dashboard\/[^/?#]+\/?(\?|$)/.test(action.to)) router.replace('/')
    else throw new Error(`${action.to} is not in the app yet`)
    refreshScreens()
  },
  device: deviceCommand,
  subscribeRefresh(listener) { refresh.add(listener); return () => refresh.delete(listener) },
  subscribeDevice: notificationListeners.subscribe,
}
export const platform = Platform.OS

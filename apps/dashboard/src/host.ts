import type { DeviceNotificationState } from '../../../shared/device-notifications'
import type { DashboardLayoutAction, LayoutDocument } from '../../../shared/dashboard-layout'
import type { CalendarCapabilities } from '../../../shared/calendar-capabilities'

export type RouteAction = Extract<DashboardLayoutAction, { kind: 'route' }>
export type HostRoute = Omit<RouteAction, 'kind'>
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
export type DeviceCommand = 'notificationState' | 'enableNotifications' | 'dismissNotifications' | 'disableNotifications' | 'openSettings'
export interface DeviceSnapshot {
  status: DeviceNotificationState
  dismissed: boolean
  registered: boolean
  error?: string
}
export interface DashboardHost {
  apiBaseUrl: string
  embeddingOrigin?: string
  request(path: string, method?: HttpMethod, body?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>
  openRoute(action: HostRoute): Promise<void>
  selectCalendarMode?(mode: CalendarCapabilities['modes'][number]['id'] | 'places', date: string): Promise<void>
  device(command: DeviceCommand, retry?: boolean): Promise<DeviceSnapshot>
  rendered?(): Promise<void>
  /** Each document the screen shows, for a host that titles its panel, opens the first row or badges unread. */
  loaded?(document: Pick<LayoutDocument, 'screen' | 'has_unread'>): void
  /** The reader's suggested-replies preference on this device. */
  suggestedReplies?: { read(): boolean; write(value: boolean): void }
  /** What the screen shows changed: one home's stays or nights when the host names it, otherwise anything. */
  subscribeRefresh(listener: (home?: string) => void): () => void
  subscribeDevice(listener: () => void): () => void
}
export interface DashboardProps {
  screen: 'today' | 'layout' | 'all_homes' | 'insights'
  documentPath: string
  host: DashboardHost
  colorScheme?: 'light' | 'dark'
  initialDocument?: unknown
  route?: string
}
export function apiPath(path: string, origin: string) {
  const url = new URL(path, origin)
  if (!path.startsWith('/api/') || url.origin !== new URL(origin).origin || !url.pathname.startsWith('/api/')) {
    throw new Error('Invalid dashboard API destination')
  }
  return url.pathname + url.search
}

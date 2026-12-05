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
  /** A form screen closed, saved or not, for a host that opened it over its own page. */
  closed?(): void
  loaded?(document: Pick<LayoutDocument, 'screen' | 'has_unread'>): void
  /** A catalog screen saved a change another screen of this host may show. */
  changed?(): void
  /** A catalog screen's title and the route it opens first or returns to, for a host that titles its panel. */
  titled?(screen: { title: string; lead?: string; auto_open?: string; back_to?: string }): void
  /** Better Auth owns these: the host that holds the session ends it, deletes the account or the workspace. */
  account?: { signOut(): Promise<void>; deleteAccount(password?: string): Promise<void>; deleteWorkspace(organizationId: string): Promise<void>; refreshSession(): Promise<void>
    linkProvider(provider: 'apple' | 'google', returnPath: string): Promise<void>; revokeSession(token: string): Promise<void>
    reauthenticate(returnPath: string): Promise<void>; navigate(to: string): Promise<void>
    /** Better Auth's account photo, offered as a member's public photo. */
    image(): string | null; connectCalendar(linkedAccountId?: string): Promise<void> }
  /** The device's photo chooser: the chosen image is posted as `field` to `path`; nothing chosen resolves undefined. */
  upload?(path: string, field: string, maxBytes: number): Promise<unknown | undefined>
  /** The reader's appearance preference on this device. */
  appearance?: { read(): 'system' | 'light' | 'dark'; write(value: 'system' | 'light' | 'dark'): void }
  /** The reader's suggested-replies preference on this device. */
  suggestedReplies?: { read(): boolean; write(value: boolean): void }
  subscribeRefresh(listener: () => void): () => void
  subscribeDevice(listener: () => void): () => void
}
export interface DashboardProps {
  screen: 'today' | 'layout' | 'all_homes' | 'insights' | 'form' | 'catalog'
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

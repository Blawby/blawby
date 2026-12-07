import type { DashboardHost, DeviceCommand, DeviceSnapshot } from '@blawby/dashboard/host'
import type { DeviceNotificationState } from '../../../../shared/device-notifications'
import { authClient } from '../auth.web'
import { readDashboardPage } from '../page.web'

/**
 * This browser as a device of the dashboard: web push through public/sw.js, registered with the session's device row
 * (server/api/dashboard/devices), and installing the web app while the browser offers it.
 */

const SCOPE = '/dashboard/'
/** The server's reason for a refusal (`data`), else the error's own message. */
function errorMessage(cause: unknown, fallback: string) {
  const data = (cause as { data?: { error?: unknown; message?: unknown } } | null)?.data
  const reason = data?.error ?? data?.message ?? (cause instanceof Error ? cause.message : undefined)
  return typeof reason === 'string' && reason ? reason : fallback
}

/** The Worker signs pushes with the private half of this key (server/utils/web-push.ts); the page carries its public half. */
function applicationServerKey() {
  const key = readDashboardPage()?.vapid_public_key
  if (!key) throw new Error('Web push is not configured for this Blawby environment.')
  return Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), character => character.charCodeAt(0))
}

type PushAvailability = 'unsupported' | 'home-screen' | 'blocked' | 'available'
type PushSession = { id: string; userId: string; impersonatedBy?: string | null }

interface PushState {
  session_id: string | null
  availability: PushAvailability
  subscribed: boolean
  endpoint: string | null
  ready: boolean
  preparing: boolean
  working: 'enabling' | 'disabling' | null
  failure: 'check_failed' | 'enable_failed' | 'disable_failed' | null
  error: string | null
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

let registration: ServiceWorkerRegistration | null = null
let shared = initialState()
const listeners = new Set<() => void>()
// A choice this browser could not save still holds until the page is left.
const unsaved = new Set<string>()

let installPrompt: BeforeInstallPromptEvent | null = null
let installed = window.matchMedia('(display-mode: standalone)').matches
  || ('standalone' in navigator && (navigator as { standalone?: boolean }).standalone === true)
const installListeners = new Set<() => void>()

function initialState(session_id: string | null = null): PushState {
  return { session_id, availability: 'unsupported', subscribed: false, endpoint: null, ready: false, preparing: false, working: null, failure: null, error: null }
}

function notify() {
  for (const listener of listeners) listener()
}

function set(operation: PushState, change: Partial<PushState>) {
  Object.assign(operation, change)
  notify()
}

/** Better Auth's session; push belongs to none while an administrator is impersonating. */
function currentSession(): PushSession | undefined {
  const value: { data?: { session: PushSession } | null } = authClient.$store.atoms.session.get()
  const session = value.data?.session
  return session?.impersonatedBy ? undefined : session
}

const state = () => shared.session_id === currentSession()?.id ? shared : initialState()
const isCurrent = (operation: PushState) => shared === operation && currentSession()?.id === operation.session_id
const offerKey = () => `blawby.notification-offer.${currentSession()?.userId ?? ''}`
const decided = () => unsaved.has(offerKey()) || localStorage.getItem(offerKey()) === 'true'

function decide() {
  const key = offerKey()
  try {
    localStorage.setItem(key, 'true')
  } catch (cause) {
    unsaved.add(key)
    state().error = errorMessage(cause, 'Could not save your choice for this browser.')
  }
  notify()
}

window.addEventListener('storage', (event) => {
  if (event.key === null || event.key === offerKey()) notify()
})

async function activeRegistration(): Promise<ServiceWorkerRegistration> {
  const workerRegistration = await navigator.serviceWorker.register('/sw.js', { scope: SCOPE })
  if (workerRegistration.active?.state !== 'activated') {
    const worker = workerRegistration.installing ?? workerRegistration.waiting ?? workerRegistration.active
    if (!worker) throw new Error('The notification service worker could not be installed')
    await new Promise<void>((resolve, reject) => {
      const stateChanged = () => {
        if (worker.state !== 'activated' && worker.state !== 'redundant') return
        worker.removeEventListener('statechange', stateChanged)
        if (worker.state === 'activated') resolve()
        else reject(new Error('The notification service worker could not be installed'))
      }
      worker.addEventListener('statechange', stateChanged)
      stateChanged()
    })
  }
  return workerRegistration
}

async function unsubscribe(manager: PushManager, current: PushSubscription) {
  if (!await current.unsubscribe() && (await manager.getSubscription())?.endpoint === current.endpoint) {
    throw new Error('The browser kept its push subscription.')
  }
}

/** The session's device row: the status the server answered, one of `statuses`. A refusal carries the server's error body as `data`. */
async function devices(method: 'POST' | 'DELETE', body: Record<string, unknown>, statuses: string[]): Promise<string> {
  const response = await fetch('/api/dashboard/devices', {
    method, body: JSON.stringify(body), headers: { accept: 'application/json', 'content-type': 'application/json' },
  })
  const value: unknown = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null
  if (!response.ok) throw Object.assign(new Error(response.statusText || `HTTP ${response.status}`), { data: value })
  const status = typeof value === 'object' && value !== null && 'status' in value ? value.status : undefined
  if (typeof status !== 'string' || !statuses.includes(status)) {
    throw new Error('Invalid response from /api/dashboard/devices: API response did not match its contract')
  }
  return status
}

function availability(): PushAvailability {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  if (ios && !installed) return 'home-screen'
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported'
  return Notification.permission === 'denied' ? 'blocked' : 'available'
}

async function register(current: PushSubscription, operation: PushState, resume: boolean) {
  const { session_id } = operation
  if (!session_id) throw new Error('Browser notifications require a signed-in session')
  const { endpoint, keys } = current.toJSON()
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('The browser returned a push subscription without its keys')
  const status = await devices('POST', { endpoint, p256dh: keys.p256dh, auth: keys.auth, session_id, resume },
    resume ? ['registered', 'unregistered'] : ['registered'])
  const registered = status === 'registered'
  if (isCurrent(operation)) {
    set(operation, { subscribed: registered, endpoint })
    if (registered) decide()
  }
  return registered
}

/** Checks this browser's push for the signed-in session; a browser already receiving push reattaches to it. Call it when the session changes. */
export async function resume(): Promise<void> {
  const current = currentSession()
  if (shared.session_id !== (current?.id ?? null)) {
    shared = initialState(current?.id)
    notify()
  }
  const operation = shared
  if (!current || operation.working || operation.preparing) return
  set(operation, { preparing: true })
  try {
    set(operation, { availability: availability() })
    if (operation.availability === 'available' || operation.availability === 'blocked') {
      const known = await navigator.serviceWorker.getRegistration(SCOPE)
      const subscription = await known?.pushManager?.getSubscription()
      if (!isCurrent(operation)) return
      registration = known ?? null
      if (subscription && known?.pushManager) {
        const confirmed = await register(subscription, operation, true)
        if (!isCurrent(operation)) return
        if (!confirmed) {
          await unsubscribe(known.pushManager, subscription)
          if (!isCurrent(operation)) return
          set(operation, { endpoint: null })
        }
      } else {
        set(operation, { subscribed: false, endpoint: null })
      }
      if (availability() === 'available' && registration?.active?.state !== 'activated') {
        const installedRegistration = await activeRegistration()
        if (!isCurrent(operation)) return
        registration = installedRegistration
      }
    }
    set(operation, { failure: null, error: null })
  } catch (cause) {
    if (isCurrent(operation)) set(operation, { failure: 'check_failed', error: errorMessage(cause, 'Could not check browser notifications.') })
  } finally {
    if (isCurrent(operation)) set(operation, { availability: availability(), preparing: false, ready: true })
  }
}

/** Subscribes without awaiting anything first, so the press that called it still lets WebKit open its permission prompt. */
async function enable() {
  const operation = state()
  if (!currentSession() || !operation.ready || operation.preparing || operation.working || operation.failure === 'check_failed') return
  set(operation, { availability: availability() })
  if (operation.availability !== 'available') return
  if (!registration) {
    await resume()
    return
  }
  set(operation, { working: 'enabling', failure: null, error: null })
  try {
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey() })
    if (isCurrent(operation)) await register(subscription, operation, false)
  } catch (cause) {
    if (!isCurrent(operation)) return
    set(operation, { availability: availability() })
    if (!(cause instanceof DOMException && cause.name === 'NotAllowedError' && availability() === 'blocked')) {
      set(operation, { failure: 'enable_failed', error: errorMessage(cause, 'Could not turn on browser notifications.') })
    }
  } finally {
    if (isCurrent(operation)) set(operation, { working: null })
  }
}

async function disable() {
  const operation = state()
  if (!currentSession() || !operation.ready || operation.preparing || operation.working) return
  set(operation, { working: 'disabling', failure: null, error: null })
  try {
    const manager = registration?.pushManager
    const subscription = await manager?.getSubscription()
    if (!isCurrent(operation)) return
    const endpoint = subscription?.endpoint ?? operation.endpoint
    if (endpoint) {
      await devices('DELETE', { endpoint, session_id: operation.session_id }, ['unregistered'])
      if (!isCurrent(operation)) return
      set(operation, { subscribed: false, endpoint })
      decide()
      if (manager && subscription) await unsubscribe(manager, subscription)
    }
    if (isCurrent(operation)) {
      set(operation, { subscribed: false, endpoint: null })
      decide()
    }
  } catch (cause) {
    if (isCurrent(operation)) set(operation, { failure: 'disable_failed', error: errorMessage(cause, 'Could not turn off browser notifications.') })
  } finally {
    if (isCurrent(operation)) set(operation, { working: null })
  }
}

function status(current: PushState): DeviceNotificationState {
  if (!current.ready || current.preparing) return 'checking'
  if (current.working) return current.working
  if (current.failure) return current.failure
  switch (current.availability) {
    case 'blocked': return 'permission_denied'
    case 'home-screen': return 'requires_home_screen'
    case 'unsupported': return 'unsupported'
    case 'available': return current.subscribed ? 'on' : 'off'
  }
}

export function snapshot(): DeviceSnapshot {
  const current = state()
  return { status: status(current), dismissed: decided(), registered: current.endpoint !== null, ...(current.error && { error: current.error }) }
}

export async function device(command: DeviceCommand, retry?: boolean): Promise<DeviceSnapshot> {
  if (command === 'enableNotifications') await enable()
  else if (command === 'dismissNotifications') decide()
  else if (command === 'disableNotifications') await disable()
  else if (command === 'notificationState' && (retry || !state().ready)) await resume()
  else if (command === 'openSettings') throw new Error('Open notification permissions in browser settings.')
  return snapshot()
}

/** Called whenever `snapshot()` may have changed. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The device row belongs to the session. Call after sign-out so whoever signs in next on this browser starts with push off. */
export async function forget(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  const existing = await navigator.serviceWorker.getRegistration(SCOPE)
  if (!existing?.pushManager) return
  const current = await existing.pushManager.getSubscription()
  if (current) await unsubscribe(existing.pushManager, current)
}

function changeInstall(prompt: BeforeInstallPromptEvent | null, isInstalled: boolean) {
  const before = install.available()
  installPrompt = prompt
  installed = isInstalled
  if (install.available() !== before) for (const listener of installListeners) listener()
}

export const install: NonNullable<DashboardHost['install']> = {
  available: () => Boolean(installPrompt) && !installed,
  async prompt() {
    const event = installPrompt
    if (!event) return
    await event.prompt()
    const { outcome } = await event.userChoice
    changeInstall(null, installed || outcome === 'accepted')
  },
  subscribe(listener) {
    installListeners.add(listener)
    return () => { installListeners.delete(listener) }
  },
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault()
  changeInstall(event as BeforeInstallPromptEvent, installed)
})
window.addEventListener('appinstalled', () => changeInstall(null, true))

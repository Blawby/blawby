import { useLocalStorage } from '@vueuse/core'
import type { MaybeRefOrGetter } from 'vue'
import { getErrorMessage } from '~/utils/errors'
import type { DeviceNotificationState } from '~/shared/device-notifications'

const SCOPE = '/dashboard/'

type PushAvailability = 'unconfigured' | 'unsupported' | 'home-screen' | 'blocked' | 'available'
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

let registration: ServiceWorkerRegistration | null = null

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

function applicationServerKey(base64url: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

async function registerSubscription(current: PushSubscription, session_id: string, resume: boolean): Promise<boolean> {
  const { endpoint, keys } = current.toJSON()
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('The browser returned a push subscription without its keys')
  const result = await applicationFetch('/api/dashboard/devices', {
    method: 'POST',
    body: { endpoint, p256dh: keys.p256dh, auth: keys.auth, session_id, resume },
    validate: (value): value is { status: 'registered' | 'unregistered' } => isRecord(value)
      && (value.status === 'registered' || (resume && value.status === 'unregistered')),
  })
  return result.status === 'registered'
}

/** The device row belongs to the session. Drop the browser subscription at sign-out too. */
export async function forgetPushSubscription(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  const existing = await navigator.serviceWorker.getRegistration(SCOPE)
  if (!existing?.pushManager) return
  const current = await existing.pushManager.getSubscription()
  if (current) await unsubscribe(existing.pushManager, current)
}

async function unsubscribe(manager: PushManager, current: PushSubscription) {
  if (!await current.unsubscribe() && (await manager.getSubscription())?.endpoint === current.endpoint) {
    throw new Error('The browser kept its push subscription.')
  }
}

function initialState(session_id: string | null = null): PushState {
  return { session_id, availability: 'unsupported', subscribed: false, endpoint: null, ready: false, preparing: false, working: null, failure: null, error: null }
}

export function usePushSubscription(targetSession: MaybeRefOrGetter<PushSession | undefined>) {
  const config = useRuntimeConfig()
  const { isInstalled } = usePwaInstall()
  const session = computed(() => {
    const current = toValue(targetSession)
    return current?.impersonatedBy ? undefined : current
  })
  const accountId = computed(() => session.value?.userId)
  const shared = useState<PushState>('push-subscription', initialState)
  const state = computed(() => shared.value.session_id === session.value?.id ? shared.value : initialState())
  const decided = useLocalStorage(computed(() => `blawby.notification-offer.${accountId.value ?? ''}`), false, {
    writeDefaults: false,
    onError: cause => { state.value.error = getErrorMessage(cause, 'Could not save your choice for this browser.') },
  })
  const isCurrent = (current: PushSession) => session.value?.id === current.id && shared.value.session_id === current.id

  function availability(): PushAvailability {
    if (!config.public.vapidPublicKey) return 'unconfigured'
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    if (ios && !isInstalled.value) return 'home-screen'
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported'
    return Notification.permission === 'denied' ? 'blocked' : 'available'
  }

  async function inspect(): Promise<PushSubscription | null> {
    return await registration?.pushManager?.getSubscription() ?? null
  }

  async function register(current: PushSubscription, activeSession: PushSession, resume: boolean) {
    const confirmed = await registerSubscription(current, activeSession.id, resume)
    if (isCurrent(activeSession) && confirmed) {
      shared.value.subscribed = true
      shared.value.endpoint = current.endpoint
      decided.value = true
    }
    return confirmed
  }

  /** A browser registration can reattach to another session for the same account. */
  async function resume() {
    const current = session.value
    shared.value = initialState(current?.id)
    if (!current) return
    try {
      shared.value.availability = availability()
      if (!['available', 'blocked'].includes(shared.value.availability)) return
      const known = await navigator.serviceWorker.getRegistration(SCOPE)
      if (!isCurrent(current)) return
      registration = known ?? null
      const subscription = await inspect()
      if (!isCurrent(current)) return
      if (subscription) {
        const registered = await register(subscription, current, true)
        if (!registered && isCurrent(current) && known?.pushManager) await unsubscribe(known.pushManager, subscription)
      }
      if (!isCurrent(current) || availability() !== 'available' || registration?.active?.state === 'activated') return
      // An absent subscription can be offered while the browser installs its
      // service worker. The action waits for a worker ready to subscribe.
      shared.value.preparing = true
      shared.value.ready = true
      registration = await activeRegistration()
    } catch (cause) {
      if (isCurrent(current)) {
        shared.value.failure = 'check_failed'
        shared.value.error = getErrorMessage(cause, 'Could not check browser notifications.')
      }
    } finally {
      if (isCurrent(current)) {
        shared.value.availability = availability()
        shared.value.preparing = false
        shared.value.ready = true
      }
    }
  }

  async function refresh() {
    const current = session.value
    if (!current || !state.value.ready || state.value.working) return
    try {
      const subscription = await inspect()
      if (!isCurrent(current) || state.value.working) return
      shared.value.availability = availability()
      if (!subscription) shared.value.subscribed = false
      if (shared.value.failure === 'check_failed') {
        shared.value.failure = null
        shared.value.error = null
      }
    } catch (cause) {
      if (isCurrent(current)) {
        shared.value.failure = 'check_failed'
        shared.value.error = getErrorMessage(cause, 'Could not check browser notifications.')
      }
    }
  }

  /** Start subscribe directly from the click so WebKit can open its permission prompt. */
  async function enable() {
    const current = session.value
    if (!current || !state.value.ready || state.value.preparing || state.value.working || availability() !== 'available') return
    if (!registration) {
      await resume()
      return
    }
    shared.value.working = 'enabling'
    shared.value.failure = null
    shared.value.error = null
    try {
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(config.public.vapidPublicKey),
      })
      if (isCurrent(current)) await register(subscription, current, false)
    } catch (cause) {
      if (!isCurrent(current)) return
      shared.value.availability = availability()
      if (!(cause instanceof DOMException && cause.name === 'NotAllowedError' && Notification.permission !== 'granted')) {
        shared.value.failure = 'enable_failed'
        shared.value.error = getErrorMessage(cause, 'Could not turn on browser notifications.')
      }
    } finally {
      if (isCurrent(current)) shared.value.working = null
    }
  }

  async function disable() {
    const current = session.value
    if (!current || !state.value.ready || state.value.working) return
    shared.value.working = 'disabling'
    shared.value.failure = null
    shared.value.error = null
    try {
      const manager = registration?.pushManager
      const subscription = await manager?.getSubscription()
      if (!isCurrent(current)) return
      const endpoint = subscription?.endpoint ?? shared.value.endpoint
      if (endpoint) {
        await applicationFetch('/api/dashboard/devices', {
          method: 'DELETE',
          body: { endpoint, session_id: current.id },
          validate: (value): value is { status: 'unregistered' } => isRecord(value) && value.status === 'unregistered',
        })
        if (!isCurrent(current)) return
        decided.value = true
        if (manager && subscription) await unsubscribe(manager, subscription)
      }
      if (isCurrent(current)) {
        shared.value.subscribed = false
        shared.value.endpoint = null
        decided.value = true
      }
    } catch (cause) {
      if (isCurrent(current)) {
        shared.value.failure = 'disable_failed'
        shared.value.error = getErrorMessage(cause, 'Could not turn off browser notifications.')
      }
    } finally {
      if (isCurrent(current)) shared.value.working = null
    }
  }

  const status = computed<DeviceNotificationState>(() => {
    const current = state.value
    if (!current.ready || current.preparing) return 'checking'
    if (current.working) return current.working
    if (current.failure) return current.failure
    switch (current.availability) {
      case 'blocked': return 'permission_denied'
      case 'home-screen': return 'requires_home_screen'
      case 'unconfigured': return 'unavailable'
      case 'unsupported': return 'unsupported'
      case 'available': return current.subscribed ? 'on' : 'off'
    }
  })

  function dismiss() { decided.value = true }

  return { state, status, removable: computed(() => state.value.endpoint !== null), accountId, decided: readonly(decided), dismiss, enable, disable, refresh, resume }
}

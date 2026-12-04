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
  const app = useNuxtApp()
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
  const isCurrent = (operation: PushState) => shared.value === operation && session.value?.id === operation.session_id

  function availability(): PushAvailability {
    if (!config.public.vapidPublicKey) return 'unconfigured'
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    if (ios && !isInstalled.value) return 'home-screen'
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported'
    return Notification.permission === 'denied' ? 'blocked' : 'available'
  }

  async function register(current: PushSubscription, operation: PushState, resume: boolean) {
    const { session_id } = operation
    if (!session_id) throw new Error('Browser notifications require a signed-in session')
    const { endpoint, keys } = current.toJSON()
    if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('The browser returned a push subscription without its keys')
    const result = await app.runWithContext(() => applicationFetch('/api/dashboard/devices', {
      method: 'POST',
      body: { endpoint, p256dh: keys.p256dh, auth: keys.auth, session_id, resume },
      validate: (value): value is { status: 'registered' | 'unregistered' } => isRecord(value)
        && (value.status === 'registered' || (resume && value.status === 'unregistered')),
    }))
    const registered = result.status === 'registered'
    if (isCurrent(operation)) {
      operation.subscribed = registered
      operation.endpoint = endpoint
      if (registered) decided.value = true
    }
    return registered
  }

  /** A browser registration can reattach to another session for the same account. */
  async function resume() {
    const current = session.value
    if (shared.value.session_id !== (current?.id ?? null)) shared.value = initialState(current?.id)
    const operation = shared.value
    if (!current || operation.working || operation.preparing) return
    operation.preparing = true
    try {
      operation.availability = availability()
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
            operation.endpoint = null
          }
        } else {
          operation.subscribed = false
          operation.endpoint = null
        }
        if (availability() === 'available' && registration?.active?.state !== 'activated') {
          const installed = await activeRegistration()
          if (!isCurrent(operation)) return
          registration = installed
        }
      }
      operation.failure = null
      operation.error = null
    } catch (cause) {
      if (isCurrent(operation)) {
        operation.failure = 'check_failed'
        operation.error = getErrorMessage(cause, 'Could not check browser notifications.')
      }
    } finally {
      if (isCurrent(operation)) {
        operation.availability = availability()
        operation.preparing = false
        operation.ready = true
      }
    }
  }

  /** Start subscribe directly from the click so WebKit can open its permission prompt. */
  async function enable() {
    const operation = state.value
    if (!session.value || !operation.ready || operation.preparing || operation.working || operation.failure === 'check_failed') return
    operation.availability = availability()
    if (operation.availability !== 'available') return
    if (!registration) {
      await resume()
      return
    }
    operation.working = 'enabling'
    operation.failure = null
    operation.error = null
    try {
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(config.public.vapidPublicKey),
      })
      if (isCurrent(operation)) await register(subscription, operation, false)
    } catch (cause) {
      if (!isCurrent(operation)) return
      operation.availability = availability()
      if (!(cause instanceof DOMException && cause.name === 'NotAllowedError' && operation.availability === 'blocked')) {
        operation.failure = 'enable_failed'
        operation.error = getErrorMessage(cause, 'Could not turn on browser notifications.')
      }
    } finally {
      if (isCurrent(operation)) operation.working = null
    }
  }

  async function disable() {
    const operation = state.value
    if (!session.value || !operation.ready || operation.preparing || operation.working) return
    operation.working = 'disabling'
    operation.failure = null
    operation.error = null
    try {
      const manager = registration?.pushManager
      const subscription = await manager?.getSubscription()
      if (!isCurrent(operation)) return
      const endpoint = subscription?.endpoint ?? operation.endpoint
      if (endpoint) {
        await app.runWithContext(() => applicationFetch('/api/dashboard/devices', {
          method: 'DELETE',
          body: { endpoint, session_id: operation.session_id },
          validate: (value): value is { status: 'unregistered' } => isRecord(value) && value.status === 'unregistered',
        }))
        if (!isCurrent(operation)) return
        operation.subscribed = false
        operation.endpoint = endpoint
        decided.value = true
        if (manager && subscription) await unsubscribe(manager, subscription)
      }
      if (isCurrent(operation)) {
        operation.subscribed = false
        operation.endpoint = null
        decided.value = true
      }
    } catch (cause) {
      if (isCurrent(operation)) {
        operation.failure = 'disable_failed'
        operation.error = getErrorMessage(cause, 'Could not turn off browser notifications.')
      }
    } finally {
      if (isCurrent(operation)) operation.working = null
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

  return { state, status, removable: computed(() => state.value.endpoint !== null), accountId, decided: readonly(decided), dismiss, enable, disable, resume }
}

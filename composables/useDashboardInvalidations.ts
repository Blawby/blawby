import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue'
import { isDashboardInvalidation, type DashboardInvalidation } from '~/shared/dashboard-invalidations'

export type DashboardInvalidationStatus = 'closed' | 'connecting' | 'open' | 'failed'


export interface DashboardInvalidationConnection {
  status: Ref<DashboardInvalidationStatus>
  event: Ref<DashboardInvalidation | null>
  /** Last successful reconnect in the current workspace or account scope; reads made before it re-read once. The first open does not count. */
  reconnectEpoch: Ref<number>
  accessEnded: Ref<number>
}

/** The events Today and Insights re-read on: bookings, nights, reviews and messages change with them. */
export const businessChanged = (event: DashboardInvalidation) => event.type === 'business.changed' || event.type === 'stay.changed'
  || event.type === 'nights.changed' || event.type === 'access.changed' || ((event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') && !event.team)

const CONNECT_TIMEOUT_MS = 8_000
const HEARTBEAT_INTERVAL_MS = 20_000
const HEARTBEAT_TIMEOUT_MS = 8_000

function useInvalidationSocket(path: Readonly<Ref<string | null>>, organizationId: Readonly<Ref<string | null | undefined>>, reader: Readonly<Ref<string | undefined>>): DashboardInvalidationConnection {
  const status = ref<DashboardInvalidationStatus>('closed')
  // `nuxt dev` cannot carry this socket: its dev server answers the upgrade
  // with a plain 200. Realtime runs under
  // `yarn dev:worker`, staging and production; here the dashboard stays on its
  // reads instead of retrying a connection that cannot open and reporting it.
  if (import.meta.dev) {
    return { status, event: shallowRef(null), reconnectEpoch: ref(0), accessEnded: ref(0) }
  }

  const event = shallowRef<DashboardInvalidation | null>(null)
  let opens = 0
  const reconnectEpoch = ref(0)
  const accessEnded = ref(0)
  let opened = false
  let receivedAccessChange = false
  const seenEventIds = new Set<string>()
  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let healthTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let mounted = false
  let stopped = false

  function clearReconnectTimer() {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
  }

  function clearHealthTimer() {
    if (healthTimer) clearTimeout(healthTimer)
    healthTimer = null
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer || !path.value || !window.navigator.onLine) return
    status.value = 'failed'
    const delay = Math.min(10_000, 500 * 2 ** Math.min(reconnectAttempt, 5))
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, delay)
  }

  function failConnection(activeSocket: WebSocket) {
    if (socket !== activeSocket) return
    clearHealthTimer()
    socket = null
    status.value = 'failed'
    activeSocket.close(4000, 'Dashboard connection timed out')
    scheduleReconnect()
  }

  function scheduleHeartbeat(activeSocket: WebSocket) {
    clearHealthTimer()
    if (document.hidden) return
    healthTimer = setTimeout(() => {
      if (socket !== activeSocket || activeSocket.readyState !== WebSocket.OPEN) return
      activeSocket.send('ping')
      healthTimer = setTimeout(() => failConnection(activeSocket), HEARTBEAT_TIMEOUT_MS)
    }, HEARTBEAT_INTERVAL_MS)
  }

  function connect() {
    if (!import.meta.client || stopped || !path.value || !window.navigator.onLine) return
    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return

    clearReconnectTimer()
    clearHealthTimer()
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const url = `${scheme}//${window.location.host}${path.value}`
    receivedAccessChange = false
    const nextSocket = new WebSocket(url)
    socket = nextSocket
    status.value = 'connecting'
    if (!document.hidden) healthTimer = setTimeout(() => failConnection(nextSocket), CONNECT_TIMEOUT_MS)

    nextSocket.addEventListener('open', () => {
      if (socket !== nextSocket) return
      reconnectAttempt = 0
      opens += 1
      if (opened) reconnectEpoch.value = opens
      opened = true
      status.value = 'open'
      scheduleHeartbeat(nextSocket)
    })

    nextSocket.addEventListener('message', (message) => {
      if (socket !== nextSocket) return
      if (message.data === 'pong') {
        scheduleHeartbeat(nextSocket)
        return
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(String(message.data))
      } catch {
        nextSocket.close(4002, 'Invalid dashboard invalidation')
        return
      }
      if (!isDashboardInvalidation(parsed)) {
        nextSocket.close(4002, 'Invalid dashboard invalidation')
        return
      }
      if (seenEventIds.has(parsed.event_id)) return
      seenEventIds.add(parsed.event_id)
      if (seenEventIds.size > 1000) {
        const first = seenEventIds.values().next().value
        if (first) seenEventIds.delete(first)
      }
      if (parsed.type === 'access.changed') receivedAccessChange = true
      event.value = parsed
    })

    nextSocket.addEventListener('close', (closed) => {
      if (socket !== nextSocket) return
      clearHealthTimer()
      socket = null
      status.value = path.value ? 'failed' : 'closed'
      if (closed.code === 1008 && !receivedAccessChange) {
        if (organizationId.value) {
          event.value = { type: 'access.changed', organization_id: organizationId.value, event_id: crypto.randomUUID(), occurred_at: new Date().toISOString() }
        } else accessEnded.value++
      }
      if (stopped || !path.value) return
      scheduleReconnect()
    })

    nextSocket.addEventListener('error', () => {
      nextSocket.close()
    })
  }

  function resetConnection() {
    clearReconnectTimer()
    clearHealthTimer()
    const activeSocket = socket
    socket = null
    activeSocket?.close(1000, 'Dashboard scope changed')
    reconnectAttempt = 0
    opened = false
    reconnectEpoch.value = 0
    seenEventIds.clear()
    event.value = null
    status.value = path.value ? 'connecting' : 'closed'
    if (mounted && path.value) connect()
  }

  function handleOffline() {
    if (stopped) return
    clearReconnectTimer()
    clearHealthTimer()
    const activeSocket = socket
    socket = null
    activeSocket?.close()
    status.value = path.value ? 'failed' : 'closed'
  }

  function handleOnline() {
    if (!stopped && path.value) connect()
  }

  function handleVisibilityChange() {
    // Hidden pages can be suspended. Their timers cannot measure socket health.
    clearHealthTimer()
    if (document.hidden || stopped || !path.value) return
    if (socket?.readyState === WebSocket.OPEN) scheduleHeartbeat(socket)
    else if (socket?.readyState === WebSocket.CONNECTING) {
      const activeSocket = socket
      healthTimer = setTimeout(() => failConnection(activeSocket), CONNECT_TIMEOUT_MS)
    } else connect()
  }

  watch(path, () => { resetConnection() }, { flush: 'sync' })
  watch(reader, (next, previous) => {
    // Learning the identity of the session already used in the handshake does not change it.
    if (previous !== undefined && next !== undefined && next !== previous) resetConnection()
  }, { flush: 'sync' })

  onMounted(() => {
    mounted = true
    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    connect()
  })

  onBeforeUnmount(() => {
    stopped = true
    window.removeEventListener('offline', handleOffline)
    window.removeEventListener('online', handleOnline)
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    clearReconnectTimer()
    clearHealthTimer()
    socket?.close(1000, 'Dashboard closed')
    socket = null
    status.value = 'closed'
  })

  return { status, event, reconnectEpoch, accessEnded }
}

/** The live connection of the workspace a dashboard URL is in: a business's, or the reader's own while they are in their messages or activity. */
export function useDashboardInvalidationConnection(organizationSlug: Readonly<Ref<string | null>>, personal: Readonly<Ref<boolean>>, reader: Readonly<Ref<string | undefined>>, sessionPending: Readonly<Ref<boolean>>): DashboardInvalidationConnection {
  const path = computed(() => {
    if (!reader.value && !sessionPending.value) return null
    if (organizationSlug.value) return `/api/dashboard/guest-inbox/socket?org=${encodeURIComponent(organizationSlug.value)}`
    return personal.value ? '/api/dashboard/guest-inbox/socket?scope=account' : null
  })
  return useInvalidationSocket(path, useDashboardOrganization().organizationId, reader)
}

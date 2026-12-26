import type { StayDetail } from '~/server/domain/stays'
import { computed, inject, onBeforeUnmount, onMounted, provide, ref, shallowRef, toValue, watch, type InjectionKey, type MaybeRefOrGetter, type Ref, type ShallowRef } from 'vue'
import { readAccountWorkspaces } from '~/composables/useDashboardOrganization'
import { isDashboardInvalidation, type DashboardInvalidation } from '~/shared/dashboard-invalidations'
import type { ConversationPage } from '~/shared/messages-contract'

export type DashboardInvalidationStatus = 'closed' | 'connecting' | 'open' | 'failed'

type SavedReservation = Omit<StayDetail, 'id'> & { booking_id: string; unit: 'nights' }

export interface DashboardInvalidationConnection {
  savedReservation: ShallowRef<SavedReservation | null>
  status: Ref<DashboardInvalidationStatus>
  readyForReuse: Readonly<Ref<boolean>>
  event: Ref<DashboardInvalidation | null>
  /** Last successful reconnect in the current workspace or account scope; reads made before it re-read once. The first open does not count. */
  reconnectEpoch: Ref<number>
  accessEnded: Ref<number>
  /** Heads being read before their conversation opens; an opening conversation takes its read from here. */
  conversationReads: Map<string, Promise<ConversationPage | undefined>>
  held: HeldReads
}

export interface HeldRead {
  key: string
  value?: unknown
  pending?: Promise<unknown>
  expiresAt?: number
  /** The events that make the read stale; `value` is what it holds, if anything yet. */
  dropsOn: (event: DashboardInvalidation, value: unknown) => boolean
}

/** The events Today and Insights re-read on: bookings, nights, reviews and messages change with them. */
export const businessChanged = (event: DashboardInvalidation) => event.type === 'business.changed' || event.type === 'stay.changed'
  || event.type === 'nights.changed' || event.type === 'access.changed' || ((event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') && !event.team)

/**
 * Reads a return within the live connection shows again instead of repeating
 * them: held under a key (screen, reader, workspace and the filters that
 * identify the read) while the socket stays open for the same reader, until
 * they expire or an event they declare drops them. A read an event, a closed
 * socket or another reader overtook is not held. Taking a read removes it;
 * `limit` keeps only the newest held reads of the key's screen.
 */
function heldReads(status: Readonly<Ref<DashboardInvalidationStatus>>, reads: Map<string, HeldRead>) {
  const live = (read?: HeldRead) => read && 'value' in read && (read.expiresAt === undefined || read.expiresAt > Date.now()) ? read : undefined
  const screen = (key: string) => key.slice(0, key.indexOf(':'))
  return {
    get(key: string, keepUntil?: number) {
      const read = live(reads.get(key))
      if (read && keepUntil !== undefined) {
        read.expiresAt = keepUntil
        reads.delete(key)
        reads.set(key, read)
      }
      return read?.value
    },
    pending: (key: string) => reads.get(key)?.pending,
    current: (read: HeldRead) => reads.get(read.key) === read,
    take(key: string) {
      const read = live(reads.get(key))
      reads.delete(key)
      return read
    },
    begin(key: string, dropsOn: HeldRead['dropsOn']): HeldRead {
      const read = { ...reads.get(key), key, dropsOn }
      if (status.value === 'open') reads.set(key, read)
      return read
    },
    hold(read: HeldRead, value: unknown, expiresAt?: number, limit?: number) {
      if (reads.get(read.key) !== read || (expiresAt !== undefined && expiresAt <= Date.now())) return
      Object.assign(read, { value, expiresAt })
      reads.delete(read.key)
      reads.set(read.key, read)
      for (const [key, other] of reads) if (other.expiresAt !== undefined && other.expiresAt <= Date.now()) reads.delete(key)
      if (!limit) return
      const same = [...reads.values()].filter(other => 'value' in other && screen(other.key) === screen(read.key))
      for (const other of same.slice(0, Math.max(0, same.length - limit))) reads.delete(other.key)
    },
  }
}

export type HeldReads = ReturnType<typeof heldReads>

const dashboardInvalidationKey: InjectionKey<DashboardInvalidationConnection> = Symbol('dashboard-invalidations')
const CONNECT_TIMEOUT_MS = 8_000
const HEARTBEAT_INTERVAL_MS = 20_000
const HEARTBEAT_TIMEOUT_MS = 8_000

function useInvalidationSocket(path: Readonly<Ref<string | null>>, organizationSlug: Readonly<Ref<string | null>>, sessionId: Readonly<Ref<string | undefined>>): DashboardInvalidationConnection {
  const { organization } = useDashboardOrganization()
  const conversationReads = new Map<string, Promise<ConversationPage | undefined>>()
  const reads = new Map<string, HeldRead>()
  const status = ref<DashboardInvalidationStatus>('closed')
  const readyForReuse = computed(() => status.value === 'open' && Boolean(sessionId.value))
  const held = heldReads(status, reads)
  const savedReservation = shallowRef<SavedReservation | null>(null)
  // `nuxt dev` cannot carry this socket: its dev server answers the upgrade
  // with a plain 200. Realtime runs under
  // `yarn dev:worker`, staging and production; here the dashboard stays on its
  // reads instead of retrying a connection that cannot open and reporting it.
  if (import.meta.dev) {
    return { status, readyForReuse, event: shallowRef(null), reconnectEpoch: ref(0), accessEnded: ref(0), savedReservation, conversationReads, held }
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
  let refused = false
  let checkingAccess: AbortController | null = null

  function clearReconnectTimer() {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
  }

  function clearHealthTimer() {
    if (healthTimer) clearTimeout(healthTimer)
    healthTimer = null
  }

  function canConnect() {
    return mounted && !refused && !checkingAccess && !document.hidden && window.navigator.onLine
  }

  function scheduleReconnect() {
    status.value = 'failed'
    if (!path.value || !canConnect() || reconnectTimer) return
    const delay = Math.min(10_000, 500 * 2 ** Math.min(reconnectAttempt, 5))
    reconnectAttempt += 1
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      connect()
    }, delay)
  }

  function endAccess() {
    refused = true
    status.value = 'failed'
    if (receivedAccessChange) return
    const slug = organizationSlug.value
    if (slug === null) accessEnded.value++
    else if (organization.value?.slug === slug) {
      event.value = { type: 'access.changed', organization_id: organization.value.id, event_id: crypto.randomUUID(), occurred_at: new Date().toISOString() }
    }
  }

  function checkHandshakeAccess() {
    status.value = 'failed'
    if (!window.navigator.onLine) return
    // WebSocket hides the upgrade's HTTP status. This read checks the current
    // Better Auth session without its cookie cache and lists current memberships.
    const slug = organizationSlug.value
    const check = checkingAccess = new AbortController()
    void readAccountWorkspaces(check.signal).then(({ organizations }) => {
      if (checkingAccess !== check) return
      checkingAccess = null
      if (slug === null || organizations.some(workspace => workspace.slug === slug)) scheduleReconnect()
      else endAccess()
    }, error => {
      if (checkingAccess !== check) return
      checkingAccess = null
      if (error instanceof ApiClientError && error.statusCode === 401) endAccess()
      else {
        globalThis.reportError(error)
        scheduleReconnect()
      }
    })
  }

  function failConnection(activeSocket: WebSocket) {
    if (socket !== activeSocket) return
    const handshake = status.value === 'connecting'
    clearHealthTimer()
    socket = null
    activeSocket.close(4000, 'Dashboard connection timed out')
    if (handshake) checkHandshakeAccess()
    else scheduleReconnect()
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
    if (!path.value || !canConnect() || socket) return

    clearReconnectTimer()
    clearHealthTimer()
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const url = `${scheme}//${window.location.host}${path.value}`
    receivedAccessChange = false
    const nextSocket = new WebSocket(url)
    socket = nextSocket
    status.value = 'connecting'
    healthTimer = setTimeout(() => failConnection(nextSocket), CONNECT_TIMEOUT_MS)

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
      for (const [key, read] of reads) if (read.dropsOn(parsed, read.value)) reads.delete(key)
      event.value = parsed
    })

    nextSocket.addEventListener('close', (closed) => {
      if (socket !== nextSocket) return
      clearHealthTimer()
      socket = null
      if (closed.code === 1008) endAccess()
      else if (status.value === 'connecting') checkHandshakeAccess()
      else scheduleReconnect()
    })
  }

  function disconnect(code?: number, reason?: string) {
    clearReconnectTimer()
    clearHealthTimer()
    const check = checkingAccess
    checkingAccess = null
    check?.abort()
    const activeSocket = socket
    socket = null
    activeSocket?.close(code, reason)
  }

  function resetConnection() {
    disconnect(1000, 'Dashboard scope changed')
    reconnectAttempt = 0
    opened = false
    refused = false
    reconnectEpoch.value = 0
    seenEventIds.clear()
    event.value = null
    status.value = 'closed'
    connect()
  }

  function handleOffline() {
    disconnect()
    status.value = path.value ? 'failed' : 'closed'
  }

  function handleVisibilityChange() {
    // Hidden pages can be suspended. Their timers cannot measure socket health.
    clearHealthTimer()
    if (document.hidden) {
      if (checkingAccess) disconnect()
      else clearReconnectTimer()
      return
    }
    if (socket?.readyState === WebSocket.OPEN) scheduleHeartbeat(socket)
    else if (socket?.readyState === WebSocket.CONNECTING) {
      const activeSocket = socket
      healthTimer = setTimeout(() => failConnection(activeSocket), CONNECT_TIMEOUT_MS)
    } else connect()
  }

  watch(status, value => {
    if (value !== 'open') reads.clear()
  }, { flush: 'sync' })
  watch([path, sessionId], ([nextPath, nextSession], [previousPath, previousSession]) => {
    reads.clear()
    savedReservation.value = null
    // Keep the initial handshake when Better Auth identifies its session.
    if (nextPath === previousPath && previousSession === undefined && nextSession && socket && !refused) return
    resetConnection()
  }, { flush: 'sync' })

  onMounted(() => {
    mounted = true
    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', connect)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    connect()
  })

  onBeforeUnmount(() => {
    mounted = false
    window.removeEventListener('offline', handleOffline)
    window.removeEventListener('online', connect)
    document.removeEventListener('visibilitychange', handleVisibilityChange)
    disconnect(1000, 'Dashboard closed')
    status.value = 'closed'
  })

  return { status, readyForReuse, event, reconnectEpoch, accessEnded, savedReservation, conversationReads, held }
}

export function provideDashboardInvalidations(organizationSlug: Readonly<Ref<string | null>>, personal: Readonly<Ref<boolean>>, sessionId: Readonly<Ref<string | undefined>>, sessionPending: Readonly<Ref<boolean>>): DashboardInvalidationConnection {
  // Only the initial session read can overlap an upgrade with no known session.
  const initialSessionPending = ref(sessionPending.value)
  watch(sessionPending, pending => {
    if (!pending) initialSessionPending.value = false
  }, { flush: 'sync' })
  const path = computed(() => {
    if (!sessionId.value && !initialSessionPending.value) return null
    if (organizationSlug.value) return `/api/dashboard/guest-inbox/socket?org=${encodeURIComponent(organizationSlug.value)}`
    return personal.value ? '/api/dashboard/guest-inbox/socket?scope=account' : null
  })
  const connection = useInvalidationSocket(path, organizationSlug, sessionId)
  provide(dashboardInvalidationKey, connection)
  return connection
}

export function useDashboardInvalidations(): DashboardInvalidationConnection {
  const connection = inject(dashboardInvalidationKey, null)
  if (!connection) throw new Error('Dashboard invalidations require the dashboard layout')
  return connection
}

/** A CMS index can reuse its last authorized response while its workspace socket is live. */
export function useWebsiteIndexData<T>(key: MaybeRefOrGetter<string>, read: (signal?: AbortSignal) => Promise<T>, options: { server?: boolean; lazy?: boolean; immediate?: boolean; enabled?: MaybeRefOrGetter<boolean> } = {}) {
  const nuxt = useNuxtApp()
  const realtime = useDashboardInvalidations()
  const cacheKey = (name: string) => `website:${name}`
  const request = useAsyncData(key, async (_app, { signal }) => {
    const entry = realtime.held.begin(cacheKey(toValue(key)), businessChanged)
    const value = await read(signal)
    realtime.held.hold(entry, value, Date.now() + 30_000, 16)
    return value
  }, {
    ...options,
    dedupe: 'defer',
    getCachedData(name, app, { cause }) {
      if (cause !== 'initial') return undefined
      return (import.meta.server || app.isHydrating ? app.payload.data[name] : realtime.held.get(cacheKey(name))) as T | undefined
    },
  })
  if (import.meta.client && nuxt.isHydrating) {
    const name = toValue(key)
    const value = nuxt.payload.data[name] as T | undefined
    const hold = () => {
      if (value === undefined || toValue(key) !== name || request.data.value !== value) return
      const entry = realtime.held.begin(cacheKey(name), businessChanged)
      realtime.held.hold(entry, value, Date.now() + 30_000, 16)
    }
    // The first session read clears holds made before the reader was known.
    if (realtime.readyForReuse.value) hold()
    else if (value !== undefined) {
      const stop = watch([realtime.readyForReuse, realtime.status], ([ready, status]) => {
        if (!ready && status !== 'failed') return
        stop()
        if (ready) hold()
      }, { flush: 'post' })
    }
  }
  return request
}

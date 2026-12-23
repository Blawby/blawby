import { useEffect } from 'react'
import type { Href } from 'expo-router'
import { router } from 'expo-router/build/imperative-api'
import { uuid } from 'expo'
import { isDashboardInvalidation, type DashboardInvalidation } from '../../../shared/dashboard-invalidations'
import { CONVERSATION_LEVEL_ID } from '../../../shared/dashboard-route'
import { dashboardOrganizationSlug } from '../../../utils/dashboard-path'
import { afterWrites, announced } from './api'
import type { ShellState } from './host'

export type RealtimeStatus = 'closed' | 'connecting' | 'open' | 'failed'

/**
 * What the dashboard's connection tells its subscribers: an invalidation, a reconnect after the first open of the current scope (reads made before
 * it re-read once), access to an account scope that ended, and a change of its status.
 */
export type RealtimeSignal =
  | { kind: 'event'; event: DashboardInvalidation }
  | { kind: 'reconnect'; epoch: number }
  | { kind: 'access_ended' }
  | { kind: 'status'; status: RealtimeStatus }

export interface Realtime {
  /** The socket path (`socketPath`) and the signed-in reader. A new path, or another known reader, starts the connection again. */
  scope(path: string | null, reader: string | undefined): void
  status(): RealtimeStatus
  /** The last reconnect in the current scope; 0 until one. */
  reconnectEpoch(): number
  subscribe(listener: (signal: RealtimeSignal) => void): () => void
  close(): void
}

/** The events Today and Insights re-read on: bookings, nights, reviews and messages change with them. */
export const businessChanged = (event: DashboardInvalidation) => event.type === 'business.changed' || event.type === 'stay.changed'
  || event.type === 'nights.changed' || event.type === 'access.changed' || ((event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') && !event.team)

/** The live connection of the workspace a dashboard URL is in: a business's, or the reader's own while they are in their messages or activity. */
export function socketPath(routePath: string, reader: string | undefined, sessionPending: boolean): string | null {
  if (!reader && !sessionPending) return null
  const slug = dashboardOrganizationSlug(routePath)
  if (slug) return `/api/dashboard/guest-inbox/socket?org=${encodeURIComponent(slug)}`
  return /^\/dashboard\/account\/(messages|activity)(\/|$)/.test(routePath) ? '/api/dashboard/guest-inbox/socket?scope=account' : null
}

/** The device a connection runs on: how it opens the socket for a path, whether it is online or out of sight, and when either changes. */
export interface RealtimeDevice {
  open(path: string): Promise<WebSocket>
  online(): boolean
  hidden(): boolean
  watch(on: { online(): void; offline(): void; visibility(): void }): () => void
}

const CONNECT_TIMEOUT_MS = 8_000
const HEARTBEAT_INTERVAL_MS = 20_000
const HEARTBEAT_TIMEOUT_MS = 8_000

/** The dashboard's realtime connection. `organizationId` is the business of the route's context, null on the account's own screens. */
export function createRealtime(organizationId: () => string | null, device: RealtimeDevice): Realtime {
  const listeners = new Set<(signal: RealtimeSignal) => void>()
  const emit = (signal: RealtimeSignal) => { for (const listener of listeners) listener(signal) }
  let path: string | null = null
  let reader: string | undefined
  let status: RealtimeStatus = 'closed'
  let opens = 0
  let reconnectEpoch = 0
  let opened = false
  let receivedAccessChange = false
  const seenEventIds = new Set<string>()
  let socket: WebSocket | null = null
  // The handshake being prepared; a change of scope or of connection abandons it.
  let opening: symbol | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let healthTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let stopped = false

  function setStatus(next: RealtimeStatus) {
    if (next === status) return
    status = next
    emit({ kind: 'status', status })
  }

  function clearReconnectTimer() {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
  }

  function clearHealthTimer() {
    if (healthTimer) clearTimeout(healthTimer)
    healthTimer = null
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer || !path || !device.online()) return
    setStatus('failed')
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
    setStatus('failed')
    activeSocket.close(4000, 'Dashboard connection timed out')
    scheduleReconnect()
  }

  function scheduleHeartbeat(activeSocket: WebSocket) {
    clearHealthTimer()
    if (device.hidden()) return
    healthTimer = setTimeout(() => {
      if (socket !== activeSocket || activeSocket.readyState !== WebSocket.OPEN) return
      activeSocket.send('ping')
      healthTimer = setTimeout(() => failConnection(activeSocket), HEARTBEAT_TIMEOUT_MS)
    }, HEARTBEAT_INTERVAL_MS)
  }

  function connect() {
    if (stopped || opening || !path || !device.online()) return
    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return

    clearReconnectTimer()
    const handshake = opening = Symbol()
    void device.open(path).then((nextSocket) => {
      if (opening !== handshake) return nextSocket.close()
      opening = null
      listen(nextSocket)
    })
  }

  function listen(nextSocket: WebSocket) {
    clearHealthTimer()
    receivedAccessChange = false
    socket = nextSocket
    setStatus('connecting')
    if (!device.hidden()) healthTimer = setTimeout(() => failConnection(nextSocket), CONNECT_TIMEOUT_MS)

    nextSocket.addEventListener('open', () => {
      if (socket !== nextSocket) return
      reconnectAttempt = 0
      opens += 1
      const reconnected = opened
      if (reconnected) reconnectEpoch = opens
      opened = true
      setStatus('open')
      scheduleHeartbeat(nextSocket)
      if (reconnected) emit({ kind: 'reconnect', epoch: reconnectEpoch })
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
      emit({ kind: 'event', event: parsed })
    })

    nextSocket.addEventListener('close', (closed) => {
      if (socket !== nextSocket) return
      clearHealthTimer()
      socket = null
      setStatus(path ? 'failed' : 'closed')
      if (closed.code === 1008 && !receivedAccessChange) {
        const organization = organizationId()
        if (organization) {
          emit({ kind: 'event', event: { type: 'access.changed', organization_id: organization, event_id: uuid.v4(), occurred_at: new Date().toISOString() } })
        } else emit({ kind: 'access_ended' })
      }
      if (stopped || !path) return
      scheduleReconnect()
    })

    nextSocket.addEventListener('error', () => {
      nextSocket.close()
    })
  }

  function resetConnection() {
    clearReconnectTimer()
    clearHealthTimer()
    opening = null
    const activeSocket = socket
    socket = null
    activeSocket?.close(1000, 'Dashboard scope changed')
    reconnectAttempt = 0
    opened = false
    reconnectEpoch = 0
    seenEventIds.clear()
    setStatus(path ? 'connecting' : 'closed')
    if (path) connect()
  }

  function handleOffline() {
    if (stopped) return
    clearReconnectTimer()
    clearHealthTimer()
    opening = null
    const activeSocket = socket
    socket = null
    activeSocket?.close()
    setStatus(path ? 'failed' : 'closed')
  }

  function handleOnline() {
    if (!stopped && path) connect()
  }

  function handleVisibilityChange() {
    // Hidden pages can be suspended. Their timers cannot measure socket health.
    clearHealthTimer()
    if (device.hidden() || stopped || !path) return
    if (socket?.readyState === WebSocket.OPEN) scheduleHeartbeat(socket)
    else if (socket?.readyState === WebSocket.CONNECTING) {
      const activeSocket = socket
      healthTimer = setTimeout(() => failConnection(activeSocket), CONNECT_TIMEOUT_MS)
    } else connect()
  }

  const unwatch = device.watch({ online: handleOnline, offline: handleOffline, visibility: handleVisibilityChange })

  return {
    scope(nextPath, nextReader) {
      // Learning the identity of the session already used in the handshake does not change it.
      const readerChanged = reader !== undefined && nextReader !== undefined && nextReader !== reader
      const pathChanged = nextPath !== path
      path = nextPath
      reader = nextReader
      if (pathChanged || readerChanged) resetConnection()
    },
    status: () => status,
    reconnectEpoch: () => reconnectEpoch,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close() {
      stopped = true
      opening = null
      unwatch()
      clearReconnectTimer()
      clearHealthTimer()
      socket?.close(1000, 'Dashboard closed')
      socket = null
      setStatus('closed')
      listeners.clear()
    },
  }
}

/** What the screens hear of the connection, on the web and in the apps. */
export function createLive(realtime: Realtime) {
  const refreshers = new Set<() => void>()
  // What this device's last saves announced: every open screen read again when they were saved, so their echo on the socket reads nothing.
  let echoes = new Set<string>()
  /** Runs `read` for an event this device did not cause, once its own writes are answered. */
  const heard = (eventId: string, read: () => void) => afterWrites(() => { if (!echoes.has(eventId)) read() })
  return {
    heard,
    saved() { echoes = new Set(announced.splice(0)) },
    subscribeRefresh(fn: () => void) {
      refreshers.add(fn)
      return () => { refreshers.delete(fn) }
    },
    // Messages of any conversation reach the socket; this one's, a change of access and a reconnect read the thread again.
    subscribeConversation(conversationId: string, fn: () => void) {
      return realtime.subscribe((signal) => {
        if (signal.kind === 'reconnect' && signal.epoch > 0) fn()
        if (signal.kind !== 'event') return
        const event = signal.event
        if (event.type === 'access.changed') fn()
        else if ((event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') && !event.scheduled && event.conversation_id === conversationId) heard(event.event_id, fn)
      })
    },
    /** Keeps the connection in the workspace on screen. An inbox reads again when a conversation of its mailbox changes; the conversation the reader has just left closes for its list. */
    useConnection({ pathname, url, levels, organizationId: business, userId, sessionId, covered }: ShellState) {
      useEffect(() => { if (!covered) realtime.scope(socketPath(pathname, userId, sessionId === undefined), userId) }, [pathname, userId, sessionId, covered])
      useEffect(() => covered ? undefined : realtime.subscribe((signal) => {
        if (signal.kind !== 'event' || !levels.some(level => level.tab === 'messages')) return
        const event = signal.event
        const slug = dashboardOrganizationSlug(pathname)
        if (slug && event.organization_id !== business) return
        if ('scheduled' in event && event.scheduled) return
        if ((event.type === 'CONVERSATION_LEAVE' || event.type === 'MESSAGE_ACK') && event.user_id !== userId) return
        if (event.type !== 'access.changed' && event.type !== 'CONVERSATION_LEAVE' && !('conversation_id' in event)) return
        // The open conversation and the mailbox list it was opened from are levels of the route table, whichever mailbox that is.
        const open = levels.findIndex(level => level.id === CONVERSATION_LEVEL_ID || level.id === 'account-message')
        if (event.type === 'CONVERSATION_LEAVE' && open > 0 && decodeURIComponent(levels[open]!.path.split('/').at(-1)!) === event.conversation_id) {
          router.replace((levels[open - 1]!.path + (url.includes('?') ? url.slice(url.indexOf('?')) : '')) as Href)
        }
        heard(event.event_id, () => refreshers.forEach(fn => fn()))
      }), [pathname, url, levels, business, userId, covered])
    },
  }
}

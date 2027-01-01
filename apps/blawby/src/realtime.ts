import { useEffect } from 'react'
import { uuid } from 'expo'
import { Platform } from 'react-native'
import { changeDocuments, type DashboardHost } from '@blawby/dashboard/host'
import { isDashboardInvalidation, type DashboardInvalidation } from '../../../shared/dashboard-invalidations'
import { CONVERSATION_LEVEL_ID } from '../../../shared/dashboard-route'
import { dashboardOrganizationSlug } from '../../../utils/dashboard-path'
import { afterWrites, announced } from './api'
import { apiBaseUrl } from './auth'
import { reportExpoError } from './error-report'
import type { ShellState } from './host'
import { requestWorkspaces } from './workspace'

export type RealtimeStatus = 'closed' | 'connecting' | 'open' | 'failed'

/**
 * What the dashboard's connection tells its subscribers: an invalidation, a reconnect to reconcile missed events (including after a deferred
 * first open), access to an account scope that ended, and a change of its status.
 */
export type RealtimeSignal =
  | { kind: 'event'; event: DashboardInvalidation }
  | { kind: 'reconnect'; epoch: number }
  | { kind: 'access_ended' }
  | { kind: 'status'; status: RealtimeStatus; cause?: unknown }

export interface Realtime {
  /** A new socket path or a different known session starts the connection again. */
  scope(path: string | null, sessionId: string | undefined): void
  status(): RealtimeStatus
  /** The last reconnect; 0 until one. */
  reconnectEpoch(): number
  subscribe(listener: (signal: RealtimeSignal) => void): () => void
  close(): void
}

/** The events every open screen reads again on: bookings, nights, orders, tasks and the outbox change with them. Conversation text and its receipts change none of these (`chat`). */
const businessChanged = (event: DashboardInvalidation) => event.type === 'business.changed' || event.type === 'stay.changed' || event.type === 'nights.changed'
  || ((event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') && !event.team && !event.chat)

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
  /** Defer connection attempts and missed-event reconciliation while hidden. */
  deferWhileHidden?: boolean
  /** The visibility handler reports whether reconciliation covers this return. */
  watch(on: { online(): void; offline(): void; visibility(): boolean }): () => void
}

const CONNECT_TIMEOUT_MS = 8_000
const HEARTBEAT_INTERVAL_MS = 20_000
const HEARTBEAT_TIMEOUT_MS = 8_000

/** Read access to the scope named by the handshake, independently of any screen document. */
async function readSocketAccess(path: string, signal: AbortSignal): Promise<boolean> {
  const slug = new URL(path, apiBaseUrl).searchParams.get('org')
  try {
    // This read checks the session without the cookie cache and includes the personal workspace.
    const { organizations } = await requestWorkspaces(signal)
    return slug === null || organizations.some(organization => organization.slug === slug)
  } catch (cause) {
    if (cause && typeof cause === 'object' && 'statusCode' in cause && cause.statusCode === 401) return false
    throw cause
  }
}

/** The dashboard's realtime connection. `organizationId` is the business of the route's context, null on the account's own screens. */
export function createRealtime(organizationId: () => string | null, device: RealtimeDevice): Realtime {
  const listeners = new Set<(signal: RealtimeSignal) => void>()
  const emit = (signal: RealtimeSignal) => { for (const listener of listeners) listener(signal) }
  const deferred = () => device.deferWhileHidden === true && device.hidden()
  let path: string | null = null
  let sessionId: string | undefined
  let status: RealtimeStatus = 'closed'
  let opened = false
  let reconnectEpoch = 0
  let missedEvents = deferred()
  let receivedAccessChange = false
  const seenEventIds = new Set<string>()
  let socket: WebSocket | null = null
  // Preparing a handshake or checking access after it failed. Either belongs to this connection's scope.
  let opening: AbortController | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let healthTimer: ReturnType<typeof setTimeout> | null = null
  let reconnectAttempt = 0
  let stopped = false
  // The server confirmed access ended. Only another session or path connects again.
  let refused = false

  function setStatus(next: RealtimeStatus, cause?: unknown) {
    if (next === status) return
    status = next
    emit({ kind: 'status', status, cause })
  }

  function clearReconnectTimer() {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
  }

  function clearHealthTimer() {
    if (healthTimer) clearTimeout(healthTimer)
    healthTimer = null
  }

  function scheduleReconnect(cause?: unknown) {
    if (stopped || refused || opening || reconnectTimer || !path) return
    if (device.online() && !deferred()) {
      const delay = Math.min(10_000, 500 * 2 ** Math.min(reconnectAttempt, 5))
      reconnectAttempt += 1
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        connect()
      }, delay)
    }
    setStatus('failed', cause)
    // A failed first handshake still owes the refresh deferred on return.
    if (!opened && reconnectTimer) reconcile()
  }

  function endAccess() {
    refused = true
    const announceAccessEnd = !receivedAccessChange
    const organization = announceAccessEnd ? organizationId() : null
    setStatus('failed')
    if (!announceAccessEnd || !refused || stopped) return
    if (organization) {
      emit({ kind: 'event', event: { type: 'access.changed', organization_id: organization, event_id: uuid.v4(), occurred_at: new Date().toISOString() } })
    } else emit({ kind: 'access_ended' })
  }

  function checkHandshakeAccess() {
    if (!path || !device.online()) {
      setStatus('failed')
      return
    }
    // Browser and React Native sockets do not expose the failed upgrade's HTTP status.
    const checking = opening = new AbortController()
    const failed = (cause: unknown) => {
      if (opening !== checking) return
      opening = null
      void reportExpoError(cause, 'Dashboard connection')
      scheduleReconnect(cause)
    }
    const timeout = setTimeout(() => {
      checking.abort()
      failed(new Error('Dashboard access read timed out'))
    }, CONNECT_TIMEOUT_MS)
    void readSocketAccess(path, checking.signal).then(allowed => {
      if (opening !== checking) return
      opening = null
      if (allowed) scheduleReconnect()
      else endAccess()
    }, failed).finally(() => clearTimeout(timeout))
    setStatus('failed')
  }

  function failConnection(activeSocket: WebSocket) {
    if (socket !== activeSocket) return
    const handshake = status === 'connecting'
    clearHealthTimer()
    socket = null
    activeSocket.close(4000, 'Dashboard connection timed out')
    if (handshake) checkHandshakeAccess()
    else scheduleReconnect()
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
    if (stopped || refused || opening || !path) return
    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return
    if (deferred()) {
      missedEvents = true
      return
    }
    if (!device.online()) return

    clearReconnectTimer()
    const handshake = opening = new AbortController()
    void device.open(path).then((nextSocket) => {
      if (opening !== handshake) return nextSocket.close()
      opening = null
      listen(nextSocket)
    }, (cause: unknown) => {
      void reportExpoError(cause, 'Dashboard connection')
      if (opening !== handshake) return
      opening = null
      scheduleReconnect(cause)
    })
  }

  function reconcile() {
    if (!missedEvents || deferred()) return false
    missedEvents = false
    reconnectEpoch += 1
    emit({ kind: 'reconnect', epoch: reconnectEpoch })
    return true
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
      // A refresh after a failed handshake cannot cover changes during the retry.
      if (opened || reconnectEpoch > 0 || deferred()) missedEvents = true
      opened = true
      setStatus('open')
      scheduleHeartbeat(nextSocket)
      reconcile()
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
      if (closed.code === 1008) endAccess()
      else if (status === 'connecting') checkHandshakeAccess()
      else scheduleReconnect()
    })
  }

  function resetConnection() {
    clearReconnectTimer()
    clearHealthTimer()
    opening?.abort()
    opening = null
    const activeSocket = socket
    socket = null
    activeSocket?.close(1000, 'Dashboard scope changed')
    reconnectAttempt = 0
    refused = false
    seenEventIds.clear()
    setStatus(path ? 'connecting' : 'closed')
    if (path) connect()
  }

  function handleOffline() {
    if (stopped) return
    clearReconnectTimer()
    clearHealthTimer()
    opening?.abort()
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
    if (device.hidden()) {
      if (device.deferWhileHidden) {
        clearReconnectTimer()
        if (!opened) missedEvents = true
      }
      return false
    }
    if (stopped || !path) return false
    if (socket?.readyState === WebSocket.OPEN) {
      scheduleHeartbeat(socket)
      return reconcile()
    } else if (socket?.readyState === WebSocket.CONNECTING) {
      const activeSocket = socket
      healthTimer = setTimeout(() => failConnection(activeSocket), CONNECT_TIMEOUT_MS)
    } else connect()
    // The first handshake takes responsibility for the deferred return refresh.
    return !opened && missedEvents && (opening !== null || socket?.readyState === WebSocket.CONNECTING)
  }

  const unwatch = device.watch({ online: handleOnline, offline: handleOffline, visibility: handleVisibilityChange })

  return {
    scope(nextPath, nextSessionId) {
      // Learning the identity of the session already used in the handshake does not change it.
      const sessionChanged = sessionId !== undefined && nextSessionId !== undefined && nextSessionId !== sessionId
      const pathChanged = nextPath !== path
      path = nextPath
      if (pathChanged || nextSessionId !== undefined) sessionId = nextSessionId
      if (pathChanged || sessionChanged) resetConnection()
    },
    status: () => status,
    reconnectEpoch: () => reconnectEpoch,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close() {
      stopped = true
      opening?.abort()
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

/** What the screens hear of the connection, on the web and in the apps. `returned` tells when the reader comes back to this device's app or page, or the device comes back online. */
export function createLive(realtime: Realtime, returned: (listener: () => void) => () => void) {
  // What this device's last saves announced: every open screen read again when they were saved, so their echo on the socket reads nothing.
  let echoes = new Set<string>()
  /** Runs `read` for an event this device did not cause, once its own writes are answered: this device's own write is already drawn by the screen that made it. */
  const heard = (eventId: string, read: () => void) => afterWrites(() => { if (!echoes.has(eventId)) read() })
  // The workspace on screen, whose documents a change of access drops.
  let access: { slug: string | null; organizationId: string | null } = { slug: null, organizationId: null }
  realtime.subscribe((signal) => {
    if (signal.kind === 'access_ended' || signal.kind === 'event' && signal.event.type === 'access.changed' && signal.event.organization_id === access.organizationId) changeDocuments({ documents: [], access })
  })
  return {
    saved() { echoes = new Set(announced.splice(0)) },
    /** Reads a screen again when what it shows may have changed: the business did, the connection came back, or the reader did. A message list (`messages`) also reads again on every message, read position and change of access. */
    subscribeRefresh(fn: Parameters<DashboardHost['subscribeRefresh']>[0], messages = false) {
      let listening = true
      const stop = realtime.subscribe((signal) => {
        // What happened while the connection was down was never announced.
        if (signal.kind === 'reconnect') { fn(); return }
        if (signal.kind !== 'event') return
        const event = signal.event
        if (!businessChanged(event) && !(messages && ('conversation_id' in event || event.type === 'access.changed'))) return
        heard(event.event_id, () => {
          if (!listening) return
          if (event.type === 'nights.changed' || event.type === 'stay.changed' && event.booking_id !== null) {
            fn({ home: event.product_id })
          } else if (event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') {
            fn('message')
          } else fn()
        })
      })
      const stay = returned(() => fn())
      return () => { listening = false; stop(); stay() }
    },
    // The thread hears reconnects and the messages that also changed the business through subscribeRefresh: each event reads it once.
    subscribeConversation(conversationId: string, fn: () => void) {
      return realtime.subscribe((signal) => {
        if (signal.kind !== 'event') return
        const event = signal.event
        if (event.type === 'access.changed') fn()
        else if ((event.type === 'MESSAGE_CREATE' || event.type === 'MESSAGE_UPDATE') && !businessChanged(event) && event.conversation_id === conversationId) heard(event.event_id, fn)
      })
    },
    /** Keeps the connection in the workspace on screen. The conversation the reader has just left closes for its list. */
    useConnection({ pathname, url, levels, organizationId, userId, sessionId, covered, dismiss }: ShellState) {
      useEffect(() => {
        if (covered) return
        access = { slug: dashboardOrganizationSlug(pathname), organizationId }
        // The browser's page can open before its session is read; the apps draw a dashboard only for the session they hold.
        realtime.scope(socketPath(pathname, userId, Platform.OS === 'web' && sessionId === undefined), sessionId)
      }, [pathname, organizationId, userId, sessionId, covered])
      useEffect(() => covered ? undefined : realtime.subscribe((signal) => {
        if (signal.kind !== 'event' || signal.event.type !== 'CONVERSATION_LEAVE' || signal.event.user_id !== userId) return
        // The open conversation and the mailbox list it was opened from are levels of the route table, whichever mailbox that is.
        const open = levels.findIndex(level => level.id === CONVERSATION_LEVEL_ID || level.id === 'account-message')
        if (open <= 0 || decodeURIComponent(levels[open]!.path.split('/').at(-1)!) !== signal.event.conversation_id) return
        // A canceled lease's conversation stays on screen for its signer: its document now says the request was canceled.
        if (signal.event.lease_cancelled && levels[open]!.id === 'account-message') {
          changeDocuments({ documents: levels.slice(open - 1).map(level => level.documentPath) })
          if (levels.length > open + 1) dismiss(levels[open]!.path)
          return
        }
        dismiss(levels[open - 1]!.path + (url.includes('?') ? url.slice(url.indexOf('?')) : ''))
      }), [url, levels, userId, covered, dismiss])
    },
  }
}

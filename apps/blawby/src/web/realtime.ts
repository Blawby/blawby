import { isDashboardInvalidation, type DashboardInvalidation } from '../../../../shared/dashboard-invalidations'
import { dashboardInitialUnread, type DashboardPage } from '../../../../shared/dashboard-first-paint'
import { dashboardOrganizationSlug } from '../../../../utils/dashboard-path'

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

const CONNECT_TIMEOUT_MS = 8_000
const HEARTBEAT_INTERVAL_MS = 20_000
const HEARTBEAT_TIMEOUT_MS = 8_000

/** The dashboard's realtime connection. `organizationId` is the business of the route's context, null on the account's own screens. */
export function createRealtime(organizationId: () => string | null): Realtime {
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
    if (stopped || reconnectTimer || !path || !window.navigator.onLine) return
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
    if (document.hidden) return
    healthTimer = setTimeout(() => {
      if (socket !== activeSocket || activeSocket.readyState !== WebSocket.OPEN) return
      activeSocket.send('ping')
      healthTimer = setTimeout(() => failConnection(activeSocket), HEARTBEAT_TIMEOUT_MS)
    }, HEARTBEAT_INTERVAL_MS)
  }

  function connect() {
    if (stopped || !path || !window.navigator.onLine) return
    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return

    clearReconnectTimer()
    clearHealthTimer()
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    receivedAccessChange = false
    const nextSocket = new WebSocket(`${scheme}//${window.location.host}${path}`)
    socket = nextSocket
    setStatus('connecting')
    if (!document.hidden) healthTimer = setTimeout(() => failConnection(nextSocket), CONNECT_TIMEOUT_MS)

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
          emit({ kind: 'event', event: { type: 'access.changed', organization_id: organization, event_id: crypto.randomUUID(), occurred_at: new Date().toISOString() } })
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
    if (document.hidden || stopped || !path) return
    if (socket?.readyState === WebSocket.OPEN) scheduleHeartbeat(socket)
    else if (socket?.readyState === WebSocket.CONNECTING) {
      const activeSocket = socket
      healthTimer = setTimeout(() => failConnection(activeSocket), CONNECT_TIMEOUT_MS)
    } else connect()
  }

  window.addEventListener('offline', handleOffline)
  window.addEventListener('online', handleOnline)
  document.addEventListener('visibilitychange', handleVisibilityChange)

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
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      clearReconnectTimer()
      clearHealthTimer()
      socket?.close(1000, 'Dashboard closed')
      socket = null
      setStatus('closed')
      listeners.clear()
    },
  }
}

export interface Unread {
  /** The shell's reader, its business (the route's, otherwise Better Auth's active organization) and the dashboard path on screen. */
  scope(reader: string | undefined, organizationId: string | null, path: string): void
  /** `ShellProps.unread`: a mailbox that could not be read is marked as such, never shown stale. */
  value(): boolean | 'unavailable'
  /** `host.loaded`: an inbox says whether its mailbox holds something unread. */
  loaded(hasUnread: boolean | undefined): void
  refresh(): Promise<void>
  subscribe(listener: () => void): () => void
  close(): void
}

/** The business context the page's HTML carries (`loadDashboardContext`), as far as the Messages dot reads it. */
function pageContext(context: unknown): { organization_id: string; user_id: string; has_unread: boolean | 'unavailable' } | null {
  if (context === null || context === undefined) return null
  const value = context as { organization?: { id?: unknown; userId?: unknown }; has_unread?: unknown }
  if (typeof value.organization?.id !== 'string' || typeof value.organization.userId !== 'string' || (typeof value.has_unread !== 'boolean' && value.has_unread !== 'unavailable')) {
    throw new Error('The dashboard page carries an invalid business context')
  }
  return { organization_id: value.organization.id, user_id: value.organization.userId, has_unread: value.has_unread }
}

/**
 * The Messages dot: whether the reader's Current mailbox holds an unread conversation, per workspace and independent of list filters, read with the
 * inbox's own list. The page's HTML answers first; the connection's message events, a change of access and a reconnect read it again.
 */
export function createUnread(realtime: Realtime, request: (path: string) => Promise<unknown>, page: DashboardPage | null): Unread {
  let initialContext = pageContext(page?.context)
  let first = page?.paint?.account_shell
  const inboxes = new Map<string, boolean | 'unavailable' | null>()
  const personals = new Map<string, boolean | null>()
  const listeners = new Set<() => void>()
  let reader: string | undefined
  let orgId: string | null = null
  let path = ''
  let scoped = false
  let error: unknown = null
  let revision = 0
  let queued = false
  let active = false
  let readConnectionEpoch = 0
  let shown: boolean | 'unavailable' | undefined

  const inboxKey = () => JSON.stringify([reader, orgId])
  const personalMessages = () => /^\/dashboard\/account\/messages(?:\/|$)/.test(path)
  const inboxRoute = () => personalMessages() || (dashboardOrganizationSlug(path) !== null && path.split('/')[3] === 'messages')
  const value = (): boolean | 'unavailable' => error || realtime.status() === 'failed' ? 'unavailable'
    : ((orgId && !personalMessages() ? inboxes.get(inboxKey()) : personals.get(reader ?? '')) ?? false)
  // A business page's HTML answers for the reader and business it was read for, so the first draw already shows its dot: scoping to them once the
  // shell has drawn then changes nothing on screen.
  if (initialContext) {
    reader = initialContext.user_id
    orgId = initialContext.organization_id
    path = location.pathname
    inboxes.set(inboxKey(), dashboardInitialUnread(page))
  } else if (first) {
    reader = first.user_id
    personals.set(reader, first.unread.account_has_unread)
  }
  function notify() {
    const next = value()
    if (next === shown) return
    shown = next
    for (const listener of listeners) listener()
  }
  const setInbox = (next: boolean | 'unavailable' | null) => { inboxes.set(inboxKey(), next); notify() }
  const setPersonal = (next: boolean | null) => { personals.set(reader ?? '', next); notify() }
  const setError = (next: unknown) => { error = next; notify() }

  async function refresh() {
    revision++
    if (active) return
    active = true
    try {
      let started: number
      do {
        started = revision
        const workspace = orgId
        if (!reader || inboxRoute()) break
        readConnectionEpoch = realtime.reconnectEpoch()
        try {
          const [raw, { unreadMailboxesSchema }] = await Promise.all([
            request('/api/messages?view=unread'),
            import('../../../../shared/unread-mailboxes'),
          ])
          const response = unreadMailboxesSchema.parse(raw)
          if (started === revision && workspace === orgId && !inboxRoute()) {
            setPersonal(response.account_has_unread)
            if (workspace) {
              const mailbox = response.organizations.find(row => row.organization_id === workspace)
              if (!mailbox) throw new Error('The current workspace is missing from the unread mailboxes')
              setInbox(mailbox.has_unread)
            }
          }
          if (started === revision) setError(null)
        } catch (cause) {
          if (started === revision) setError(cause)
        }
      } while (started !== revision)
    } finally {
      active = false
    }
  }

  function rescope() {
    revision++
    setError(null)
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (reader && initialContext?.user_id === reader && initialContext.organization_id === orgId) {
        setInbox(initialContext.has_unread)
        readConnectionEpoch = realtime.reconnectEpoch()
        initialContext = null
        return
      }
      // An account page's HTML carries the mailboxes it was read for.
      const mailbox = orgId ? first?.unread.organizations.find(row => row.organization_id === orgId) : undefined
      if (first && reader === first.user_id && !inboxRoute() && (!orgId || mailbox)) {
        setPersonal(first.unread.account_has_unread)
        if (mailbox) setInbox(mailbox.has_unread)
        readConnectionEpoch = realtime.reconnectEpoch()
        first = undefined
        return
      }
      first = undefined
      void refresh()
    })
  }

  const stop = realtime.subscribe((signal) => {
    if (signal.kind === 'status') notify()
    else if (signal.kind === 'reconnect') {
      if (signal.epoch > readConnectionEpoch) void refresh()
    } else if (signal.kind === 'access_ended') {
      revision++
      setPersonal(null)
    } else {
      const event = signal.event
      if (orgId && !personalMessages() && event.organization_id !== orgId) return
      if (event.type === 'MESSAGE_UPDATE' && event.scheduled) return
      if ((event.type === 'MESSAGE_ACK' || event.type === 'CONVERSATION_LEAVE') && event.user_id !== reader) return
      if (event.type === 'access.changed') setInbox(null)
      if (['MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_ACK', 'CONVERSATION_LEAVE', 'access.changed'].includes(event.type)) void refresh()
    }
  })

  return {
    scope(nextReader, nextOrganizationId, nextPath) {
      const wasInboxRoute = inboxRoute()
      const changed = !scoped || nextReader !== reader || nextOrganizationId !== orgId
      reader = nextReader
      orgId = nextOrganizationId
      path = nextPath
      scoped = true
      if (changed || inboxRoute() !== wasInboxRoute) rescope()
      else notify()
    },
    value,
    loaded(hasUnread) {
      if (typeof hasUnread !== 'boolean') return
      if (dashboardOrganizationSlug(path)) setInbox(hasUnread)
      else setPersonal(hasUnread)
    },
    refresh,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close() {
      stop()
      listeners.clear()
    },
  }
}

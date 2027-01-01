import { widthNow } from '@blawby/dashboard/native'
import { dashboardInitialUnread, type DashboardPage } from '../../../shared/dashboard-first-paint'
import { paintedLevels, resolveDashboardLevels } from '../../../shared/dashboard-route'
import type { UnreadMailboxes } from '../../../shared/unread-mailboxes'
import { dashboardOrganizationSlug } from '../../../utils/dashboard-path'
import type { Realtime } from './realtime'

export interface Unread {
  /** The shell's reader, its business (the route's, otherwise Better Auth's active organization), the dashboard path on screen and the mailboxes the read that opened the shell found. */
  scope(reader: string | undefined, organizationId: string | null, path: string, mailboxes?: UnreadMailboxes): void
  /** `ShellProps.unread`: a mailbox that could not be read is marked as such, never shown stale. */
  value(): boolean | 'unavailable'
  /** `host.answered`: an inbox just read says whether its mailbox holds something unread. */
  answered(hasUnread: boolean | undefined): void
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
 * inbox's own list. On the web the page's HTML answers first; the connection's message events, a change of access and a reconnect read it again.
 */
export function createUnread(realtime: Realtime, request: (path: string) => Promise<unknown>, page: DashboardPage | null): Unread {
  let initialContext = pageContext(page?.context)
  let first: { user_id: string; unread: UnreadMailboxes } | undefined = page?.paint?.account_shell
  let opened: UnreadMailboxes | undefined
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
  // The inbox on screen reads the dot with its own list. Leaving before it has answered a change still owes that read.
  let owed = false
  let shown: boolean | 'unavailable' | undefined

  const inboxKey = () => JSON.stringify([reader, orgId])
  // A phone can open a conversation without drawing the inbox that supplies the dot.
  const inboxReadsBadge = () => paintedLevels(resolveDashboardLevels(path), widthNow('lg')).some(level => level.id === (orgId ? 'organization-messages' : 'account-messages'))
  const value = (): boolean | 'unavailable' => error || realtime.status() === 'failed' ? 'unavailable'
    : ((orgId ? inboxes.get(inboxKey()) : personals.get(reader ?? '')) ?? false)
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
        if (!reader) break
        if (inboxReadsBadge()) { owed = true; break }
        owed = false
        readConnectionEpoch = realtime.reconnectEpoch()
        try {
          if (workspace) {
            const response = await request(`/api/messages?view=unread&organization_id=${encodeURIComponent(workspace)}`) as { has_unread?: unknown } | null
            if (typeof response?.has_unread !== 'boolean') throw new Error('The workspace unread response must contain a boolean has_unread')
            if (started === revision) setInbox(response.has_unread)
          } else {
            const [raw, { unreadMailboxesSchema }] = await Promise.all([
              request('/api/messages?view=unread'),
              import('../../../shared/unread-mailboxes'),
            ])
            const response = unreadMailboxesSchema.parse(raw)
            if (started === revision && !inboxReadsBadge()) setPersonal(response.account_has_unread)
          }
          if (started === revision) setError(null)
        } catch (cause) {
          if (started === revision) { owed = true; setError(cause) }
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
      // An account page's HTML, and in the apps the read that opened the shell, carry the reader's mailboxes.
      const mailbox = orgId ? first?.unread.organizations.find(row => row.organization_id === orgId) : undefined
      if (first && reader === first.user_id && !inboxReadsBadge() && (!orgId || mailbox)) {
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
      if (orgId && event.organization_id !== orgId) return
      if (event.type === 'MESSAGE_UPDATE' && event.scheduled) return
      if ((event.type === 'MESSAGE_ACK' || event.type === 'CONVERSATION_LEAVE') && event.user_id !== reader) return
      if (event.type === 'access.changed') setInbox(null)
      if (['MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_ACK', 'CONVERSATION_LEAVE', 'access.changed'].includes(event.type)) void refresh()
    }
  })

  return {
    scope(nextReader, nextOrganizationId, nextPath, mailboxes) {
      if (nextReader && mailboxes && mailboxes !== opened) first = { user_id: nextReader, unread: opened = mailboxes }
      const wasInInbox = inboxReadsBadge()
      const changed = !scoped || nextReader !== reader || nextOrganizationId !== orgId
      reader = nextReader
      orgId = nextOrganizationId
      path = nextPath
      scoped = true
      if (changed) rescope()
      else if (owed && wasInInbox && !inboxReadsBadge()) void refresh()
      else {
        // The inbox's own read is the newer one.
        if (!wasInInbox && inboxReadsBadge()) revision++
        notify()
      }
    },
    value,
    answered(hasUnread) {
      if (typeof hasUnread !== 'boolean') return
      if (inboxReadsBadge()) { error = null; owed = false }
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

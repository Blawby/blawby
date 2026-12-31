import { useEffect, useSyncExternalStore } from 'react'
import type { ShellWorkspace } from '@blawby/dashboard/native'
import { api } from './api'
import { authClient } from './auth'
import { reportExpoError } from './error-report'
import { readDashboardPage } from './page'
import type { UnreadMailboxes } from '../../../shared/unread-mailboxes'
import { dashboardPageWorkspaces } from '../../../shared/dashboard-first-paint'

interface Workspaces { personal_workspace: ShellWorkspace; organizations: Array<{ id: string; slug: string; has_today_work: boolean; workspace: ShellWorkspace }>; unread?: UnreadMailboxes }
interface Held { workspaces?: Workspaces; failure?: { cause: unknown } }

export function requestWorkspaces(signal?: AbortSignal, unread = false): Promise<Workspaces> {
  return api('/api/account/organizations' + (unread ? '?unread=true' : ''), 'GET', undefined, signal) as Promise<Workspaces>
}

// The one read of the signed-in person's businesses, whoever draws it. It belongs to one session: another person's sign-in starts its own.
let held: Held = { workspaces: dashboardPageWorkspaces(readDashboardPage()) }
let holder: string | undefined
let pending: Promise<Workspaces> | undefined
const NONE: Held = {}
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function hold(next: Held) {
  held = next
  for (const listener of listeners) listener()
}

/**
 * Read the businesses again. What is on screen stays until the answer, and a newer read replaces this one. A failure is only reported, unless the
 * next screen needs the newly joined business: then that screen says it could not load and offers to try again.
 */
export async function readWorkspaces(reason?: 'joined' | 'opened'): Promise<void> {
  // Better Auth activates the new membership. Read past the old session cookie before loading the updated list.
  if (reason === 'joined') await authClient.getSession({ query: { disableCookieCache: true } }, { throw: true })
  // The shell a first read opens draws its Messages dot from it.
  const reading = pending = requestWorkspaces(undefined, reason === 'opened')
  try {
    const workspaces = await reading
    if (pending === reading) hold({ workspaces })
  } catch (cause) {
    if (pending !== reading) return
    if (held.workspaces && reason !== 'joined') void reportExpoError(cause, 'Dashboard background refresh')
    else hold({ failure: { cause } })
  } finally {
    if (pending === reading) pending = undefined
  }
}

/** What a business's Today or Tasks just answered about its dot. */
export function readTodayWork(organizationId: string, work: boolean) {
  const { workspaces } = held
  if (!workspaces?.organizations.some(({ id, has_today_work }) => id === organizationId && has_today_work !== work)) return
  hold({ workspaces: { ...workspaces, organizations: workspaces.organizations.map(entry => entry.id === organizationId ? { ...entry, has_today_work: work } : entry) } })
}

function load() {
  if (held.failure) hold({})
  void readWorkspaces('opened')
}

/**
 * The workspace a route is in: the business its address names, otherwise Better Auth's active organization. Account settings is one page at one
 * URL, and someone who opens it from their business is still in their business; their own workspace is reached by switching to it.
 */
export function useWorkspace(org: string | null, session: { id: string; activeOrganizationId?: string | null } | undefined) {
  const id = session?.id
  const { workspaces, failure } = useSyncExternalStore(subscribe, () => holder === undefined || holder === id ? held : NONE)
  useEffect(() => {
    if (!id) return
    if (holder !== undefined && holder !== id) { pending = undefined; held = NONE }
    holder = id
    if (!held.workspaces && !pending) load()
  }, [id])
  const business = workspaces?.organizations.find(organization => org ? organization.slug === org : organization.id === session?.activeOrganizationId)
  const workspace = business ? business.workspace : org === null ? workspaces?.personal_workspace : undefined
  return { workspace, business, routed: org ? business : undefined, ready: Boolean(workspaces), mailboxes: workspaces?.unread, failure, chrome: workspaces?.personal_workspace.chrome, load }
}

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ShellWorkspace } from '@blawby/dashboard/native'
import { api } from './api'
import { readDashboardPage } from './page'
import { dashboardPageWorkspaces } from '../../../shared/dashboard-first-paint'

interface Workspaces { personal_workspace: ShellWorkspace; organizations: Array<{ id: string; slug: string; has_today_work: boolean; workspace: ShellWorkspace }> }

let read: Promise<Workspaces> | undefined
const first: Workspaces | undefined = dashboardPageWorkspaces(readDashboardPage())
if (first) read = Promise.resolve(first)

export function invalidateWorkspaceRead() {
  read = undefined
}

/**
 * The workspace a route is in: the business its address names, otherwise Better Auth's active organization. Account settings is one page at one
 * URL, and someone who opens it from their business is still in their business; their own workspace is reached by switching to it.
 */
export function useWorkspace(org: string | null, activeOrganizationId: string | null | undefined) {
  const [workspaces, setWorkspaces] = useState<Workspaces | undefined>(first)
  const [failure, setFailure] = useState<{ cause: unknown }>()
  function load() {
    setFailure(undefined)
    const pending = read ??= api('/api/account/organizations') as Promise<Workspaces>
    pending.then(setWorkspaces, (cause: unknown) => {
      if (read === pending) read = undefined
      setFailure({ cause })
    })
  }
  useEffect(load, [])
  const business = workspaces?.organizations.find(organization => org ? organization.slug === org : organization.id === activeOrganizationId)
  const workspace = business ? business.workspace : org === null ? workspaces?.personal_workspace : undefined
  return { workspace, business, routed: org ? business : undefined, ready: Boolean(workspaces), failure, chrome: workspaces?.personal_workspace.chrome, load }
}

// What each business's Today or Tasks said last, which outdates what the shell was read with.
const todayWork = new Map<string, boolean>()
const todayWorkListeners = new Set<() => void>()

/** The Today dot: whether the reader has work overdue or due today in this business. */
export function useTodayWork(business: Workspaces['organizations'][number] | undefined) {
  return useSyncExternalStore((listener) => { todayWorkListeners.add(listener); return () => { todayWorkListeners.delete(listener) } },
    () => business ? todayWork.get(business.id) ?? business.has_today_work : false)
}

export function readTodayWork(organizationId: string, work: boolean) {
  todayWork.set(organizationId, work)
  for (const listener of todayWorkListeners) listener()
}

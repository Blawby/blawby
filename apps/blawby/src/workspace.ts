import { useEffect, useState } from 'react'
import type { ShellWorkspace } from '@blawby/dashboard/native'
import { api } from './api'
import { readDashboardPage } from './page'

interface Workspaces { personal_workspace: ShellWorkspace; organizations: Array<{ id: string; slug: string; workspace: ShellWorkspace }> }

/** The workspaces the page was served with: a business's context carries them, an account page's first paint has its own. */
function pageWorkspaces(): Workspaces | undefined {
  const page = readDashboardPage()
  const context = page?.context as { workspaces: Workspaces['organizations']; personal_workspace: ShellWorkspace } | null | undefined
  if (context) return { personal_workspace: context.personal_workspace, organizations: context.workspaces }
  const paint = page?.paint
  if (paint?.account_shell) return { personal_workspace: paint.personal_workspace, organizations: paint.account_shell.workspaces }
  return undefined
}

let read: Promise<Workspaces> | undefined
const first = pageWorkspaces()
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

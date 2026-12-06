import { useEffect, useState } from 'react'
import type { WorkspaceTabsDescription } from '@blawby/dashboard/native'
import { api } from './host'

interface Workspaces { personal_workspace: WorkspaceTabsDescription; organizations: Array<{ slug: string; workspace: WorkspaceTabsDescription }> }

let read: Promise<Workspaces> | undefined

/** The tabs of the workspace a route belongs to (a business by its slug, or the person's own), as the server describes them. */
export function useWorkspace(org: string | null | undefined) {
  const [workspaces, setWorkspaces] = useState<Workspaces>()
  const [error, setError] = useState('')
  useEffect(() => {
    read ??= api('/api/account/organizations') as Promise<Workspaces>
    read.then(setWorkspaces, (cause: Error) => { read = undefined; setError(cause.message) })
  }, [])
  const workspace = org === undefined ? undefined : org === null ? workspaces?.personal_workspace : workspaces?.organizations.find(organization => organization.slug === org)?.workspace
  return { workspace, error }
}

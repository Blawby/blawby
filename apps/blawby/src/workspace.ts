import { useEffect, useState } from 'react'
import type { ShellWorkspace } from '@blawby/dashboard/native'
import { api } from './host'

interface Workspaces { personal_workspace: ShellWorkspace; organizations: Array<{ id: string; slug: string; workspace: ShellWorkspace }> }

let read: Promise<Workspaces> | undefined

/** The workspace a route belongs to (a business by its slug, or the person's own), as the server describes them. */
export function useWorkspace(org: string | null) {
  const [workspaces, setWorkspaces] = useState<Workspaces>()
  const [error, setError] = useState('')
  useEffect(() => {
    read ??= api('/api/account/organizations') as Promise<Workspaces>
    read.then(setWorkspaces, (cause: Error) => { read = undefined; setError(cause.message) })
  }, [])
  const business = org ? workspaces?.organizations.find(organization => organization.slug === org) : undefined
  const workspace = org === null ? workspaces?.personal_workspace : business?.workspace
  return { workspace, organizationId: business?.id, ready: Boolean(workspaces), error }
}

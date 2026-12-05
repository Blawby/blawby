import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { authClient } from './auth'
import { host } from './host'
import { dashboardDocumentReferenceSchema as documentReferenceSchema } from '../../../../shared/dashboard-presentation'

const sectionSchema = z.object({ id: z.string(), label: z.string(), to: z.string(), document: documentReferenceSchema })
const workspaceSchema = z.object({ label: z.string(), sections: z.array(sectionSchema) })
const workspacesSchema = z.object({
  organizations: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string(), workspace: workspaceSchema })),
  personal_workspace: workspaceSchema,
  workspace_picker: z.object({ label: z.string() }),
})
export type Section = z.infer<typeof sectionSchema>
interface Workspace { sections: Record<string, Section>; organizationsLabel: string }

const Context = createContext<Workspace | undefined>(undefined)
export const useWorkspace = () => {
  const value = useContext(Context)
  if (!value) throw new Error('No workspace is loaded')
  return value
}

/** The signed-in account's active workspace (Better Auth's active organization) and the sections the server gives it. */
export function WorkspaceProvider({ children, failed, loading }: { children: React.ReactNode; failed(message: string): React.ReactNode; loading: React.ReactNode }) {
  const session = authClient.useSession()
  const activeOrganizationId = session.data?.session.activeOrganizationId ?? null
  const [workspaces, setWorkspaces] = useState<z.infer<typeof workspacesSchema>>()
  const [error, setError] = useState('')
  const latest = useRef(0)
  const read = useCallback(async () => {
    const mine = ++latest.current
    try {
      const value = workspacesSchema.parse(await host.request('/api/account/organizations?view=workspaces'))
      if (latest.current === mine) { setWorkspaces(value); setError('') }
    } catch (cause) { if (latest.current === mine) setError(cause instanceof Error ? cause.message : String(cause)) }
  }, [])
  useEffect(() => { void read() }, [read, activeOrganizationId])
  useEffect(() => host.subscribeRefresh(() => void read()), [read])
  const value = useMemo(() => {
    if (!workspaces) return undefined
    const active = workspaces.organizations.find(organization => organization.id === activeOrganizationId)?.workspace ?? workspaces.personal_workspace
    return { sections: Object.fromEntries(active.sections.map(section => [section.id, section])), organizationsLabel: workspaces.workspace_picker.label }
  }, [workspaces, activeOrganizationId])
  if (error) return <>{failed(error)}</>
  if (!value) return <>{loading}</>
  return <Context.Provider value={value}>{children}</Context.Provider>
}

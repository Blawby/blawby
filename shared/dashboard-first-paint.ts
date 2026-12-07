import type { WorkspaceDescription } from '../utils/workspace-description'

/**
 * What the server reads for a dashboard URL's first paint and sends in its HTML, so the browser draws without asking for any of it: the reader's
 * Better Auth session, their account and personal workspace, and the document of every pane of the URL and of the URLs its screens open on arrival.
 */
export interface DashboardFirstPaint {
  url: string
  opened: string[]
  session: unknown
  account: { name: string; image: string | null }
  personal_workspace: WorkspaceDescription
  documents: Record<string, unknown>
}

/** The element of a dashboard page's HTML that carries its Nuxt payload data: the first paint and the business's context, by their payload keys. */
export const DASHBOARD_PAYLOAD_ELEMENT = 'dashboard-payload'
export const FIRST_PAINT_KEY = 'dashboard:first-paint'
/** The key a business's context is stored under in the payload. */
export const dashboardContextKey = (orgSlug: string | null) => orgSlug ? `dashboard:context:${orgSlug}` : 'dashboard:context:unscoped'

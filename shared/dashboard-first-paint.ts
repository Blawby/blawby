import type { WorkspaceDescription } from '../utils/workspace-description'
import type { UnreadMailboxes } from './inbox-screen'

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
  /** An account page's workspaces and unread mailboxes, read for `user_id`; a business's page has them in its context. */
  account_shell?: { user_id: string; workspaces: Array<{ id: string; name: string; slug: string; image_url: string | null; workspace: WorkspaceDescription }>; unread: UnreadMailboxes }
}

/** What a dashboard page's HTML carries for the app: Nuxt state by its `useState` key, and payload data (the first paint, the business's context) by key. */
export interface DashboardPayload {
  state: Record<string, unknown>
  data: Record<string, unknown>
}

/** The element of a dashboard page's HTML that carries its `DashboardPayload`. */
export const DASHBOARD_PAYLOAD_ELEMENT = 'dashboard-payload'
export const FIRST_PAINT_KEY = 'dashboard:first-paint'
/** The dashboard surface's stylesheet (build/public-surface-css.json): the layout declares it and the page's HTML links it, one cached file. */
export const DASHBOARD_STYLESHEET = '/_nuxt/surfaces/dashboard.css'
/** The key a business's context is stored under in the payload. */
export const dashboardContextKey = (orgSlug: string | null) => orgSlug ? `dashboard:context:${orgSlug}` : 'dashboard:context:unscoped'

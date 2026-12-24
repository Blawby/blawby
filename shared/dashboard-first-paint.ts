import type { ShellWorkspace } from '../apps/dashboard/src/host'
import type { UnreadMailboxes } from './unread-mailboxes'
import type { dashboardAppWords } from './dashboard-app-words'
import type { CatalogScreenDocument } from './catalog-screen'

/**
 * What the server reads for a dashboard URL's first paint and sends in its HTML, so the browser draws without asking for any of it: the reader's
 * Better Auth session, their account and personal workspace, and the document of every pane of the URL and of the URLs its screens open on arrival.
 */
export interface DashboardFirstPaint {
  url: string
  opened: string[]
  session: unknown
  account: { name: string; image: string | null }
  personal_workspace: ShellWorkspace
  documents: Record<string, unknown>
  /** An account page's workspaces and unread mailboxes, read for `user_id`; a business's page has them in its context. */
  account_shell?: { user_id: string; workspaces: Array<{ id: string; name: string; slug: string; image_url: string | null; has_today_work: boolean; workspace: ShellWorkspace }>; unread: UnreadMailboxes }
}

export type DashboardNotFound = 'business' | 'page'
export type DashboardUnavailable = DashboardNotFound | 'read' | 'forbidden'

/** A refused document may supply customer-facing wording and a Back destination. */
export interface DashboardRefusalDetails { title?: string; detail?: string; return_to?: string }

export function dashboardRefusalDetails(data: unknown): DashboardRefusalDetails {
  const refusal = data as { title?: unknown; detail?: unknown; return_to?: unknown } | null | undefined
  return {
    ...typeof refusal?.title === 'string' && { title: refusal.title },
    ...typeof refusal?.detail === 'string' && { detail: refusal.detail },
    ...typeof refusal?.return_to === 'string' && { return_to: refusal.return_to },
  }
}

export function dashboardUnavailable(status: number, code: unknown): DashboardUnavailable {
  if ((status === 403 || status === 404) && code === 'ORGANIZATION_NOT_FOUND') return 'business'
  if (status === 403) return 'page'
  if (status === 404) return 'page'
  return 'read'
}

/** What a dashboard page's HTML carries for the app: the business's context (`loadDashboardContext`) when the URL is a business's, and the first paint. */
export interface DashboardPage {
  context: unknown
  app_words: ReturnType<typeof dashboardAppWords>
  paint?: DashboardFirstPaint
  unavailable?: { url: string; state: DashboardUnavailable } & DashboardRefusalDetails
  read_failure?: { title: string; image: string; retry_label: string }
  /** The public half of the Worker's web push key; null where web push is not configured. */
  vapid_public_key: string | null
}

/** The mailbox state available before the live connection has answered. */
export function dashboardInitialUnread(page: DashboardPage | null): boolean | 'unavailable' {
  const business = page?.context as { has_unread?: unknown } | null | undefined
  const unread = business?.has_unread
  return typeof unread === 'boolean' || unread === 'unavailable' ? unread : page?.paint?.account_shell?.unread.account_has_unread ?? false
}

/** Each workspace the page was served with, its Today dot included: a business's context carries them, an account page's first paint has its own. */
export function dashboardPageWorkspaces(page: DashboardPage | null) {
  const context = page?.context as { workspaces: NonNullable<DashboardFirstPaint['account_shell']>['workspaces']; personal_workspace: ShellWorkspace } | null | undefined
  if (context) return { personal_workspace: context.personal_workspace, organizations: context.workspaces }
  const paint = page?.paint
  return paint?.account_shell ? { personal_workspace: paint.personal_workspace, organizations: paint.account_shell.workspaces } : undefined
}

/** The tab and its workspace use the same format on the first paint and after navigation. */
export function dashboardTabTitle(title?: string, organization?: string) {
  const scope = organization ?? 'Blawby'
  return title ? `${title} · ${scope}` : scope
}

export function dashboardDocumentTitle(document: unknown): string | undefined {
  const head = document as { title?: unknown; screen?: { title?: unknown }; labels?: { performance?: unknown } } | null | undefined
  const title = head?.screen?.title ?? head?.title ?? head?.labels?.performance
  return typeof title === 'string' ? title : undefined
}

/** The element of a dashboard page's HTML that carries its `DashboardPage`. */
export const DASHBOARD_PAYLOAD_ELEMENT = 'dashboard-payload'

export function calendarHomesOperation(document: unknown) {
  const operation = (document as Pick<CatalogScreenDocument, 'business_calendar'> | null | undefined)?.business_calendar?.operation
  return operation?.kind === 'inventory' && operation.mode === 'homes' ? operation : undefined
}

/** A Calendar whose document already carries the homes grid draws it without the catalog renderer. */
export function calendarDocumentRenderers(document: unknown): readonly ('all_homes' | 'catalog' | 'places')[] {
  if (calendarHomesOperation(document)) return ['all_homes']
  const operation = (document as Pick<CatalogScreenDocument, 'business_calendar'> | null | undefined)?.business_calendar?.operation
  return operation?.kind === 'inventory' && operation.places ? ['catalog', 'places'] : ['catalog']
}

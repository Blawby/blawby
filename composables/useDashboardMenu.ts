import { dashboardPersonalWorkspaceKey, dashboardScopeHeaderModelKey, dashboardWorkspaceLinksKey } from '~/lib/components/workspace/dashboard/dashboardScopeHeaderContext'
import type { DashboardWorkspaceLink } from '~/composables/useDashboardOrganization'
import { authClient } from '~/lib/auth-client'
import { buildLoginUrl } from '~/shared/auth/return-target'
import type { WorkspaceDescription } from '~/utils/workspace-description'
import { useMediaQuery } from '@vueuse/core'

/**
 * Inline commit footers replace the phone's tab bar. A leaf drawer covers the
 * existing shell instead, preserving the size and scroll of its parent.
 */
export function useDashboardInlineFooters() {
  return useState<number>('dashboard-inline-footers', () => 0)
}

/**
 * Whether the window is at or above one of the theme's breakpoints, read from
 * the same `--breakpoint-*` the `md:` and `lg:` variants compile from, so
 * script and CSS cannot disagree about where a width begins.
 */
export function useDashboardBreakpoint(name: 'md' | 'lg') {
  return useMediaQuery(() => {
    const breakpoint = getComputedStyle(document.documentElement).getPropertyValue(`--breakpoint-${name}`).trim()
    if (!breakpoint) throw createError({ statusCode: 500, statusMessage: `Dashboard breakpoint ${name} is not configured.`, fatal: true })
    return `(min-width: ${breakpoint})`
  })
}

/**
 * Whether there is a second column. Tailwind's `lg`, the one width at which an
 * index and its open child sit side by side and an index opens its first child
 * on arrival rather than sitting beside an empty pane. One reading, shared by
 * the two shells, so the redirect and the layout cannot disagree.
 */
export function useDashboardPane() {
  return useDashboardBreakpoint('lg')
}

export function useDashboardMenu(workspaceLinks?: ComputedRef<readonly DashboardWorkspaceLink[]>, personalDocument?: ComputedRef<WorkspaceDescription | undefined>) {
  const scopeHeaderModel = inject(dashboardScopeHeaderModelKey, null)
  const session = authClient.useSession()
  const organizations = workspaceLinks ?? inject(dashboardWorkspaceLinksKey, null)

  /**
   * The shell — tabs, Menu, where a destination exits to — is the
   * organization's whenever there is one: the route's, otherwise Better Auth's
   * active organization. Account settings is one user page at one URL, and a
   * lawyer who opens it from their firm is still in their firm: its Calendar
   * and Messages stay the firm's. Personal — the buyer's Today, Calendar and
   * Messages — is only ever reached by switching to it, which sets the active
   * organization to none. Opening a page never changes it.
   */
  const dashboard = useDashboardOrganization()
  const activeOrganizationId = computed(() => (session.value.data?.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId ?? null)
  const organization = computed(() => {
    const routed = dashboard.organization.value
    if (routed) return { id: routed.id, slug: routed.slug, name: routed.name, workspace: routed.workspace }
    return organizations?.value.find(candidate => candidate.id === activeOrganizationId.value) ?? null
  })
  const personalWorkspace = personalDocument ?? inject(dashboardPersonalWorkspaceKey, null)
  const personal = computed(() => !organization.value)

  /** The Menu tab: the organization's launcher, or the account's. */
  const menuPageTo = computed(() => (organization.value?.workspace ?? personalWorkspace?.value)?.sections.find(section => section.id === 'menu')?.to ?? null)

  async function endSession(destination: string) {
    await authClient.signOut({}, { throw: true })
    // A full load: nothing of the signed-out account's screens, sockets or cached session stays in the page.
    await navigateTo(destination, { external: true })
  }

  /** Ends the session. The next sign-in opens that person's own start, not the screen the last one left. */
  async function logOut() {
    await endSession('/login')
  }

  async function reauthenticate(redirect: string) {
    await endSession(buildLoginUrl({ redirect }))
  }

  /** Organization switcher. */
  const scopeModel = computed(() => scopeHeaderModel?.value ?? null)

  return { menuPageTo, scopeModel, logOut, reauthenticate, personal, organization, activeOrganizationId }
}

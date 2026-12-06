<template>
  <UApp portal="#dashboard-overlays" :locale="uiLocale">
    <div class="platform-theme" data-surface="dashboard" :style="navigationStyle" :data-banner="banner ? '' : undefined">
    <!-- Outside the fixed panel group, with the same theme and stack for drawers and their pickers. -->
    <div id="dashboard-overlays" class="relative z-50" />
    <div v-if="impersonatedBy" class="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 sm:left-1/2 sm:right-auto sm:w-1/3 sm:-translate-x-1/2 sm:px-0">
      <div class="pointer-events-auto flex w-full max-w-full flex-wrap items-center justify-center gap-3 rounded-t-2xl border border-warning/40 border-b-0 bg-default px-6 py-4 shadow-[0_-4px_24px_rgba(0,0,0,0.15)]">
        <span class="relative flex size-2 shrink-0">
          <span class="absolute inline-flex h-full w-full animate-ping rounded-full bg-warning opacity-75" />
          <span class="relative inline-flex size-2 rounded-full bg-warning" />
        </span>
        <span class="min-w-0 truncate text-sm font-medium text-highlighted"> <i18n-t keypath="cms.impersonating_content_1" scope="global"><template #content_1><span class="font-semibold">{{ sessionData?.user?.email }}</span></template></i18n-t>
        </span>
        <span v-if="impersonationError" class="text-xs text-error font-medium">{{ impersonationError }}</span>
        <UButton size="xs" color="warning" variant="soft" :loading="stoppingImpersonation" @click="stopImpersonating"> {{ $t('cms.stop_impersonating') }} </UButton>
      </div>
    </div>

    <div
      v-if="shellError"
      class="flex min-h-screen items-center justify-center bg-default px-6"
      data-testid="dashboard-context-error"
    >
      <DashboardSurface :presentation="dashboardPresentation" class="w-full max-w-xl">
        <img :src="getErrorIllustration(shellError)" width="112" height="112" alt="" class="mb-4 size-28 object-contain">
        <h1 class="text-xl font-semibold text-highlighted">{{ $t('cms.dashboard_context_could_not_be_loaded') }}</h1>
        <p class="mt-3 text-sm text-muted">{{ dashboardContextErrorMessage }}</p>
        <p v-if="dashboardContextRequestId" class="mt-2 text-xs text-dimmed"> {{ $t('cms.request_id_value_1', { value_1: dashboardContextRequestId }) }}
        </p>
        <UButton class="mt-6" @click="retryDashboardContext"> {{ $t('cms.try_again') }} </UButton>
      </DashboardSurface>
    </div>

    <div v-else>
    <!--
      A failed background refresh is one banner above the navigation, never a box
      repeated inside each screen. The shell insets everything below by its height.
    -->
    <UBanner
      v-if="banner"
      :color="banner.color"
      :icon="banner.icon"
      :title="banner.title"
      :actions="[{ label: $t('cms.try_again'), color: 'neutral', variant: 'outline', onClick: banner.action }]"
      class="fixed inset-x-0 top-0 z-30 h-(--kc-dashboard-banner)"
      data-testid="dashboard-status-banner"
    />
    <DashboardTopNav
      :items="primaryNavItems.filter(item => item.key !== 'menu')"
      :home-to="topNavHomeTo"
      :navigation="navigation"
      :menu="primaryNavItems.find(item => item.key === 'menu')"
      @menu="menuOpen = true"
    />

    <!--
      The fixed group is inset away from navigation. Its routed panels sit
      below the shared overlay target, where drawers and nested pickers render.
    -->
    <UDashboardGroup
      :ui="{ base: ['z-40', showNavChrome ? 'top-(--kc-dashboard-banner) md:top-(--kc-dashboard-chrome-top)' : 'top-(--kc-dashboard-chrome-top)', showBottomNav ? 'max-md:bottom-(--kc-dashboard-bottom-nav)' : ''].join(' ') }"
    >
      <ClientOnly v-if="dashboardSearchOpen">
        <ExpoDashboardHost screen="search" :document-path="searchDocument" class="absolute size-0 overflow-hidden" @closed="dashboardSearchOpen = false" />
      </ClientOnly>

      <slot />
    </UDashboardGroup>

    <nav
      v-if="showBottomNav && currentWorkspace && navigation"
      :style="{ ...dashboardThemeStyle(currentWorkspace.presentation), borderTopWidth: navigation.border_width + 'px' }"
      class="dashboard-themed fixed inset-x-0 bottom-0 z-30 flex h-(--kc-dashboard-bottom-nav) items-stretch border-default bg-default pb-[env(safe-area-inset-bottom)] md:hidden"
      :aria-label="navigation.label"
      data-testid="dashboard-mobile-nav"
    >
      <NuxtLink
        v-for="item in primaryNavItems"
        :key="item.key"
        :to="item.to"
        :data-testid="item.key === 'menu' ? 'dashboard-mobile-nav-menu-link' : undefined"
        prefetch-on="interaction"
        class="flex min-w-0 flex-1 flex-col items-center justify-center no-underline"
        :style="{ gap: navigation.gap + 'px', fontFamily: navigation.font_family, fontSize: navigation.font_size + 'px', fontWeight: item.active ? navigation.selected_font_weight : navigation.font_weight }"
        :class="item.active ? 'text-primary' : 'text-muted hover:text-highlighted'"
        :aria-current="item.active ? 'page' : undefined"
        :aria-describedby="item.badgeUnavailable || item.badge ? `mobile-nav-unread-${item.key}` : undefined"
      >
        <span class="relative block" :style="{ width: navigation.icon_size + 'px', height: navigation.icon_size + 'px' }">
          <UIcon :name="item.icon" class="block size-full" />
          <UIcon v-if="item.badgeUnavailable" :id="`mobile-nav-unread-${item.key}`" name="i-lucide-circle-alert" class="absolute text-warning" :style="badgeStyle(true)" role="img" :aria-label="navigation.unread_unavailable_label" />
          <span v-else-if="item.badge" :id="`mobile-nav-unread-${item.key}`" class="absolute rounded-full bg-primary" :style="badgeStyle(false)" role="img" :aria-label="navigation.unread_label" />
        </span>
        <span class="leading-tight" data-testid="dashboard-nav-label">{{ item.label }}</span>
      </NuxtLink>
    </nav>
    </div>

    <!-- A refused organization switch stays on screen: the session did not move. -->
    <UAlert
      v-if="organizationSwitchError"
      color="error"
      variant="soft"
      icon="i-lucide-circle-alert"
      class="fixed inset-x-4 top-4 z-50 mx-auto max-w-md"
      :description="organizationSwitchError"
      :close="{ onClick: () => (organizationSwitchError = null) }"
    />

    <DashboardMenuSlideover v-model:open="menuOpen" />
    </div>
  </UApp>
</template>

<script setup lang="ts">
import ExpoDashboardHost from '~/components/dashboard/ExpoDashboardHost.client.vue'
import DashboardSurface from '~/components/dashboard/DashboardSurface.vue'
import { dashboardPresentation, dashboardThemeStyle } from '~/shared/dashboard-presentation'
import { WEBSITE_ONBOARDING_CREATE_ACTION } from '~/shared/onboarding-flow'
import DashboardTopNav from '~/lib/components/workspace/dashboard/DashboardTopNav.vue'
import DashboardMenuSlideover from '~/lib/components/workspace/dashboard/DashboardMenuSlideover.vue'
import type { DashboardScopeHeaderModel } from '~/lib/components/workspace/dashboard/DashboardScopeHeader.vue'
import { dashboardPersonalWorkspaceKey, dashboardScopeHeaderModelKey, dashboardWorkspaceLinksKey } from '~/lib/components/workspace/dashboard/dashboardScopeHeaderContext'
import { isDashboardWorkspaceLink, type DashboardWorkspaceLink } from '~/composables/useDashboardOrganization'
import { workspaceDescriptionSchema, type WorkspaceDescription } from '~/utils/workspace-description'
import { dashboardSearchOpenKey } from '~/lib/components/workspace/dashboard/dashboardPanelContext'
import { ACCOUNT_MENU_PATH } from '~/shared/account-screen'
import { authClient } from '~/lib/auth-client'
import { reconcileAnalyticsConsent } from '~/composables/useAnalyticsConsentReconciliation'
import { useAnalytics } from '~/composables/useAnalytics'
import { mediaStillUrl } from '~/shared/media-placement-contract'
const { t, uiLocale } = useI18n()



// ─────────────────────────────────────────────────────────────────────────
// Dashboard shell architecture.
//
// The sidebar this layout used to carry is gone, along with the scope-grouped
// manager nav that issue #316 designed. That nav had already stopped rendering
// before it was removed — its groups were declared, underscore-prefixed to
// silence the unused-vars rule, and referenced by nothing. Everything beyond
// the bottom-bar tabs lives in the Menu tab, the organization's settings level
// (see useDashboardMenu).
//
// Invariants that must hold no matter what gets added later:
// - One layout, one nav source. mobileNavItems feeds both the top nav and the
//   bottom bar; never build a second list for one of them.
// - `scope` is derived ONLY from explicit route params (locationSlug >
//   orgSlug), never from route.path regexes, residual dashboard-context state,
//   or a "last visited" fallback — those misclassify scope at ancestor routes
//   once state has been populated from a deeper page in the same session.
// - New verticals/templates need zero changes here: capabilities come from
//   resolveCmsCapabilities, and the only thing this layout reads from them is
//   locationVocabulary, for the children label.
// ─────────────────────────────────────────────────────────────────────────

const route = useRoute()
const router = useRouter()
const session = authClient.useSession()
const sessionData = computed(() => session.value.data)
const refreshSession = () => session.value.refetch()
const { trackDashboardVisited, setUserId } = useAnalytics()
const impersonationError = ref<string | null>(null)
const stoppingImpersonation = ref(false)
const dashboardSearchOpen = ref(false)
// The Menu document the palette searches: the workspace the reader is in — account screens are the personal one, even inside an organization's shell.
const searchDocument = computed(() => personal.value || !scopeOrganization.value || route.path.startsWith('/dashboard/account')
  ? '/api/account/screen?' + new URLSearchParams({ path: ACCOUNT_MENU_PATH })
  : '/api/dashboard/menu?' + new URLSearchParams({ org: scopeOrganization.value.slug, view: 'screen' }))
function openDashboardSearch() {
  dashboardSearchOpen.value = true
}
provide(dashboardSearchOpenKey, openDashboardSearch)
const nuxtApp = useNuxtApp()
const pushSubscription = usePushSubscription(() => sessionData.value?.session)
onMounted(() => {
  // Billing resumes signed in: honor the analytics choice made while signed out.
  void reconcileAnalyticsConsent().catch(error => nuxtApp.callHook('vue:error', error, null, 'analytics-consent-reconciliation'))
  // Like the app on launch: a browser already receiving push registers with this session.
  watch(() => sessionData.value?.session.id, () => pushSubscription.resume(), { immediate: true })
})
// The dashboard-context middleware has loaded the route's organization context
// before the route arrives here, so a scope change keeps the previous screen
// until the new one can render, and this layout never waits on it.
const dashboard = useDashboardOrganization()
const userId = computed(() => sessionData.value?.user.id)
const accountScope = computed(() => dashboard.scope.value === null)
const isAccountWorkspaces = (value: unknown): value is { organizations: DashboardWorkspaceLink[]; personal_workspace: WorkspaceDescription } => isRecord(value) && Array.isArray(value.organizations)
  && value.organizations.every(isDashboardWorkspaceLink)
  && workspaceDescriptionSchema.safeParse(value.personal_workspace).success
const accountWorkspaces = useAsyncData('dashboard:account-workspaces', async (_app, { signal }) => {
  const reader = userId.value
  if (!reader || !accountScope.value) return null
  // The account's organizations with their marks: the same read the Organizations list and the iOS switcher use.
  const result = await applicationFetch('/api/account/organizations', { signal, validate: isAccountWorkspaces })
  return { user_id: reader, personal_workspace: result.personal_workspace, workspaces: result.organizations.map(({ id, name, slug, image_url, workspace }) => ({ id, name, slug, image_url, workspace })) }
}, { immediate: false, server: false })
if (import.meta.client) {
  watch([accountScope, userId], ([account, reader]) => {
    accountWorkspaces.clear()
    if (account && reader) void accountWorkspaces.execute()
  }, { immediate: true })
}
const accountLinks = computed(() => accountWorkspaces.data.value?.user_id === userId.value ? accountWorkspaces.data.value?.workspaces : undefined)
const organizations = computed<readonly DashboardWorkspaceLink[]>(() => dashboard.state.value?.workspaces ?? accountLinks.value ?? [])
const personalDocument = computed(() => dashboard.state.value?.personal_workspace
  ?? (accountWorkspaces.data.value?.user_id === userId.value ? accountWorkspaces.data.value?.personal_workspace : undefined))
provide(dashboardPersonalWorkspaceKey, personalDocument)
provide(dashboardWorkspaceLinksKey, organizations)
const shellScopeKnown = computed(() => !session.value.isPending && (!accountScope.value || !userId.value || Boolean(accountLinks.value)))
// What the shell could not load replaces it only when there is nothing to show.
// Better Auth keeps the session and organizations it already had when a
// background refetch fails, so that failure is reported over the shell instead.
const shellError = computed(() =>
  dashboard.error.value
  ?? (session.value.data ? null : session.value.error)
  ?? (accountScope.value && !accountLinks.value ? accountWorkspaces.error.value : null)
  ?? null)
defineShortcuts({
  meta_k: {
    usingInput: true,
    handler: () => {
      if (shellError.value) return
      if (dashboardSearchOpen.value) dashboardSearchOpen.value = false
      else openDashboardSearch()
    },
  },
})
const shellRefetchError = computed(() => {
  if (shellError.value) return null
  const error = session.value.error ?? (accountScope.value ? accountWorkspaces.error.value : null)
  return error ? getErrorMessage(error, t('cms.your_account_could_not_be_refreshed')) : null
})
const platformTheme = usePlatformTheme()

if (import.meta.client) {
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)')
  const onSystemThemeChange = () => platformTheme.sync()

  onMounted(() => platformTheme.restore())
  prefersDark.addEventListener('change', onSystemThemeChange)
  const stopThemeWatch = watch(platformTheme.preference, platformTheme.sync)

  onBeforeUnmount(() => {
    prefersDark.removeEventListener('change', onSystemThemeChange)
    stopThemeWatch()
  })
}

watch(
  () => sessionData.value?.user?.id ?? null,
  userId => setUserId(userId),
  { immediate: true },
)


const dashboardContextErrorMessage = computed(() =>
  getErrorMessage(shellError.value, t('cms.dashboard_context_request_failed')),
)
const dashboardContextRequestId = computed(() =>
  shellError.value instanceof ApiClientError
    ? shellError.value.requestId
    : null,
)

async function retryDashboardContext() {
  await Promise.all([dashboard.refresh(), session.value.refetch(), accountScope.value ? accountWorkspaces.refresh() : undefined])
}

const organization = dashboard.organization

// The shell's scope — the switcher, the tabs, Menu — is read in one place
// (useDashboardMenu): the organization the route names, otherwise Better Auth's
// active organization. Personal is neither. Account settings opened from inside
// an organization stays in that organization.
//
// Setting the active organization belongs to `/api/post-login` and to explicit
// selection in the scope switcher, never to a side effect of visiting a route.
const { personal, organization: scopeOrganization, activeOrganizationId } = useDashboardMenu(organizations, personalDocument)

const impersonatedBy = computed(() => {
  const session = sessionData.value?.session as { impersonatedBy?: string } | undefined
  return session?.impersonatedBy
})

const realtimeOrganizationSlug = computed(() => {
  const slug = router.currentRoute.value.params.org_slug
  return !stoppingImpersonation.value && typeof slug === 'string' ? slug : null
})
const realtimePersonal = computed(() => !stoppingImpersonation.value && !realtimeOrganizationSlug.value
  && /^\/dashboard\/account\/(messages|activity)(\/|$)/.test(router.currentRoute.value.path))
const realtime = provideDashboardInvalidations(realtimeOrganizationSlug, realtimePersonal, computed(() => sessionData.value?.user.id), computed(() => session.value.isPending))

// A failed shell read is actionable; socket recovery happens in the background.
const banner = computed((): { color: 'error'; icon: string; title: string; action: () => void } | null => {
  if (shellRefetchError.value) return { color: 'error', icon: 'i-lucide-circle-alert', title: shellRefetchError.value, action: () => void retryDashboardContext() }
  return null
})

// Read straight off the route for navigation and routing purposes
const routeLocationSlug = computed(() => typeof route.params.location_slug === 'string' ? route.params.location_slug : null)
// The organization's mark is its `logo` media placement, loaded with the
// dashboard context of the route's organization. There is no second source: a
// route with no organization context renders no avatar rather than another
// organization's image or a generic icon standing in for one.
const scopeOrganizationLogo = computed(() => organization.value?.media.find(item => item.slot === 'logo'))
const scopeOrganizationAvatar = computed(() => mediaStillUrl(scopeOrganizationLogo.value) ?? undefined)

// Progressive drill-in: exactly one scope is active per route, and the sidebar's
// single ContextSwitcher (this dropdown) and NavigationGroups both key off it —
// there is no separate sidebar shell per scope, only scope-driven content inside
// the one stable header/nav slots (see issue #316's "one stable sidebar" rule).
//
// The drill-in is organization → location.
const scope = computed<'organization' | 'location'>(() => routeLocationSlug.value ? 'location' : 'organization')

// One reusable scope-header model feeds both the desktop sidebar and the mobile
// navbar leading control. Detail pages may override it with an explicit index
// parent, but scope navigation never infers a parent from browser history.
const scopeHeaderModel = computed<DashboardScopeHeaderModel>(() => {
  return {
    current: {
      label: personal.value ? personalDocument.value?.label ?? '' : scopeOrganization.value?.name ?? '',
      avatar: personal.value ? sessionData.value?.user?.image ?? undefined : scopeOrganizationAvatar.value,
      // A logo shown whole is fitted inside the avatar rather than cropped to fill it.
      avatarFit: !personal.value && (scopeOrganizationLogo.value?.presentation?.shape ?? 'original') === 'original' ? 'contain' : 'cover',
    },
    parent: null,
    // Each peer carries its mark from the workspace read (its `logo` placement); one without shows its initials.
    peers: [...(personalDocument.value ? [{ label: personalDocument.value.label, avatar: sessionData.value?.user?.image ?? undefined, active: personal.value, onSelect: () => void selectOrganization(null) }] : []), ...organizations.value.map((org) => ({
      id: org.id,
      label: org.name,
      avatar: org.image_url ?? undefined,
      active: org.id === scopeOrganization.value?.id,
      // Which one is a plain link is the *session's* question, not the route's.
      // A route can be open in an organization the session is not active in,
      // and that peer must tell Better Auth before it navigates.
      ...(org.id === activeOrganizationId.value
        ? { to: org.workspace.sections[0]!.to }
        : { onSelect: () => void selectOrganization(org) }),
    }))],
    createAction: WEBSITE_ONBOARDING_CREATE_ACTION
  }
})



/**
 * Explicit selection updates Better Auth's active organization first, then
 * navigates. Personal clears it through the same native operation.
 */
const organizationSwitchError = ref<string | null>(null)
// One activation at a time. Two quick presses raced: both called `setActive`,
// and whichever resolved last decided the session while the other was already
// navigating — the dashboard could open an organization the session left.
const switchingOrganization = ref(false)
async function selectOrganization(org: DashboardWorkspaceLink | null) {
  if (switchingOrganization.value) return
  switchingOrganization.value = true
  organizationSwitchError.value = null
  try {
    await activateOrganization(org)
  } finally {
    switchingOrganization.value = false
  }
}

async function activateOrganization(org: DashboardWorkspaceLink | null) {
  const to = (org?.workspace ?? personalDocument.value)?.sections[0]?.to
  if (!to) {
    organizationSwitchError.value = 'The workspace destination is unavailable'
    return
  }
  const { error } = await authClient.organization.setActive({ organizationId: org?.id ?? null })
  if (error) {
    // Staying put is the honest outcome: the session is still in the old
    // organization, so entering the new one would show a dashboard the session
    // is not actually in.
    organizationSwitchError.value = error.message || t('cms.could_not_switch_view')
    return
  }
  await session.value.refetch()
  await navigateTo(to)
}

provide(dashboardScopeHeaderModelKey, scopeHeaderModel)

interface DashboardMobileNavItem {
  indicator?: 'unread_conversations'
  key: string
  label: string
  icon: string
  to?: string
  active?: boolean
  /** A conversation has something unread, on Messages. */
  badge?: boolean
  /** Unread could not be read. */
  badgeUnavailable?: boolean
}

/**
 * The tab a screen belongs to is declared by its destination root as
 * `definePageMeta({ tab })` — Today, Calendar, Catalog, Messages or Menu. It
 * is read, never inferred: not from the URL, not from where Back leads. A
 * screen that declares none lights no tab rather than borrowing one.
 */
const activeTab = computed(() => {
  const tab = route.matched[0]?.meta.tab
  return typeof tab === 'string' ? tab : null
})

const currentWorkspace = computed(() => personal.value ? personalDocument.value : scopeOrganization.value?.workspace)

const navigation = computed(() => currentWorkspace.value?.navigation)
const navigationStyle = computed(() => navigation.value && {
  '--kc-dashboard-bottom-nav': `calc(${navigation.value.height}px + env(safe-area-inset-bottom))`,
})
function badgeStyle(error: boolean) {
  const authored = navigation.value!
  const size = (error ? authored.badge_error_size : authored.badge_size) + 'px'
  return { width: size, height: size, right: -authored.badge_offset_x + 'px', top: authored.badge_offset_y + 'px' }
}

/** The tabs themselves; which one is lit is answered after they are known. */
const navTargets = computed<DashboardMobileNavItem[]>(() => {
  // A flow that creates an organization, such as onboarding, declares it has no tabs.
  if (route.meta.tabs === false || !shellScopeKnown.value) return []
  return currentWorkspace.value?.sections.map(({ id, label, icon, to, indicator }) => ({ key: id, label, icon, to, indicator })) ?? []
})

// The top nav (tablet and desktop, md and up) and the bottom bar (mobile, below
// md) render this layout's navTargets — one nav source, two presentations.
// "Menu" opens the slideover at md and up and navigates to the menu page below
// it, because a slideover is the wrong control on a phone.
const menuOpen = ref(false)

// The conversations with something unread, on Messages. A count that could not be read is marked as such, never shown stale.
const { unread: unreadConversations, unavailable: unreadUnavailable } = useConversationUnread(realtime)
const primaryNavItems = computed(() => navTargets.value.map(item => ({ ...item, active: item.key === activeTab.value, ...(item.indicator === 'unread_conversations' ? { badge: unreadConversations.value, badgeUnavailable: unreadUnavailable.value } : {}) })))
// A signed-in owner always gets the header: the wordmark and the account menu
// are user-scoped and need no organization. Only the nav links and the bottom
// bar wait for an organization, because Today, Calendar, Catalog and Messages do not
// exist until there is one. Gating both together is what left an owner who
// abandoned onboarding with no way to reach account settings or log out.
const showNavChrome = computed(() => primaryNavItems.value.length > 0)
// Inline commit bars replace phone navigation. Drawers cover the intact shell.
const inlineFooters = useDashboardInlineFooters()
const showBottomNav = computed(() => showNavChrome.value && inlineFooters.value === 0)
const topNavHomeTo = computed(() => {
  if (personal.value) return '/dashboard/account'
  return scopeOrganization.value ? `/dashboard/${encodeURIComponent(scopeOrganization.value.slug)}` : '/dashboard'
})



onMounted(async () => {
  // Track dashboard visit
  const organizationId = organization.value?.id
  if (organizationId) {
    trackDashboardVisited(scope.value, organizationId)
  }
  // Which page and tab of an organization's dashboard was opened (Earnings, Transactions, a payout, the Payments tabs), on the same event.
  let lastSection = ''
  watch(() => [route.name, route.query.tab] as const, ([name, tab]) => {
    const id = organization.value?.id
    if (!id || typeof name !== 'string' || !name.startsWith('dashboard-org_slug-')) return
    const section = `${name.slice('dashboard-org_slug-'.length)}${typeof tab === 'string' && tab ? `:${tab}` : ''}`
    if (section === lastSection) return
    lastSection = section
    trackDashboardVisited(section, id)
  }, { immediate: true })
})

async function stopImpersonating() {
  impersonationError.value = null
  stoppingImpersonation.value = true
  try {
    const result = await authClient.admin.stopImpersonating()
    if (result.error) throw new Error(result.error.message)
    await refreshSession()
    await navigateTo('/dashboard')
  } catch (error) {
    impersonationError.value = getErrorMessage(error, t('cms.failed_to_stop_impersonation'))
  } finally {
    stoppingImpersonation.value = false
  }
}

</script>

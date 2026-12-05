import type { EditorNavigationGroup } from '~/components/dashboard/EditorNavigationList.vue'
import { dashboardFetch } from '~/composables/dashboardFetch'
import { ACCOUNT_MENU_PATH } from '~/shared/account-screen'
import { isCatalogScreenDocument } from '~/shared/catalog-screen'

// The rows on Menu. Menu is a launcher: every row is a destination of its own
// — Website, Posts, Locations, Team, Plan and billing — or an action, with no headings. The Menu
// page and the desktop slideover render this one list, so a row exists in one
// place. A destination is not nested under Menu; it names Menu as its tab.
//
// The organization is the shell's (useDashboardMenu): the route's, otherwise
// Better Auth's active one, so Account settings opened from inside an
// organization keeps that organization's Menu.
export function useOrganizationSettingsNavigation(
  organization: Ref<{ id: string; slug: string } | null>,
) {
  const route = useRoute()
  const router = useRouter()
  const { locale } = useI18n()

  const accountMenu = useAsyncData(
    () => organization.value ? 'dashboard-menu:personal:inactive' : `dashboard-menu:personal:${locale.value}`,
    async (_app, { signal }) => organization.value ? null : await applicationFetch('/api/account/screen', {
      query: { path: ACCOUNT_MENU_PATH }, validate: isCatalogScreenDocument, signal,
    }),
    { dedupe: 'defer' },
  )

  const permissionLoad = useAsyncData(
    () => `dashboard-menu:${organization.value?.id ?? ''}:${locale.value}`,
    async (_app, { signal }) => {
      const target = organization.value
      if (!target) return null
      return { screen: await dashboardFetch('/api/dashboard/menu', { orgSlug: target.slug }, { query: { view: 'screen' }, signal, validate: isCatalogScreenDocument }), organizationId: target.id }
    }, { dedupe: 'defer' },
  )
  const permissions = computed(() => permissionLoad.data.value?.organizationId === organization.value?.id ? permissionLoad.data.value?.screen.permissions ?? null : null)

  const items = computed(() => {
    if (!organization.value) return accountMenu.data.value?.rows ?? []
    const loaded = permissionLoad.data.value
    return loaded && loaded.organizationId === organization.value?.id ? loaded.screen.rows : []
  })

  const groups = computed<EditorNavigationGroup[]>(() => [{ id: organization.value ? 'organization' : 'account', items: items.value }])

  /** The row whose destination is open, for the slideover's current row. */
  const activeItem = computed(() => {
    const open = new Set(route.matched.map(record => routeRecordPath(router, record, route.params)))
    return items.value.find(item => item.to && open.has(item.to))?.id ?? null
  })

  return { groups, activeItem, permissions, error: computed(() => organization.value ? permissionLoad.error.value : accountMenu.error.value),
    pending: computed(() => organization.value ? permissionLoad.pending.value : accountMenu.pending.value),
    ready: Promise.all([permissionLoad, accountMenu]), accountMenu: accountMenu.data, menu: permissionLoad.data, menuStatus: permissionLoad.status }
}

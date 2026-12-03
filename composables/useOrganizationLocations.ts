import { locationIndexTitle, organizationLocationIndex } from '~/utils/workspace-description'
import type { DashboardLocation } from '~/composables/useDashboardOrganization'
import { businessChanged } from '~/composables/useDashboardInvalidations'
import { dashboardFetch } from '~/composables/dashboardFetch'

type LocationIndex = ReturnType<typeof organizationLocationIndex<DashboardLocation>>

/** The shared location resource also consumes the product editor's authorized batch. */
export async function useOrganizationLocations(options: { includeInactive?: boolean; initial?: DashboardLocation[]; organization_id?: string; enabled?: MaybeRefOrGetter<boolean> } = {}) {
  const { locale, t } = useI18n()
  const route = useRoute()
  const orgSlug = computed(() => String(route.params.org_slug || ''))
  const dashboard = useDashboardOrganization()
  const realtime = useDashboardInvalidations()
  const enabled = computed(() => options.enabled === undefined || toValue(options.enabled))
  const baseKey = computed(() => `dashboard-org-locations:${orgSlug.value}${options.includeInactive ? ':all' : ''}`)
  const key = computed(() => `${baseKey.value}${enabled.value ? '' : ':closed'}`)
  const load = useWebsiteIndexData(key, signal => dashboardFetch<LocationIndex>('/api/dashboard/locations', { orgSlug: orgSlug.value }, {
    query: { organization: 'true', status: options.includeInactive ? 'all' : undefined }, signal,
    validate: (value): value is LocationIndex => isRecord(value) && value.success === true
      && typeof value.title === 'string' && typeof value.can_create === 'boolean' && Array.isArray(value.locations),
  }), { immediate: options.initial === undefined, enabled })
  if (options.initial !== undefined) {
    const organization = dashboard.organization.value
    if (!organization || options.organization_id !== organization.id) throw createError({ statusCode: 409, statusMessage: t('cms_metadata.form.the_workspace_changed_while_its_locations_were_loading') })
    load.clear()
    load.data.value = organizationLocationIndex(organization, options.includeInactive ? options.initial : options.initial.filter(location => location.status === 'active'))
    load.status.value = 'success'
    const held = realtime.held.begin(`website:${baseKey.value}`, businessChanged)
    realtime.held.hold(held, load.data.value, Date.now() + 30_000, 16)
  }
  const { data, error, pending } = await load
  const locations = computed(() => data.value?.locations ?? [])
  const index = computed(() => {
    if (!data.value) return data.value
    const organization = dashboard.organization.value
    if (!organization) throw createError({ statusCode: 409, statusMessage: t('cms.organization_context_is_unavailable') })
    return { ...data.value, title: locationIndexTitle(organization.vertical, locale.value) }
  })
  return { index, locations, error, pending }
}

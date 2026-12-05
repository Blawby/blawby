import { calendarSettingsLink, organizationCalendarLink } from '~/shared/calendar-settings'
import { isCatalogScreenDocument, type CatalogScreenDocument } from '~/shared/catalog-screen'
import { isDashboardLocationEditorResource, type DashboardLocationEditorResource } from '~/composables/useDashboardLocation'

interface Bundle {
  documents: Record<string, CatalogScreenDocument>
  location_editor: DashboardLocationEditorResource | null
}

export function useBusinessCalendarSettings() {
  const route = useRoute()
  const level = useRouteLevel()
  const alias = computed(() => /\/integrations\/google-calendar$/.test(level.path.value))
  const root = computed(() => alias.value ? organizationCalendarLink(String(route.params.org_slug))
    : calendarSettingsLink(String(route.params.org_slug), route.query))
  const path = computed(() => alias.value ? '/availability/google-calendar' : level.path.value.slice(root.value.to.split('?')[0]!.length))
  const api = useDashboardApi()
  const read = useAsyncData(
    () => `business-calendar-settings:${root.value.to}`,
    (_app, { signal }) => api<Bundle>('/api/dashboard/bookings/calendar', {
      query: { view: 'settings', path: root.value.to, bundle: 'true' },
      signal,
      validate: (value): value is Bundle => isRecord(value) && isRecord(value.documents)
        && Object.values(value.documents).every(isCatalogScreenDocument)
        && (value.location_editor === null || isDashboardLocationEditorResource(value.location_editor)),
    }),
  )
  return { read, level, document: computed(() => read.data.value?.documents[path.value]) }
}

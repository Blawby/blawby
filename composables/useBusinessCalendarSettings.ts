import { calendarSettingsLink, organizationCalendarLink } from '~/shared/calendar-settings'

/** Where the settings level this route shows lives: its document's endpoint. */
export function useBusinessCalendarSettingsLevel() {
  const route = useRoute()
  const level = useRouteLevel()
  const alias = computed(() => /\/integrations\/google-calendar$/.test(level.path.value))
  const root = computed(() => alias.value ? organizationCalendarLink(String(route.params.org_slug))
    : calendarSettingsLink(String(route.params.org_slug), route.query))
  const path = computed(() => alias.value ? '/availability/google-calendar' : level.path.value.slice(root.value.to.split('?')[0]!.length))
  // The one document this level shows, for the screen that renders it.
  const endpoint = computed(() => (alias.value ? root.value : calendarSettingsLink(String(route.params.org_slug), route.query, path.value)).document.endpoint)
  return { level, root, path, endpoint }
}

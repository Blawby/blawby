import type { DashboardDocumentLink } from './dashboard-presentation'

const CALENDAR_SCOPE = ['location_id', 'view', 'month', 'date', 'from', 'kinds', 'assigned_member_id', 'q', 'offset', 'product_id', 'calendar_day', 'settings_location_id', 'category'] as const
export const CALENDAR_SETTINGS_ENDPOINT = '/api/dashboard/bookings/calendar'
export const CALENDAR_SETTINGS_ROOT = '/calendar/settings'
export const CALENDAR_SETTINGS_LEAVES = ['timezone', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const

export function calendarSettingsQuery(query: Record<string, unknown>) {
  const scope = new URLSearchParams()
  for (const key of CALENDAR_SCOPE) {
    const value = query[key]
    if (typeof value === 'string' && value) scope.set(key, value)
  }
  return scope
}

export function calendarSettingsLink(slug: string, query: Record<string, unknown>, section = ''): DashboardDocumentLink {
  const scope = calendarSettingsQuery(query)
  const to = `/dashboard/${encodeURIComponent(slug)}${CALENDAR_SETTINGS_ROOT}${section}${scope.size ? '?' + scope : ''}`
  return { to, document: { kind: 'catalog_screen', endpoint: CALENDAR_SETTINGS_ENDPOINT + '?' + new URLSearchParams({ view: 'settings', path: to }) } }
}

export function organizationCalendarLink(slug: string): DashboardDocumentLink {
  const to = `/dashboard/${encodeURIComponent(slug)}/integrations/google-calendar`
  return { to, document: { kind: 'catalog_screen', endpoint: CALENDAR_SETTINGS_ENDPOINT + '?' + new URLSearchParams({ view: 'settings', path: to }) } }
}

export function calendarSettingsPatterns(slug: string) {
  const root = calendarSettingsLink(slug, {}).to
  const availability = root + '/availability'
  return [organizationCalendarLink(slug).to, root, root + '/stay/connected-calendars', availability, availability + '/hours', availability + '/google-calendar',
    ...CALENDAR_SETTINGS_LEAVES.map(day => availability + '/hours/' + day)]
    .map(path_template => ({ path_template, path_parameter: 'path', query_parameters: CALENDAR_SCOPE,
      document: { kind: 'catalog_screen' as const, endpoint: CALENDAR_SETTINGS_ENDPOINT + '?view=settings' } }))
}

export function scopedAvailabilityReturn(value: unknown, slug: string) {
  if (typeof value !== 'string' || !value.startsWith('/dashboard/')) return undefined
  const url = new URL(value, 'https://dashboard.local')
  const expected = calendarSettingsLink(slug, {}, '/availability').to
  if (url.origin !== 'https://dashboard.local' || url.pathname !== expected || url.hash) return undefined
  return calendarSettingsLink(slug, Object.fromEntries(url.searchParams), '/availability').to
}

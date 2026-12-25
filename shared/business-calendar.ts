import type { DashboardDocumentLink } from './dashboard-presentation'

export const BUSINESS_CALENDAR_ENDPOINT = '/api/dashboard/bookings/calendar'
export const BUSINESS_CALENDAR_QUERY = ['view', 'month', 'date', 'from', 'location_id', 'product_id', 'kinds',
  'assigned_member_id', 'q', 'offset', 'schedule', 'weekday'] as const

/** A location filter is usable only where the offering is held. */
export function offeringCalendarLocation(location: unknown, heldOnline: boolean, places: readonly { id: string }[]) {
  return typeof location === 'string' && (location === 'online' ? heldOnline : places.some(place => place.id === location)) ? location : undefined
}

/** The calendar as a workspace opens it: its link names the view the calendar defaults to, so opening it reads that view alone. */
export function businessCalendarDefaultLink(slug: string, mode: string | null | undefined): DashboardDocumentLink {
  return businessCalendarLink(slug, mode === 'all_homes' ? { view: 'homes' } : mode === 'bookings' ? { view: 'month' } : {})
}

export function businessCalendarLink(slug: string, query: Record<string, unknown> = {}, day?: string): DashboardDocumentLink {
  const search = new URLSearchParams()
  for (const key of BUSINESS_CALENDAR_QUERY) {
    const value = query[key]
    if (typeof value === 'string' && value) search.set(key, value)
  }
  const to = `/dashboard/${encodeURIComponent(slug)}/calendar${day ? '/' + day : ''}${search.size ? '?' + search : ''}`
  return { to, document: { kind: 'catalog_screen', endpoint: BUSINESS_CALENDAR_ENDPOINT + '?' + new URLSearchParams({ view: 'screen', path: to }) } }
}

export function businessCalendarPatterns(slug: string) {
  const base = businessCalendarLink(slug).to
  return [base, base + '/{day}'].map(path_template => ({
    path_template, path_parameter: 'path', query_parameters: BUSINESS_CALENDAR_QUERY,
    document: { kind: 'catalog_screen' as const, endpoint: BUSINESS_CALENDAR_ENDPOINT + '?view=screen' },
    ...(path_template.endsWith('/{day}') ? { excluded_values: { day: ['settings', 'sessions', 'nights', 'dates'] } } : {}),
  }))
}

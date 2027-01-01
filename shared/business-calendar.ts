import type { DashboardDocumentLink } from './dashboard-presentation'
import { addLocalDays, isValidCalendarDate } from './calendar-date.ts'
import { localDateAt } from '../utils/timezone.ts'

export const BUSINESS_CALENDAR_ENDPOINT = '/api/dashboard/bookings/calendar'
export const BUSINESS_CALENDAR_QUERY = ['view', 'month', 'date', 'from', 'to', 'status', 'location_id', 'product_id', 'kinds',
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

/** Days of the All Homes grid the calendar's document carries: a grid on a wide screen shows about five weeks. */
export const ALL_HOMES_FIRST_WINDOW_DAYS = 42
/** A phone draws about six days in portrait and uses the same range reader as it scrolls. */
export const ALL_HOMES_PHONE_FIRST_WINDOW_DAYS = 18
/** At 1440 × 900, the grid fits 16 visible or partially visible homes, with eight more in the opening page. */
export const ALL_HOMES_PAGE_SIZE = 24
export const ALL_HOMES_VISIBLE_DESKTOP_DAYS = 20
export const ALL_HOMES_VISIBLE_PHONE_DAYS = 6

export function hasHomeCalendarToday(dates: Record<string, string>, timezone: string): boolean {
  return Boolean(dates && Object.hasOwn(dates, timezone))
}

export function homeCalendarToday(dates: Record<string, string>, timezone: string): string {
  if (!hasHomeCalendarToday(dates, timezone)) throw new Error('Missing home-local calendar date')
  return dates[timezone]!
}

/** The editor route transports the exact selected home IDs as a single query value. One atomic write takes at most eight statements per home, and a D1 batch holds 900. */
export function parseCalendarEditorHomeIds(value: unknown): string[] | null {
  if (typeof value !== 'string') return null
  let ids: unknown
  try { ids = JSON.parse(value) } catch { return null }
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || !ids.every(id => typeof id === 'string' && id && id.trim() === id)) return null
  return new Set(ids).size === ids.length ? ids : null
}

/** The grid's selection, with an exclusive end for each range. */
export function calendarNightRanges(query: URLSearchParams): Array<[string, string]> | null {
  const listed = query.get('ranges')
  let pairs: unknown
  try { pairs = listed ? JSON.parse(listed) : [[query.get('from'), query.get('to')]] } catch { return null }
  if (!Array.isArray(pairs) || !pairs.length || !pairs.every(pair =>
    Array.isArray(pair) && pair.length === 2 && isValidCalendarDate(pair[0]) && isValidCalendarDate(pair[1]) && pair[0] < pair[1])) return null
  return pairs as Array<[string, string]>
}

/** An external selection without a grid date opens at its first selected night. */
export function selectedNightsEntryAddress(address: string) {
  if (!/^\/dashboard\/(?!account\/)[^/?#]+\/calendar\/nights(?:\/[^/?#]+)?\/*\?/.test(address)) return address
  const { pathname, searchParams: query } = new URL(address, 'https://dashboard.local')
  if (query.has('date') || query.has('month') || !parseCalendarEditorHomeIds(query.get('product_ids'))) return address
  const pairs = calendarNightRanges(query)
  if (!pairs) return address
  const first = pairs.reduce((earliest, [from]) => from < earliest ? from : earliest, pairs[0]![0])
  query.set('date', first)
  return pathname.replace(/\/+$/, '') + '?' + query
}

/**
 * The All Homes grid's first dates, including a day before the opening home-local date.
 * The batch that reads them runs before the homes' timezones are known, so it reads `allHomesFirstReadRange`: every date
 * that window can cover, since today in any timezone is within a day of UTC's.
 */
export function allHomesFirstWindow(now: Date, timezone: string, days: number) {
  const from = addLocalDays(localDateAt(now, timezone), -1)
  return { from, to: addLocalDays(from, days) }
}

export function allHomesFirstReadRange(now: Date, days: number) {
  const today = localDateAt(now, 'UTC')
  return { from: addLocalDays(today, -2), to: addLocalDays(today, days) }
}

/** Where a link to a month opens the grid: another month at its first day, the business's current one at today, named by no date. */
export const allHomesMonthStart = (month: string | undefined, today: string) => month && month !== today.slice(0, 7) ? month + '-01' : undefined

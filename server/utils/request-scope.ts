import { formatTimestamp, formatTimestampWithZone, instantDate, isValidTimezone, localDateAt } from '~/utils/timezone'
import type { H3Event } from 'nitro'
import { getCookie, getEventContext, type HTTPEvent } from 'nitro/h3'
import { VIEWER_TIMEZONE_COOKIE } from '~/shared/calendar-date'
import { memoize } from '~/shared/memoize'

const STORE_KEY = '__requestScopedReads'

type Store = Map<string, Promise<unknown>>

/**
 * Read something at most once per request.
 *
 * A single render asks the same questions repeatedly: the route middleware,
 * the SSR context loader and each of the page's own loaders all resolve the
 * same site and the same membership, and each resolution is a D1 round trip
 * that is the dominant cost of a CMS request. None of those answers can change
 * while the request is in flight, so the second and later asks are pure
 * latency.
 *
 * `event.context` is H3's per-request store and is already how this codebase
 * carries request-scoped values (tenantType, organizationId, publicResourceProvider).
 * The promise is stored, not the resolved value, so concurrent callers in the
 * same `Promise.all` share one round trip rather than racing to start two.
 *
 * Only cache reads that are stable for the life of the request. A rejected
 * read is dropped so a retry is not served the failure, and a caller that
 * needs to observe a write it just made must not read through here.
 */
export function oncePerRequest<T>(event: H3Event | HTTPEvent, key: string, read: () => Promise<T>): Promise<T> {
  const context = getEventContext(event) as Record<string, unknown>
  let store = context[STORE_KEY] as Store | undefined
  if (!store) {
    store = new Map()
    context[STORE_KEY] = store
  }
  const existing = store.get(key)
  if (existing) return existing as Promise<T>
  const pending = read()
  store.set(key, pending)
  pending.catch(() => store.delete(key))
  return pending
}

/** The request's one instant: every read a page sends that depends on the time carries the same value, so identical reads are sent once. */
export function requestNow(event: H3Event | HTTPEvent): Date {
  const context = getEventContext(event) as Record<string, unknown>
  return (context.__requestNow ??= new Date()) as Date
}

/** All rows in a document share one instant. Compute its calendar date once per zone. */
export function localDatesAt(instant: Date) {
  return memoize((zone: string) => localDateAt(instant, zone), { getKey: zone => zone })
}

/** The reader's own time zone: the app's `x-blawby-timezone` header on its reads, or on a page navigation the cookie the web dashboard wrote. */
export function viewerTimeZone(event: H3Event): string | null {
  // Each is checked on its own, so an invalid header does not hide a valid cookie.
  return [event.req.headers.get('x-blawby-timezone'), getCookie(event, VIEWER_TIMEZONE_COOKIE)].find(isValidTimezone) ?? null
}

/**
 * A time as the reader sees it: on the clock of the place it happens, its zone named, as people say it, to a reader whose own clock reads
 * differently. An API read that does not say the reader's zone (the released iOS app sends none) names the place's. The HTML page, which
 * cannot carry it, does not, and work with no request has no reader.
 */
export function viewerClock(event: H3Event | null | undefined, locale: string): (instant: string, timezone: string) => string {
  const viewerZone = event ? viewerTimeZone(event) : null
  const options = { hour: 'numeric', minute: '2-digit' } as const
  if (!viewerZone) {
    const format = event?.url.pathname.startsWith('/api/') ? formatTimestampWithZone : formatTimestamp
    return (instant, timezone) => format(instant, locale, timezone, options)
  }
  return (instant, timezone) => {
    const at = instantDate(instant)
    const local = formatTimestamp(at, locale, timezone, options)
    if (viewerZone === timezone) return local
    const sameClock = formatTimestamp(at, locale, viewerZone, options) === local && localDateAt(at, viewerZone) === localDateAt(at, timezone)
    return sameClock ? local : formatTimestampWithZone(at, locale, timezone, options)
  }
}

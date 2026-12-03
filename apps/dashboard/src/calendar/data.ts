import { useCallback, useEffect, useRef, useState } from 'react'
import { addLocalDays, calendarDayOffset, isValidCalendarDate } from '../../../../shared/calendar-date'
import {
  homeCalendarWindowSchema,
  type CalendarNight, type CalendarPresentation, type CalendarStay, type CalendarWindow,
  type HomeCalendarOperation, type HomeCalendarWindow,
} from '../../../../shared/home-calendar-viewport'

export { addLocalDays as addCalendarDays, calendarDayOffset } from '../../../../shared/calendar-date'
export { homeCalendarViewportSchema } from '../../../../shared/home-calendar-viewport'
export type {
  CalendarHome, CalendarNight, CalendarPresentation, CalendarStay, CalendarWindow,
  HomeCalendarOperation, HomeCalendarViewport, NightEditor,
} from '../../../../shared/home-calendar-viewport'

export type CalendarRow = Omit<HomeCalendarWindow['homes'][number], 'nights'> & {
  nights: ReadonlyMap<string, CalendarNight>
}

interface CalendarData {
  rows: readonly CalendarRow[]
  bookings: ReadonlyMap<string, CalendarStay>
  manage?: boolean
  can_create_stay?: boolean
  presentation?: CalendarPresentation
}

interface CalendarCache extends CalendarData {
  key: string
  windows: CalendarWindow[]
  failure?: { window: CalendarWindow; error: Error }
}

const emptyData: CalendarData = { rows: [], bookings: new Map() }

function overlaps(a: CalendarWindow, b: CalendarWindow): boolean {
  return a.from < b.to && b.from < a.to
}

function firstMissingWindow(wanted: CalendarWindow, windows: CalendarWindow[], maxDays: number): CalendarWindow | null {
  let from = wanted.from
  let to = wanted.to
  for (const covered of windows) {
    if (covered.to <= from) continue
    if (covered.from > from) {
      if (covered.from < to) to = covered.from
      break
    }
    from = covered.to
    if (from >= to) return null
  }
  if (calendarDayOffset(from, to) > maxDays) to = addLocalDays(from, maxDays)
  return { from, to }
}

function scopedQuery(endpoint: string, path: string): URLSearchParams {
  const [pathname, query, extra] = endpoint.split('?')
  if (pathname !== path || !query || extra !== undefined || query.includes('#')) throw new Error('Invalid calendar endpoint.')
  return new URLSearchParams(query)
}

const calendarPath = '/api/dashboard/bookings/calendar'

function inventoryScope(endpoint: string) {
  const params = scopedQuery(endpoint, calendarPath)
  const slug = params.get('org')
  if (!slug || params.getAll('org').length !== 1 ||
    params.get('unit') !== 'nights' || params.getAll('unit').length !== 1 ||
    params.has('from') || params.has('to') || params.has('view') || params.has('include_homes') ||
    params.getAll('location_id').length > 1 || params.getAll('product_id').length > 1) {
    throw new Error('Invalid All Homes calendar scope.')
  }
  return { slug, location: params.get('location_id'), product: params.get('product_id') }
}

function readCalendarPayload(input: unknown, window: CalendarWindow, slug: string, location: string | null, product: string | null): HomeCalendarWindow {
  const payload = homeCalendarWindowSchema.parse(input)
  if (payload.from !== window.from || payload.to !== window.to) throw new Error('Unexpected calendar dates.')
  const dates = Array.from({ length: calendarDayOffset(window.from, window.to) }, (_, index) => addLocalDays(window.from, index))
  const homes = new Set<string>()
  const withinDashboard = (to: string) => to.startsWith(`/dashboard/${encodeURIComponent(slug)}/`) && !to.includes('\\')
  for (const { home, to, night_editor: editor, nights } of payload.homes) {
    if (homes.has(home.product_id) || (product !== null && home.product_id !== product) || !withinDashboard(to) ||
      nights.length !== dates.length || nights.some((night, index) => night.date !== dates[index])) {
      throw new Error('Unexpected calendar home or nights.')
    }
    homes.add(home.product_id)
    if (editor) {
      const write = scopedQuery(editor.path, `/api/dashboard/stay-homes/${encodeURIComponent(home.product_id)}/nights`)
      const readback = inventoryScope(editor.readback)
      if (!withinDashboard(editor.to) || write.getAll('org').length !== 1 || write.get('org') !== slug ||
        write.get('location_id') !== location || readback.slug !== slug ||
        readback.location !== location || readback.product !== home.product_id) {
        throw new Error('Unexpected calendar editor scope.')
      }
    }
  }
  const bookings = new Set<string>()
  for (const stay of payload.bookings) {
    if (bookings.has(stay.booking_id) || !homes.has(stay.product_id) ||
      stay.check_in_date >= window.to || stay.check_out_date < window.from || (stay.to && !withinDashboard(stay.to))) {
      throw new Error('Unexpected calendar stay.')
    }
    bookings.add(stay.booking_id)
  }
  return payload
}

function extendCache(key: string, previous: CalendarCache | undefined, payload: HomeCalendarWindow, limit: CalendarWindow): CalendarCache {
  // The latest response owns row order and access. Permission changes retire older dates.
  const trusted = previous?.manage === payload.manage ? previous : undefined
  const previousRows = new Map(trusted?.rows.map(row => [row.home.product_id, row.nights]))
  const rows = payload.homes.map(({ nights, ...entry }) => {
    const byDate = new Map<string, CalendarNight>()
    for (const [date, night] of previousRows.get(entry.home.product_id) ?? []) {
      if (date >= limit.from && date < limit.to) byDate.set(date, night)
    }
    for (const night of nights) byDate.set(night.date, night)
    return { ...entry, nights: byDate }
  })
  const productIds = new Set(rows.map(row => row.home.product_id))
  const bookings = new Map<string, CalendarStay>()
  for (const stay of trusted?.bookings.values() ?? []) {
    if (productIds.has(stay.product_id) && stay.check_in_date < limit.to && stay.check_out_date >= limit.from &&
      (stay.check_in_date >= payload.to || stay.check_out_date < payload.from)) {
      bookings.set(stay.booking_id, stay)
    }
  }
  for (const stay of payload.bookings) bookings.set(stay.booking_id, stay)

  // Dates read before a home became visible do not satisfy that home's viewport.
  const earlier = rows.every(row => previousRows.has(row.home.product_id)) ? trusted?.windows ?? [] : []
  const windows: CalendarWindow[] = []
  for (const window of [...earlier, { from: payload.from, to: payload.to }].sort((a, b) => a.from.localeCompare(b.from))) {
    if (!overlaps(window, limit)) continue
    const from = window.from < limit.from ? limit.from : window.from
    const to = window.to > limit.to ? limit.to : window.to
    const last = windows.at(-1)
    if (!last || last.to < from) windows.push({ from, to })
    else if (last.to < to) last.to = to
  }
  return { key, rows, bookings, windows, manage: payload.manage,
    can_create_stay: payload.calendar.can_create_stay, presentation: payload.presentation }
}

export function useHomeCalendar({ scope, operation, viewport, read, revision }: {
  scope: string
  operation: HomeCalendarOperation
  viewport: CalendarWindow | null
  read: (endpoint: string, signal: AbortSignal) => Promise<unknown>
  revision?: number | string
}) {
  const [cache, setCache] = useState<CalendarCache>()
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => setAttempt(previous => previous + 1), [])
  const { endpoint, max_days: maxDays } = operation
  const { slug, location, product } = inventoryScope(endpoint)
  const key = JSON.stringify([scope, endpoint, revision, attempt])
  const active = cache?.key === key ? cache : undefined
  const from = viewport?.from
  const to = viewport?.to
  if (viewport && (!isValidCalendarDate(from) || !isValidCalendarDate(to) || from >= to)) throw new Error('Invalid calendar viewport dates.')
  const pending = useRef<{ window: CalendarWindow; controller: AbortController } | null>(null)

  useEffect(() => () => {
    pending.current?.controller.abort()
    pending.current = null
  }, [key])

  useEffect(() => {
    const visible = from && to ? { from, to } : null
    if (pending.current && (!visible || !overlaps(pending.current.window, visible))) {
      pending.current.controller.abort()
      pending.current = null
    }
    if (!visible || pending.current || active?.failure && overlaps(active.failure.window, visible)) return
    const missing = firstMissingWindow(visible, active?.windows ?? [], maxDays)
    if (!missing) return

    const controller = new AbortController()
    pending.current = { window: missing, controller }
    const buffer = Math.min(maxDays, calendarDayOffset(visible.from, visible.to))
    const limit = { from: addLocalDays(visible.from, -buffer), to: addLocalDays(visible.to, buffer) }
    async function load(window: CalendarWindow) {
      try {
        const response = await read(`${endpoint}&from=${window.from}&to=${window.to}`, controller.signal)
        if (controller.signal.aborted) return
        const payload = readCalendarPayload(response, window, slug, location, product)
        pending.current = null
        setCache(previous => extendCache(key, previous?.key === key ? previous : undefined, payload, limit))
      } catch (error) {
        if (controller.signal.aborted) return
        pending.current = null
        setCache({
          ...emptyData, key, windows: [],
          failure: { window, error: error instanceof Error ? error : new Error(String(error)) },
        })
      }
    }
    void load(missing)
  }, [active, endpoint, from, key, location, maxDays, product, read, slug, to])

  const error = viewport && active?.failure && overlaps(active.failure.window, viewport) ? active.failure.error : null
  const { rows, bookings, manage, can_create_stay, presentation } = active ?? emptyData
  return { rows, bookings, manage, can_create_stay, presentation, error,
    loading: !!viewport && !error && !!firstMissingWindow(viewport, active?.windows ?? [], maxDays), reload }
}

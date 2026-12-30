import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { addLocalDays, calendarDayOffset, isValidCalendarDate } from '../../../../shared/calendar-date'
import {
  homeCalendarWindowSchema,
  type CalendarNight, type CalendarPresentation, type CalendarPriceLabel, type CalendarStay, type CalendarWindow,
  type HomeCalendarOperation, type HomeCalendarWindow,
} from '../../../../shared/home-calendar-viewport'

export { addLocalDays as addCalendarDays, calendarDayOffset } from '../../../../shared/calendar-date'
export { homeCalendarViewportSchema } from '../../../../shared/home-calendar-viewport'
export type {
  CalendarHome, CalendarNight, CalendarPresentation, CalendarStay, CalendarWindow,
  HomeCalendarOperation, HomeCalendarViewport, NightEditor,
} from '../../../../shared/home-calendar-viewport'

type DisplayNight = CalendarNight & { priceLabel: CalendarPriceLabel | null }

export type CalendarRow = Omit<HomeCalendarWindow['homes'][number], 'nights'> & {
  nights: ReadonlyMap<string, DisplayNight>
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
  // The calendar these dates belong to, whichever revision read them.
  basis: string
  windows: CalendarWindow[]
  failure?: Error
}

const emptyData: CalendarData = { rows: [], bookings: new Map() }

export function stayCoversNight(stay: CalendarStay | undefined, productId: string, date: string): stay is CalendarStay {
  return stay?.product_id === productId && stay.check_in_date <= date && date < stay.check_out_date
}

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

function inventoryScope(endpoint: string) {
  const [path, query] = endpoint.split('?')
  const params = new URLSearchParams(query)
  const slug = params.get('org')
  if (path !== '/api/dashboard/bookings/calendar' || !slug || params.get('unit') !== 'nights') {
    throw new Error('Invalid All Homes calendar scope.')
  }
  return { root: '/dashboard/' + encodeURIComponent(slug) + '/', product: params.get('product_id') }
}

function readCalendarPayload(input: unknown, window: CalendarWindow, root: string, product: string | null): HomeCalendarWindow {
  const payload = homeCalendarWindowSchema.parse(input)
  if (payload.from !== window.from || payload.to !== window.to) throw new Error('Unexpected calendar dates.')
  const dates = Array.from({ length: calendarDayOffset(window.from, window.to) }, (_, index) => addLocalDays(window.from, index))
  const homes = new Set<string>()
  const withinDashboard = (to: string) => to.startsWith(root) && !to.includes('\\')
  for (const { home, to, night_editor: editor, nights } of payload.homes) {
    if (homes.has(home.product_id) || (product !== null && home.product_id !== product) || !withinDashboard(to) ||
      nights.length !== dates.length || nights.some((night, index) => night.date !== dates[index])) {
      throw new Error('Unexpected calendar home or nights.')
    }
    homes.add(home.product_id)
    if (editor && !withinDashboard(editor.to)) throw new Error('Unexpected calendar editor destination.')
    const prices = payload.price_labels[home.currency]
    if (nights.some(night => !night.booking_id && night.price_minor !== null && !prices?.[night.price_minor])) {
      throw new Error('Missing calendar price label.')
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

function displayNight(night: CalendarNight, prices: HomeCalendarWindow['price_labels'][string] | undefined): DisplayNight {
  return { ...night, priceLabel: !night.booking_id && night.price_minor !== null ? prices![night.price_minor]! : null }
}

/** The dates of the homes a change named, read again. Every other home keeps what it shows. */
function replaceHomes(cache: CalendarCache, payload: HomeCalendarWindow): CalendarCache {
  const read = new Map(payload.homes.map(row => [row.home.product_id, row]))
  const rows = cache.rows.map((row) => {
    const next = read.get(row.home.product_id)
    if (!next) return row
    const { nights, ...entry } = next
    const byDate = new Map(row.nights)
    for (const night of nights) byDate.set(night.date, displayNight(night, payload.price_labels[entry.home.currency]))
    return { ...entry, nights: byDate }
  })
  const bookings = new Map(payload.bookings.map(stay => [stay.booking_id, stay]))
  for (const [id, stay] of cache.bookings) {
    // A stay its home no longer reports in these dates has left them.
    const left = read.has(stay.product_id) && stay.check_in_date < payload.to && stay.check_out_date >= payload.from
    if (!bookings.has(id) && !left) bookings.set(id, stay)
  }
  return { ...cache, rows, bookings }
}

function extendCache(key: string, previous: CalendarCache | undefined, payload: HomeCalendarWindow, limit: CalendarWindow): Omit<CalendarCache, 'basis'> {
  // The latest response owns row order and access. Permission changes retire older dates.
  const trusted = previous?.manage === payload.manage ? previous : undefined
  const previousRows = new Map(trusted?.rows.map(row => [row.home.product_id, row.nights]))
  const productIds = new Set(payload.homes.map(row => row.home.product_id))
  const incoming = new Map(payload.bookings.map(stay => [stay.booking_id, stay]))
  const bookings = new Map<string, CalendarStay>()
  const departures = new Map<string, { before: CalendarStay; after?: CalendarStay }>()
  // The server includes departures on the first morning when it lists bookings.
  const reportedInWindow = (stay: CalendarStay) => stay.check_in_date < payload.to && stay.check_out_date >= payload.from
  for (const before of trusted?.bookings.values() ?? []) {
    const after = incoming.get(before.booking_id)
    if (after) {
      if (after.product_id !== before.product_id || after.check_in_date > before.check_in_date || after.check_out_date < before.check_out_date) {
        departures.set(before.booking_id, { before, after })
      }
    } else if (productIds.has(before.product_id)) {
      if (reportedInWindow(before)) departures.set(before.booking_id, { before })
      else if (before.check_in_date < limit.to && before.check_out_date >= limit.from) bookings.set(before.booking_id, before)
    }
  }

  // A stay record can describe dates beyond the nights returned in the same response.
  const retainedDate = (date: string) => date >= limit.from && date < limit.to && (date < payload.from || date >= payload.to)
  const arrivals = new Map<string, Set<string>>()
  for (const stay of incoming.values()) {
    bookings.set(stay.booking_id, stay)
    const earlierNights = previousRows.get(stay.product_id)
    if (!earlierNights || (stay.check_in_date >= payload.from && stay.check_out_date <= payload.to)) continue
    const before = trusted?.bookings.get(stay.booking_id)
    if (before?.product_id === stay.product_id && before.check_in_date <= stay.check_in_date && before.check_out_date >= stay.check_out_date) continue
    for (const [date, night] of earlierNights) {
      if (!retainedDate(date) || night.booking_id === stay.booking_id ||
        !stayCoversNight(stay, stay.product_id, date) || stayCoversNight(before, stay.product_id, date)) continue
      const dates = arrivals.get(stay.product_id) ?? new Set<string>()
      dates.add(date)
      arrivals.set(stay.product_id, dates)
    }
  }
  const invalidDates = new Set<string>()
  const rows = payload.homes.map(({ nights, ...entry }) => {
    const productId = entry.home.product_id
    const claimed = arrivals.get(productId)
    const byDate = new Map<string, DisplayNight>()
    for (const [date, night] of previousRows.get(productId) ?? []) {
      if (!retainedDate(date)) continue
      const departure = departures.size && night.booking_id ? departures.get(night.booking_id) : undefined
      const released = departure && stayCoversNight(departure.before, departure.before.product_id, date) &&
        !stayCoversNight(departure.after, departure.before.product_id, date)
      if (released || claimed?.has(date)) invalidDates.add(date)
      else byDate.set(date, night)
    }
    const prices = payload.price_labels[entry.home.currency]
    for (const night of nights) {
      byDate.set(night.date, displayNight(night, prices))
    }
    return { ...entry, nights: byDate }
  })

  // Dates read before a home became visible do not satisfy that home's viewport.
  const earlier = rows.every(row => previousRows.has(row.home.product_id)) ? trusted?.windows ?? [] : []
  const invalid = [...invalidDates].sort()
  const windows: CalendarWindow[] = []
  const cover = (from: string, to: string) => {
    if (from >= to) return
    const last = windows.at(-1)
    if (!last || last.to < from) windows.push({ from, to })
    else if (last.to < to) last.to = to
  }
  for (const window of [...earlier, { from: payload.from, to: payload.to }].sort((a, b) => a.from.localeCompare(b.from))) {
    if (!overlaps(window, limit)) continue
    let from = window.from < limit.from ? limit.from : window.from
    const to = window.to > limit.to ? limit.to : window.to
    for (const date of invalid) {
      if (date < from) continue
      if (date >= to) break
      cover(from, date)
      from = addLocalDays(date, 1)
    }
    cover(from, to)
  }
  return { key, rows, bookings, windows, manage: payload.manage,
    can_create_stay: payload.calendar.can_create_stay, presentation: payload.presentation }
}

export function useHomeCalendar({ scope, operation, viewport, prefetch, read, revision }: {
  scope: string
  operation: HomeCalendarOperation
  viewport: CalendarWindow | null
  // Dates read after the viewport is loaded, so they are ready before they scroll into view.
  prefetch?: CalendarWindow | null
  read: (endpoint: string, signal: AbortSignal) => Promise<unknown>
  revision?: number | string
}) {
  const [cache, setCache] = useState<CalendarCache>()
  const [attempt, setAttempt] = useState(0)
  const reload = useCallback(() => setAttempt(previous => previous + 1), [])
  // Homes a change named since their dates were last read.
  const [changed, setChanged] = useState<readonly string[]>([])
  const reread = useCallback((home: string) => setChanged(homes => homes.includes(home) ? homes : [...homes, home]), [])
  const { endpoint, max_days: maxDays } = operation
  const { root, product } = useMemo(() => inventoryScope(endpoint), [endpoint])
  const basis = JSON.stringify([scope, endpoint])
  const key = JSON.stringify([basis, revision, attempt])
  const active = cache?.key === key ? cache : undefined
  // The previous revision stays drawn until this one's dates arrive.
  const drawn = active ?? (cache?.basis === basis && !cache.failure ? cache : undefined)
  const from = viewport?.from
  const to = viewport?.to
  const aheadFrom = prefetch?.from
  const aheadTo = prefetch?.to
  if (viewport && (!isValidCalendarDate(from) || !isValidCalendarDate(to) || from >= to)) throw new Error('Invalid calendar viewport dates.')
  const pending = useRef<{ window: CalendarWindow; controller: AbortController } | null>(null)

  useEffect(() => () => {
    pending.current?.controller.abort()
    pending.current = null
  }, [key])

  useEffect(() => {
    const visible = from && to ? { from, to } : null
    const ahead = visible && aheadFrom && aheadTo && aheadFrom <= visible.from && aheadTo >= visible.to ? { from: aheadFrom, to: aheadTo } : visible
    if (pending.current && (!ahead || !overlaps(pending.current.window, ahead))) {
      pending.current.controller.abort()
      pending.current = null
    }
    // A failed read stops further reads until the user retries, wherever its dates are.
    if (!visible || pending.current || active?.failure) return
    const missing = firstMissingWindow(visible, active?.windows ?? [], maxDays) ??
      (active && firstMissingWindow(ahead!, active.windows, maxDays))
    // A changed home is read again once the dates on screen are, across the dates already read. A home not shown has nothing to read again.
    const homes = missing || !active ? [] : changed.filter(id => active.rows.some(row => row.home.product_id === id))
    if (!missing && changed.length) setChanged([])
    if (!missing && !homes.length) return

    const controller = new AbortController()
    pending.current = { window: missing ?? visible, controller }
    const buffer = Math.min(maxDays, calendarDayOffset(visible.from, visible.to))
    const limit = { from: addLocalDays(ahead!.from, -buffer), to: addLocalDays(ahead!.to, buffer) }
    async function load() {
      try {
        if (missing) {
          const response = await read(`${endpoint}&from=${missing.from}&to=${missing.to}`, controller.signal)
          if (controller.signal.aborted) return
          const payload = readCalendarPayload(response, missing, root, product)
          pending.current = null
          setCache(previous => ({ ...extendCache(key, previous?.key === key ? previous : undefined, payload, limit), basis }))
          return
        }
        const only = product ? '' : `&product_ids=${encodeURIComponent(JSON.stringify(homes))}`
        const payloads: HomeCalendarWindow[] = []
        for (const covered of active!.windows) {
          for (let start = covered.from; start < covered.to; start = addLocalDays(start, maxDays)) {
            const end = addLocalDays(start, maxDays)
            const window = { from: start, to: end < covered.to ? end : covered.to }
            const response = await read(`${endpoint}${only}&from=${window.from}&to=${window.to}`, controller.signal)
            // Dates scrolled away mid-read leave these homes changed.
            if (controller.signal.aborted) return setChanged(later => [...new Set([...homes, ...later])])
            payloads.push(readCalendarPayload(response, window, root, product))
          }
        }
        pending.current = null
        setCache(previous => previous?.key === key ? payloads.reduce(replaceHomes, previous) : previous)
      } catch (error) {
        if (controller.signal.aborted) return
        pending.current = null
        const failure = error instanceof Error ? error : new Error(String(error))
        setCache(previous => ({ ...(previous?.key === key ? previous : { ...emptyData, windows: [] }), key, basis, failure }))
      }
    }
    void load()
  }, [active, aheadFrom, aheadTo, basis, changed, endpoint, from, key, maxDays, product, read, root, to])

  const error = viewport && active?.failure ? active.failure : null
  const { rows, bookings, manage, can_create_stay, presentation } = drawn ?? emptyData
  return { rows, bookings, manage, can_create_stay, presentation, error,
    loading: !!viewport && !error && !!firstMissingWindow(viewport, drawn?.windows ?? [], maxDays), reload, reread }
}

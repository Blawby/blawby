import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { useMessage } from '../catalog/ink'
import type { CatalogScreenDocument } from '../../../../shared/catalog-screen'
import { dashboardPresentation } from '../../../../shared/dashboard-presentation'
import { addLocalDays, calendarDayOffset } from '../../../../shared/calendar-date'
import { homeCalendarWindowSchema, type CalendarNight, type CalendarPresentation, type CalendarPriceLabel, type CalendarStay, type CalendarStaySegment, type CalendarWindow, type HomeCalendarOperation, type HomeCalendarViewport, type HomeCalendarWindow } from '../../../../shared/home-calendar-viewport'
import { homeCalendarToday } from '../../../../shared/business-calendar'

export { addLocalDays as addCalendarDays, calendarDayOffset } from '../../../../shared/calendar-date'
export { homeCalendarViewportSchema } from '../../../../shared/home-calendar-viewport'
export type {
  CalendarHome, CalendarNight, CalendarPresentation, CalendarStay, CalendarWindow,
  HomeCalendarOperation, HomeCalendarViewport, NightEditor,
} from '../../../../shared/home-calendar-viewport'

/** The night sheet while its nights are read: only what is already certain, never a control the read could take away. */
export function nightSheetPreview(title: string): CatalogScreenDocument {
  return { title, presentation: dashboardPresentation, compact_sheet: true, fields: [], rows: [] }
}

type DisplayNight = CalendarNight & { priceLabel: CalendarPriceLabel | null }

export type CalendarRow = Omit<HomeCalendarWindow['homes'][number], 'nights'> & {
  nights: ReadonlyMap<string, DisplayNight>
}

interface CalendarData {
  rows: readonly CalendarRow[]
  bookings: ReadonlyMap<string, CalendarStay>
  /** The parts of stays moved partway through, by their segment keys: each home's bar for them. */
  segments: ReadonlyMap<string, CalendarStaySegment>
  manage?: boolean
  can_create_stay?: boolean
  presentation?: CalendarPresentation
}

interface CalendarCache extends CalendarData {
  key: string
  windows: CalendarWindow[]
  next_cursor?: string | null
}

const emptyData: CalendarData = { rows: [], bookings: new Map(), segments: new Map() }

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

function checkCalendarPayload(payload: HomeCalendarWindow, window: CalendarWindow, root: string, product: string | null, todayByTimezone: HomeCalendarViewport['today_by_timezone']): HomeCalendarWindow {
  if (payload.from !== window.from || payload.to !== window.to) throw new Error('Unexpected calendar dates.')
  const dates = Array.from({ length: calendarDayOffset(window.from, window.to) }, (_, index) => addLocalDays(window.from, index))
  const homes = new Set<string>()
  const withinDashboard = (to: string) => to.startsWith(root) && !to.includes('\\')
  for (const { home, to, night_editor: editor, nights } of payload.homes) {
    if (homes.has(home.product_id) || (product !== null && home.product_id !== product) || (to && !withinDashboard(to)) ||
      nights.length !== dates.length || nights.some((night, index) => night.date !== dates[index])) {
      throw new Error('Unexpected calendar home or nights.')
    }
    homeCalendarToday(todayByTimezone, home.timezone)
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
  const segments = new Set<string>()
  for (const part of payload.segments ?? []) {
    if (segments.has(part.segment_key) || !homes.has(part.product_id) || part.check_in_date >= window.to || part.check_out_date < window.from) {
      throw new Error('Unexpected calendar stay.')
    }
    segments.add(part.segment_key)
  }
  return payload
}

export function extendCache(key: string, previous: CalendarCache | undefined, payload: HomeCalendarWindow, limit: CalendarWindow): CalendarCache {
  // The latest response owns row order and access. Permission changes retire older dates.
  const trusted = previous?.manage === payload.manage ? previous : undefined
  const previousRows = new Map(trusted?.rows.map(row => [row.home.product_id, row.nights]))
  const productIds = new Set(payload.homes.map(row => row.home.product_id))
  const incoming = new Map(payload.bookings.map(stay => [stay.booking_id, stay]))
  const bookings = new Map<string, CalendarStay>()
  const departures = new Map<string, { before: CalendarStay; after?: CalendarStay }>()
  // A stay record can describe dates beyond the nights returned in the same response.
  const retainedDate = (date: string) => date >= limit.from && date < limit.to && (date < payload.from || date >= payload.to)
  const invalidDates = new Set<string>()
  // A moved stay at another version may have left its nights free or at another home, on dates this response does not cover.
  const readAgain = ({ check_in_date, check_out_date }: CalendarStay) => {
    for (let date = check_in_date; date < check_out_date; date = addLocalDays(date, 1)) if (retainedDate(date)) invalidDates.add(date)
  }
  // The server includes departures on the first morning when it lists bookings.
  const reportedInWindow = (stay: CalendarStay) => stay.check_in_date < payload.to && stay.check_out_date >= payload.from
  for (const before of trusted?.bookings.values() ?? []) {
    const after = incoming.get(before.booking_id)
    if (after) {
      if (after.version !== before.version) readAgain(before)
      if (after.product_id !== before.product_id || after.check_in_date > before.check_in_date || after.check_out_date < before.check_out_date) {
        departures.set(before.booking_id, { before, after })
      }
    } else if (productIds.has(before.product_id)) {
      if (reportedInWindow(before)) departures.set(before.booking_id, { before })
      else if (before.check_in_date < limit.to && before.check_out_date >= limit.from) bookings.set(before.booking_id, before)
    }
  }

  // A moved stay's parts in the dates read now replace the ones kept from before; its parts outside them are kept while the stay is at the version they were read at.
  const incomingParts = payload.segments ?? []
  const segments = new Map<string, CalendarStaySegment>()
  for (const before of trusted?.segments.values() ?? []) {
    const departure = departures.get(before.booking_id)
    // A stay gone from its dates, as one cancelled, leaves the nights of every home it was at.
    if (departure && !departure.after) {
      readAgain(before)
      continue
    }
    if (productIds.has(before.product_id) && reportedInWindow(before)) continue
    const parts = incomingParts.filter(part => part.booking_id === before.booking_id)
    const stay = incoming.get(before.booking_id) ?? parts[0]
    if (stay && stay.version !== before.version) {
      readAgain(before)
      continue
    }
    if (parts.some(part => part.check_in_date < before.check_out_date && before.check_in_date < part.check_out_date)) continue
    const { product_id, check_in_date, check_out_date, segment_key, continues_from, continues_to } = before
    if (check_in_date < limit.to && check_out_date >= limit.from) segments.set(segment_key, { ...(stay ?? before), product_id, check_in_date, check_out_date, segment_key, continues_from, continues_to })
  }
  for (const part of incomingParts) segments.set(part.segment_key, part)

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
  return { key, rows, bookings, segments, windows, manage: payload.manage,
    can_create_stay: payload.calendar.can_create_stay, presentation: payload.presentation, next_cursor: payload.pagination?.next_cursor }
}

function displayNight(night: CalendarNight, prices: HomeCalendarWindow['price_labels'][string] | undefined): DisplayNight {
  return { ...night, priceLabel: !night.booking_id && night.price_minor !== null ? prices![night.price_minor]! : null }
}

/** The dates of the homes a change named, read again. Every other home keeps what it shows. */
function replaceHomes(page: CalendarCache, payload: HomeCalendarWindow): CalendarCache {
  const read = new Map(payload.homes.map(row => [row.home.product_id, row]))
  const rows = page.rows.map((row) => {
    const next = read.get(row.home.product_id)
    if (!next) return row
    const { nights, ...entry } = next
    const byDate = new Map(row.nights)
    for (const night of nights) byDate.set(night.date, displayNight(night, payload.price_labels[entry.home.currency]))
    return { ...entry, nights: byDate }
  })
  // A stay or part its home no longer reports in these dates has left them.
  const left = (stay: { product_id: string; check_in_date: string; check_out_date: string }) =>
    read.has(stay.product_id) && stay.check_in_date < payload.to && stay.check_out_date >= payload.from
  const bookings = new Map(payload.bookings.map(stay => [stay.booking_id, stay]))
  for (const [id, stay] of page.bookings) if (!bookings.has(id) && !left(stay)) bookings.set(id, stay)
  const segments = new Map((payload.segments ?? []).map(part => [part.segment_key, part]))
  for (const [key, part] of page.segments) if (!segments.has(key) && !left(part)) segments.set(key, part)
  return { ...page, rows, bookings, segments }
}

export function useHomeCalendar({ scope, operation, todayByTimezone, viewport, read, say, revision, first, search, initialSearch }: {
  scope: string
  operation: HomeCalendarOperation
  todayByTimezone: HomeCalendarViewport['today_by_timezone']
  viewport: CalendarWindow | null
  read: (endpoint: string, signal: AbortSignal) => Promise<unknown>
  say: ReturnType<typeof useMessage>
  revision?: number | string
  first?: HomeCalendarWindow
  search: string
  initialSearch: string
}) {
  const { endpoint, max_days: maxDays } = operation
  const { root, product } = useMemo(() => inventoryScope(endpoint), [endpoint])
  const paged = new URLSearchParams(endpoint.split('?')[1]).get('view') === 'homes_page'
  const [reset, setReset] = useState(0)
  const key = JSON.stringify([scope, endpoint, revision, paged ? search : '', reset])
  const [saved, setSaved] = useState<{ key: string; pages: CalendarCache[]; request: AbortController }>()
  const seeded = useMemo(() => {
    if (!first || reset || (paged && search !== initialSearch)) return []
    const dates = { from: first.from, to: first.to }
    return [extendCache(key, undefined, checkCalendarPayload(first, dates, root, product, todayByTimezone), dates)]
  }, [first, initialSearch, key, paged, product, reset, root, search, todayByTimezone])
  const pages = saved?.key === key ? saved.pages : seeded
  const [wanted, setWanted] = useState<{ key: string; count: number }>()
  const [failure, setFailure] = useState<{ key: string; index: number; request: AbortController; message: string }>()
  const pending = useRef<AbortController | null>(null)
  const rereading = useRef(false)
  const error = failure?.key === key ? failure : undefined
  const [refresh, setRefresh] = useState<{ key: string; window: CalendarWindow; index: number }>()
  const nextCursor = pages.at(-1)?.next_cursor
  const more = useCallback(() => {
    if (nextCursor && !error) {
      const count = pages.length + 1
      setWanted(current => current?.key === key && current.count === count ? current : { key, count })
    }
  }, [error, key, nextCursor, pages.length])
  const reload = useCallback(() => setFailure(undefined), [])
  const start = useCallback(() => setReset(value => value + 1), [])
  // Homes a change named since their dates were last read.
  const [changed, setChanged] = useState<readonly string[]>([])
  const rereadHome = useCallback((home: string) => setChanged(homes => homes.includes(home) ? homes : [...homes, home]), [])
  const reread = useCallback((window: CalendarWindow) => {
    pending.current?.abort()
    pending.current = null
    setRefresh({ key, window, index: 0 })
  }, [key])
  const from = viewport?.from
  const to = viewport?.to

  useEffect(() => () => {
    pending.current?.abort()
    pending.current = null
  }, [key])
  // A read for dates no longer in view is dropped; one that reads saved dates again is of those dates wherever the view moves.
  useEffect(() => () => {
    if (rereading.current) return
    pending.current?.abort()
    pending.current = null
  }, [from, to])

  useEffect(() => {
    // Keep the request in flight until its page or failure is committed.
    // FlatList can report the same end again while those rows are rendering.
    if (pending.current === saved?.request || pending.current === failure?.request) pending.current = null
    if (!from || !to || pending.current || error) return
    const visible = { from, to }
    const refreshNow = refresh?.key === key && refresh.index < pages.length ? refresh : undefined
    let index = refreshNow?.index ?? pages.findIndex(page => firstMissingWindow(visible, page.windows, maxDays))
    if (index === -1 && (!pages.length || nextCursor && wanted?.key === key && wanted.count > pages.length)) index = pages.length
    if (index === -1) {
      // A changed home is read again once the dates on screen are, across the dates already read. A home not shown has nothing to read again.
      const homes = changed.filter(id => pages.some(page => page.rows.some(row => row.home.product_id === id)))
      if (changed.length) setChanged([])
      if (!homes.length) return
      const controller = new AbortController()
      pending.current = controller
      rereading.current = true
      const query = new URLSearchParams(endpoint.split('?')[1])
      if (!product) {
        query.set('view', 'all_homes')
        query.set('product_ids', JSON.stringify(homes))
      }
      const readHomes = async () => {
        try {
          const reads: Array<[number, HomeCalendarWindow]> = []
          for (const [at, page] of pages.entries()) {
            if (!page.rows.some(row => homes.includes(row.home.product_id))) continue
            for (const covered of page.windows) {
              for (let start = covered.from; start < covered.to; start = addLocalDays(start, maxDays)) {
                const end = addLocalDays(start, maxDays)
                const window = { from: start, to: end < covered.to ? end : covered.to }
                query.set('from', window.from)
                query.set('to', window.to)
                const result = await read(endpoint.split('?')[0] + '?' + query, controller.signal)
                if (controller.signal.aborted) return
                reads.push([at, checkCalendarPayload(homeCalendarWindowSchema.parse(result), window, root, product, todayByTimezone)])
              }
            }
          }
          setSaved((current) => {
            const loaded = current?.key === key ? [...current.pages] : [...seeded]
            for (const [at, payload] of reads) if (loaded[at]) loaded[at] = replaceHomes(loaded[at], payload)
            return { key, pages: loaded, request: controller }
          })
        } catch (cause) {
          if (!controller.signal.aborted) setFailure({ key, index: 0, request: controller, message: say(cause, 'read') })
        }
      }
      void readHomes()
      return
    }
    const window = refreshNow?.window ?? firstMissingWindow(visible, pages[index]?.windows ?? [], maxDays)
    if (!window) return
    const query = new URLSearchParams(endpoint.split('?')[1])
    query.set('from', window.from)
    query.set('to', window.to)
    if (paged && search) query.set('q', search)
    const cursor = pages[index - 1]?.next_cursor
    if (cursor) query.set('cursor', cursor)
    const controller = new AbortController()
    pending.current = controller
    rereading.current = refreshNow !== undefined
    // Dates read again keep the others already read: a panel beside the grid narrows the view, and closing it shows them.
    const held = [visible, window, ...refreshNow ? pages[index]!.windows : []]
    const limit = { from: held.map(dates => dates.from).sort()[0]!, to: held.map(dates => dates.to).sort().at(-1)! }
    async function load() {
      try {
        const result = await read(endpoint.split('?')[0] + '?' + query, controller.signal)
        if (controller.signal.aborted) return
        const payload = checkCalendarPayload(homeCalendarWindowSchema.parse(result), window!, root, product, todayByTimezone)
        setSaved(current => {
          const loaded = current?.key === key ? [...current.pages] : [...seeded]
          const prior = loaded[index]
          const page = extendCache(key, prior, payload, limit)
          loaded[index] = page
          if (prior && prior.next_cursor !== page.next_cursor) loaded.length = index + 1
          return { key, pages: loaded, request: controller }
        })
        if (refreshNow) setRefresh(refreshNow.index + 1 < pages.length ? { ...refreshNow, index: refreshNow.index + 1 } : undefined)
      } catch (cause) {
        if (!controller.signal.aborted) setFailure({ key, index, request: controller, message: say(cause, 'read') })
      }
    }
    void load()
  }, [changed, endpoint, error, failure, from, key, maxDays, nextCursor, paged, pages, product, read, refresh, root, saved, say, search, seeded, to, todayByTimezone, wanted])

  const rows = useMemo(() => [...new Map(pages.flatMap(page => page.rows.map(row => [row.home.product_id, row] as const))).values()], [pages])
  const bookings = useMemo(() => new Map(pages.flatMap(page => [...page.bookings])), [pages])
  const segments = useMemo(() => new Map(pages.flatMap(page => [...page.segments])), [pages])
  const { manage, can_create_stay, presentation } = pages[0] ?? emptyData
  return {
    rows, bookings, segments, manage, can_create_stay, presentation, error: error && (!pages.length || error.index < pages.length) ? error.message : null,
    moreError: Boolean(error && pages.length && error.index === pages.length), hasMore: Boolean(nextCursor),
    loading: Boolean(viewport && !error && (!pages.length || pages.some(page => firstMissingWindow(viewport, page.windows, maxDays)))),
    loadingMore: Boolean(!error && wanted?.key === key && wanted.count > pages.length && nextCursor), more,
    rereading: Boolean(!error && refresh?.key === key && refresh.index < pages.length), pages: pages.length, reload, start, reread, rereadHome,
  }
}

import { dateTimeFormat } from '../utils/timezone.ts'
import { addLocalDays } from './calendar-date'
import type { CalendarNight, CalendarPresentation, CalendarStay, HomeCalendarViewport } from './home-calendar-viewport'

/** A night the host can select: an open or blocked one, from the home's own today on. The server refuses a change to an earlier night. */
export function calendarNightSelects(night: CalendarNight, editable: boolean, today: string) {
  return editable && !night.booking_id && night.date >= today
}

export function calendarOpensReservation(destination: URL, calendar: URL) {
  return destination.pathname.startsWith(calendar.pathname.replace(/\/$/, '') + '/reservation/')
}

export function homeMinimumLabel(template: string, nights: number | undefined) {
  return template && nights !== undefined ? template.replace('{value_1}', String(nights)) : undefined
}

/** What a home's name opens on web: its settings carry the calendar the settings button carries, so both return to the same days. */
export function calendarHomeTo(to: string, settingsTo: string | undefined) {
  const [path, query] = to.split('?')
  const scope = new URLSearchParams(query)
  for (const [name, value] of new URLSearchParams(settingsTo?.split('?')[1])) scope.set(name, value)
  return path + (scope.size ? '?' + scope : '')
}

/** A stay drawn on a home's row: the whole stay, or one home's part of a stay the host moved partway through. */
export type CalendarBarStay = CalendarStay & { segment_key?: string; continues_from?: boolean; continues_to?: boolean }

export type VisibleStay = {
  stay: CalendarBarStay
  /** The bar's own key: its stay's, or its part's when the stay went on at another home. */
  key: string
  day: { date: string; label: string }
  left: number; right: number; startsHere: boolean; endsHere: boolean
  /** Where the bar is drawn: one part, except where a third stay on the same nights leaves its place to the count. */
  parts: BarPart[]
  /** Its unpaid stretches, in the server's order, across the window. */
  /** Its nights the server says are paid. */
  paid: { left: number; right: number } | null; dues: BarDue[]
}
export type BarPart = { left: number; right: number; top: number; height: number }
/** `at` is where its nights begin. */
export type BarCrowd = BarPart & Omit<CountedStays, 'from' | 'to'> & { at: number }
export type HomeStays = { bars: VisibleStay[]; crowds: BarCrowd[] }
type BarDue = { left: number; right: number; owed: boolean; label: string }

/** The row the bar's sizes are written for; a row grown for larger text grows them alike. */
const ROW_HEIGHT = 64
const CROWD_WIDTH = 34
const barKey = (stay: CalendarBarStay) => stay.segment_key ?? stay.booking_id

type Dates = { from: string; to: string }
/** How many stays a count stands for on each of its nights, and every stay it stands for on any of them. */
type CountedStays = Dates & { count: number; stays: CalendarBarStay[] }
export type StayLanes = {
  /** The lane of each stay that shares a night of its home, by the bar's key. A stay alone on its nights has none. */
  lanes: Map<string, Array<Dates & { lane: number }>>
  /** The nights of each home that hold more stays than the two lanes draw. */
  crowds: Map<string, CountedStays[]>
}

/**
 * The lanes of stays that hold the same nights of a home, from the stays' own dates, so a bar's lane does not depend on which dates are drawn.
 * Each stay keeps one lane for its whole length, the holder first. A stay with neither lane free throughout takes one on the nights where at most
 * two stays coincide, and is counted on the others.
 */
export function stayLanes(bookings: Iterable<CalendarBarStay>): StayLanes {
  const result: StayLanes = { lanes: new Map(), crowds: new Map() }
  const homes = new Map<string, CalendarBarStay[]>()
  for (const stay of bookings) {
    const home = homes.get(stay.product_id)
    if (home) home.push(stay)
    else homes.set(stay.product_id, [stay])
  }
  for (const [home, stays] of homes) {
    stays.sort((a, b) => a.check_in_date.localeCompare(b.check_in_date))
    let group: CalendarBarStay[] = [], end = ''
    for (const stay of stays) {
      if (stay.check_in_date >= end) { shareLanes(home, group, result); group = [] }
      group.push(stay)
      if (stay.check_out_date > end) end = stay.check_out_date
    }
    shareLanes(home, group, result)
  }
  return result
}

function shareLanes(home: string, group: CalendarBarStay[], { lanes, crowds }: StayLanes) {
  if (group.length < 2) return
  const order = group.sort((a, b) => Number(Boolean(a.overbooked)) - Number(Boolean(b.overbooked))
    || a.check_in_date.localeCompare(b.check_in_date) || barKey(a).localeCompare(barKey(b)))
  const placed: Array<{ stay: CalendarBarStay; lane: number }> = []
  const waiting: CalendarBarStay[] = []
  for (const stay of order) {
    const lane = [0, 1].find(at => !placed.some(other => other.lane === at
      && other.stay.check_in_date < stay.check_out_date && stay.check_in_date < other.stay.check_out_date))
    if (lane === undefined) { waiting.push(stay); continue }
    placed.push({ stay, lane })
    lanes.set(barKey(stay), [{ from: stay.check_in_date, to: stay.check_out_date, lane }])
  }
  if (!waiting.length) return
  const dates = [...new Set(group.flatMap(stay => [stay.check_in_date, stay.check_out_date]))].sort()
  const counted: CountedStays[] = []
  for (let index = 0; index + 1 < dates.length; index++) {
    const from = dates[index]!, to = dates[index + 1]!
    const holds = (stay: CalendarBarStay) => stay.check_in_date <= from && stay.check_out_date >= to
    const taken = placed.filter(({ stay }) => holds(stay)).map(({ lane }) => lane)
    const hidden: CalendarBarStay[] = []
    for (const stay of waiting) {
      if (!holds(stay)) continue
      const drawn = lanes.get(barKey(stay)) ?? []
      const last = drawn.at(-1)
      const before = last?.to === from ? last : undefined
      const lane = before && !taken.includes(before.lane) ? before.lane : [0, 1].find(at => !taken.includes(at))
      if (lane === undefined) { hidden.push(stay); continue }
      taken.push(lane)
      if (before?.lane === lane) before.to = to
      else lanes.set(barKey(stay), [...drawn, { from, to, lane }])
    }
    const last = counted.at(-1)
    if (!hidden.length) continue
    if (last?.to === from && last.count === hidden.length) {
      last.to = to
      last.stays.push(...hidden.filter(stay => !last.stays.includes(stay)))
    } else counted.push({ from, to, count: hidden.length, stays: hidden })
  }
  // A stay drawn on none of its nights is counted on them all.
  for (const stay of waiting) if (!lanes.has(barKey(stay))) lanes.set(barKey(stay), [])
  if (counted.length) crowds.set(home, [...crowds.get(home) ?? [], ...counted])
}

// Arrivals and departures meet one third of the way through the turnover day.
export function staysInView(bookings: Iterable<CalendarBarStay>, { lanes, crowds }: StayLanes, columns: VisibleStay['day'][], dayWidth: number, rowHeight: number) {
  const rows = new Map<string, HomeStays>()
  const indices = new Map(columns.map((column, index) => [column.date, index]))
  const first = columns[0]!.date
  const last = columns[columns.length - 1]!.date
  const trackEnd = columns.length * dayWidth
  const at = (date: string) => { const index = indices.get(date); return index === undefined ? date < first ? 0 : trackEnd : (index + 1 / 3) * dayWidth }
  const { height, lane, laneGap } = allHomesVisual.reservation
  const scale = rowHeight / ROW_HEIGHT
  const alone = { top: (ROW_HEIGHT - height) / 2 * scale, height: height * scale }
  const laneTop = (index: number) => ((ROW_HEIGHT - 2 * lane - laneGap) / 2 + index * (lane + laneGap)) * scale
  for (const stay of bookings) {
    if (stay.check_out_date < first || stay.check_in_date > last) continue
    const start = indices.get(stay.check_in_date)
    const end = indices.get(stay.check_out_date)
    const left = start === undefined ? 0 : at(stay.check_in_date) + 2
    const right = end === undefined ? trackEnd : at(stay.check_out_date) - 2
    const between = ({ from, to }: Dates) => ({
      left: from <= stay.check_in_date ? left : Math.max(left, at(from)),
      right: to >= stay.check_out_date ? right : Math.min(right, at(to)),
    })
    const shared = lanes.get(barKey(stay))
    const paid = paidNights(stay)
    // A part that goes on at another home has a straight edge there, not a check-in or checkout end.
    const bar: VisibleStay = { stay, key: barKey(stay), day: columns[start ?? 0]!, left, right,
      startsHere: start !== undefined && !stay.continues_from, endsHere: end !== undefined && !stay.continues_to,
      parts: (shared ? shared.map(part => ({ ...between(part), top: laneTop(part.lane), height: lane * scale })) : [{ left, right, ...alone }])
        .filter(part => part.left < part.right),
      paid: paid && between(paid), dues: (stay.dues ?? []).map(due => ({ ...between(due), owed: due.owed, label: due.label })).filter(due => due.left < due.right) }
    const row = rows.get(stay.product_id)
    if (row) row.bars.push(bar)
    else rows.set(stay.product_id, { bars: [bar], crowds: [] })
  }
  for (const [home, counted] of crowds) {
    const row = rows.get(home)
    for (const { from, to, count, stays } of counted) {
      const left = at(from), under = row?.bars.flatMap(bar => bar.parts).find(part => part.top === laneTop(1) && part.left < at(to) && part.right > left)
      if (!under) continue
      // The count is at the end of its nights in the second lane; the stay that ends there stops before it.
      const right = Math.min(at(to), under.right), width = Math.min(CROWD_WIDTH, (right - left) / 2)
      if (right === under.right) under.right -= width
      row!.crowds.push({ left: right - width, right, top: under.top, height: under.height, count, stays, at: left })
    }
  }
  return rows
}

export type BarState = 'unknown' | 'paid' | 'upcoming' | 'overdue'

/**
 * The nights the server says are paid: only of a stay that costs something, whose status is paid, and that still holds the money. A stay with a rent
 * schedule is paid on its billed months; any other, whole, once what was paid and kept covers its total.
 */
function paidNights(stay: PaidStay): Dates | null {
  const { payment_status: status, total_minor: total = 0, paid_minor: paid = 0 } = stay
  if ((status !== 'paid' && status !== 'overpaid') || total <= 0) return null
  return stay.billed_nights ?? (paid >= total ? { from: stay.check_in_date, to: stay.check_out_date } : null)
}
type PaidStay = Pick<CalendarStay, 'payment_status' | 'total_minor' | 'paid_minor' | 'billed_nights' | 'check_in_date' | 'check_out_date'>

/**
 * What a stay's money says in words: its unpaid parts, or, with none, whether it is paid: whole, or through the last night billed. A bar whose first
 * nights were never billed has no one true date to say.
 */
export function stayPaymentWords(stay: PaidStay & Pick<CalendarStay, 'dues'>, labels: HomeCalendarViewport['labels']['payment_states'], day: (date: string) => string): string[] {
  const dues = stay.dues ?? []
  if (dues.length) return [...dues.some(due => due.owed) ? [labels.overdue] : [], ...dues.some(due => !due.owed) ? [labels.upcoming] : []]
  const paid = paidNights(stay)
  if (!paid || paid.from > stay.check_in_date || paid.to <= stay.check_in_date) return [labels.unknown]
  return [paid.to >= stay.check_out_date ? labels.paid : labels.paid_through.replace('{value_1}', day(addLocalDays(paid.to, -1)))]
}

/** What a stretch of a bar shows. `alone` is the one item, centred, of a stretch with no room for two. */
export type BarAnatomy = { alert: boolean; mark: boolean; name?: 'name' | 'initial'; guests: boolean; status: boolean; amount: boolean; alone: boolean }
export type BarStretch = { left: number; right: number; state: BarState; amount?: string; anatomy: BarAnatomy
  /** The width on screen that its status icon, its amount and its guest count each need, beside all that outlasts them. */
  room: { status: number; amount: number; guests: number }
  /** How far its status icon moves to take the place of an amount with no room. */
  amountWidth: number }

/** A character's width in Poppins Medium in hundredths of its size, from the space to the tilde. */
const POPPINS = '2633338865807718505051722359255265355860656465566464253162785954997063787153527871275764458973796079646157697099666156497249668026686860686234686527275627996564686839543865588350594852335256'
/** A line of text's width, estimated from its characters, so a bar's layout reads nothing back from the page. */
export function barTextWidth(text: string, fontSize: number) {
  let hundredths = 0
  for (const char of text) {
    // An accented letter is as wide as its base.
    const at = (char < '\x7f' ? char : char.normalize('NFD')).charCodeAt(0) - 32
    hundredths += at < 95 ? Number(POPPINS.slice(at * 2, at * 2 + 2)) : /\p{M}/u.test(char) ? 0
      : /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u30ff\uff00-\uffef]/u.test(char) ? 100 : /\s/.test(char) ? 26 : 80
  }
  return hundredths / 100 * fontSize
}

/** A longer name than this gives up its end before the bar gives up anything else. */
const NAME_ROOM = 64

type BarContent = { overbooked?: boolean; channel?: boolean; name?: string; guests?: number; amount?: string }
function barItems(content: BarContent, scale: number) {
  const { gap, mark, icon, initial, name: nameStyle, figure } = allHomesVisual.reservation
  const words = (text: string, size: number) => barTextWidth(text, size) * scale
  const status = content.amount !== undefined
  return {
    alert: content.overbooked ? icon : 0, mark: content.channel ? mark : 0,
    name: content.name === undefined ? 0 : Math.min(words(content.name, nameStyle.fontSize), NAME_ROOM * scale), initial: content.name === undefined ? 0 : initial,
    guests: content.guests ? icon + gap + words(String(content.guests), figure.fontSize) : 0,
    status: status ? icon : 0, amount: status ? words(content.amount!, figure.fontSize) : 0,
  }
}
type BarItem = keyof ReturnType<typeof barItems>
function lineWidth(sizes: Record<BarItem, number>, items: BarItem[]) {
  const { padding, gap } = allHomesVisual.reservation
  const shown = items.map(item => sizes[item]).filter(Boolean)
  return 2 * padding + shown.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, shown.length - 1)
}

/**
 * What fits in a stretch of a bar. As it narrows the guest count goes first, then the amount, then the channel's mark, and then the name becomes its
 * initial. The status icon and the overbooked mark stay to the end; a stretch with no room for two items keeps one, centred.
 */
export function barAnatomy(width: number, content: BarContent, scale = 1): BarAnatomy {
  const sizes = barItems(content, scale)
  const status = content.amount !== undefined
  const steps: BarItem[][] = [
    ['alert', 'mark', 'name', 'guests', 'status', 'amount'], ['alert', 'mark', 'name', 'status', 'amount'],
    ['alert', 'mark', 'name', 'status'], ['alert', 'name', 'status'], ['alert', 'initial', 'status'],
    ...content.overbooked && status ? [['alert' as const, 'status' as const]] : [],
  ]
  const step = steps.find(items => lineWidth(sizes, items) <= width)
  const shows = (item: BarItem) => Boolean(step?.includes(item) && sizes[item])
  if (step) return { alert: shows('alert'), mark: shows('mark'), name: shows('name') ? 'name' : shows('initial') ? 'initial' : undefined, guests: shows('guests'), status, amount: shows('amount'), alone: false }
  const alert = !status && Boolean(content.overbooked)
  return { alert, mark: false, name: status || alert || content.name === undefined ? undefined : 'initial', guests: false, status, amount: false, alone: true }
}

/**
 * Each part of a bar as its stretches, cut where an unpaid or a paid part of the stay begins or ends. A stretch takes its most urgent amount, owed before upcoming,
 * and counts the others on the same nights. The guest is named once, on the first stretch with room for the name, or else on the widest.
 * No stretch shows more than fits in `inView`, the width of the dates on screen.
 */
export function barStretches(bar: VisibleStay, scale = 1, inView = Infinity): BarStretch[][] {
  const { stay } = bar
  const parts = bar.parts.map(part => {
    const edges = [...new Set([part.left, part.right, ...[...bar.dues, ...bar.paid ? [bar.paid] : []].flatMap(({ left, right }) => [left, right])])].filter(edge => edge >= part.left && edge <= part.right).sort((a, b) => a - b)
    return edges.slice(1).map((right, index) => {
      const left = edges[index]!
      const dues = bar.dues.filter(due => due.left <= left && due.right >= right)
      const due = dues.find(entry => entry.owed) ?? dues[0]
      return { left, right, state: due ? due.owed ? 'overdue' as const : 'upcoming' as const : bar.paid && bar.paid.left <= left && bar.paid.right >= right ? 'paid' as const : 'unknown' as const,
        ...(due ? { amount: due.label + (dues.length > 1 ? ` +${dues.length - 1}` : '') } : {}) }
    })
  })
  const caption = { overbooked: stay.overbooked, channel: Boolean(stay.channel), name: stay.label, guests: stay.adults + stay.children }
  const all = parts.flat()
  const named = all.find(({ left, right, amount }) => barAnatomy(Math.min(right - left, inView), { ...caption, amount }, scale).name === 'name')
    ?? all.reduce<typeof all[number] | undefined>((widest, stretch) => widest && widest.right - widest.left >= stretch.right - stretch.left ? widest : stretch, undefined)
  return parts.map(stretches => stretches.map(stretch => {
    const content = { ...(stretch === named ? caption : {}), amount: stretch.amount }
    const anatomy = barAnatomy(Math.min(stretch.right - stretch.left, inView), content, scale)
    const sizes = barItems(content, scale)
    const kept: BarItem[] = [...(['alert', 'mark', 'status'] as const).filter(item => anatomy[item]), ...anatomy.name ? [anatomy.name] : []]
    const priced: BarItem[] = anatomy.amount ? [...kept, 'amount'] : kept
    return { ...stretch, anatomy, amountWidth: anatomy.amount ? allHomesVisual.reservation.gap + sizes.amount : 0,
      room: { status: lineWidth(sizes, kept), amount: lineWidth(sizes, priced), guests: lineWidth(sizes, anatomy.guests ? [...priced, 'guests'] : priced) } }
  }))
}

export const allHomesBreakpoints = { wide: 720, compactFit: 360, compactDays: 4, wideHomeRatio: 0.48 }

export function allHomesGeometry(width: number, fontScale: number, p: CalendarPresentation) {
  const scale = Math.max(1, fontScale)
  const wide = width >= allHomesBreakpoints.wide * scale
  const cellWidth = wide ? Math.ceil(p.day_column_width * scale) : p.day_column_width
  const compactHomeWidth = p.compact_home_column_width ?? p.home_column_width
  const homeWidth = wide ? Math.min(p.home_column_width, Math.floor(width * allHomesBreakpoints.wideHomeRatio))
    : width >= allHomesBreakpoints.compactFit ? Math.min(compactHomeWidth, width - allHomesBreakpoints.compactDays * cellWidth) : compactHomeWidth
  return { wide, cellWidth, homeWidth, bodyWidth: width - homeWidth,
    rowHeight: Math.ceil(p.row_height * scale), dayHeaderHeight: Math.ceil(p.day_header_height * scale) }
}

export const allHomesVisual = {
  header: { paddingHorizontal: 16, paddingVertical: 8 },
  compactDates: { flexDirection: 'row', marginTop: 4 },
  period: { flexDirection: 'row', flexGrow: 1, flexShrink: 1, minWidth: 0, alignItems: 'center', gap: 8 },
  headerActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', flexShrink: 0, gap: 4 },
  control: { paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  controlLabel: { fontSize: 14, fontWeight: '500' },
  monthButton: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  /** A month label is never cut: the header's buttons are sized so the short form fits beside them. */
  month: { flexShrink: 0, fontWeight: '600', fontSize: 17 },
  day: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2, borderLeftWidth: 1 },
  weekday: { fontSize: 11 },
  dayNumber: { fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] as 'tabular-nums'[] },
  channelMark: { position: 'absolute', top: 4, right: 4 },
  home: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 8, paddingRight: 6 },
  compactHome: { gap: 4, paddingLeft: 4, paddingRight: 3 },
  compactCover: { width: 24, height: 24 },
  cover: { width: 32, height: 32, borderRadius: 6, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  coverInitial: { fontSize: 14, fontWeight: '600' },
  homeName: { fontSize: 13, lineHeight: 17, fontWeight: '600' },
  homeDetails: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  homeMinimum: { flexShrink: 1, fontSize: 10, lineHeight: 13 },
  homeDivider: { width: 1, height: 10 },
  nightValue: { paddingHorizontal: 2, minWidth: 0, overflow: 'hidden' },
  nightAmount: { textAlign: 'center', fontSize: 12, fontVariant: ['tabular-nums'] as 'tabular-nums'[] },
  nightMinimum: { fontSize: 11, fontWeight: '600' },
  /** One size of each item and one gap between them, at every length of bar: 36pt alone on its nights, 26pt in each of two lanes. */
  reservation: { height: 36, lane: 26, laneGap: 4, padding: 10, gap: 6, mark: 16, icon: 12, initial: 20,
    name: { fontSize: 13, fontWeight: '500' }, figure: { fontSize: 12, fontWeight: '500' } },
} as const

/**
 * A night's price type size, from its characters against the cell's width: whole on one line,
 * smaller when long, never below 0.6 of the size. Calculated, so a grid of cells reads no layout.
 */
export function nightAmountFontSize(text: string, width: number): number {
  const { fontSize } = allHomesVisual.nightAmount
  const room = width - allHomesVisual.nightValue.paddingHorizontal * 2
  // Most prices fit at the full size even if every character were a letter: no per-character count.
  if (text.length * 0.7 * fontSize <= room) return fontSize
  // Em widths in the system face, rounded up: separators and spaces, tabular digits and signs, and letters.
  const ems = [...text].reduce((sum, char) => sum + (/[\s.,'’]/.test(char) ? 0.3 : /\p{L}/u.test(char) ? 0.7 : 0.6), 0)
  // Half pixels, rounded down: a cell draws one of a few sizes.
  return Math.max(fontSize * 0.6, Math.min(fontSize, Math.floor(room / ems * 2) / 2))
}

export function reservationCorners(bar: VisibleStay, part: BarPart) {
  const radius = part.height / 2
  return {
    start: bar.startsHere && part.left === bar.left ? radius : 0,
    end: bar.endsHere && part.right === bar.right ? radius : 0,
  }
}

export function allHomesDateLabels(locale: string) {
  const at = (options: Intl.DateTimeFormatOptions) => dateTimeFormat(locale, { ...options, calendar: 'gregory', timeZone: 'UTC' })
  return {
    weekday: at({ weekday: 'short' }),
    monthBoundary: at({ month: 'short' }),
    day: at({ day: 'numeric' }),
    date: at({ weekday: 'short', month: 'short', day: 'numeric' }),
    month: at({ month: 'long', year: 'numeric' }),
    compactMonth: at({ month: 'short', year: 'numeric' }),
    bookingDay: at({ month: 'short', day: 'numeric', year: 'numeric' }),
    year: at({ year: 'numeric' }),
    short: at({ month: 'short', day: 'numeric' }),
  }
}

export function allHomesColumns(firstDay: string, count: number, format: ReturnType<typeof allHomesDateLabels>, today: string | undefined) {
  return Array.from({ length: count }, (_, index) => {
    const date = addLocalDays(firstDay, index)
    const instant = new Date(date + 'T00:00:00Z')
    return {
      date, weekday: (date.endsWith('-01') ? format.monthBoundary : format.weekday).format(instant),
      day: format.day.format(instant), label: format.date.format(instant), today: date === today,
    }
  })
}

export function nightWords(night: CalendarNight | undefined, price: string | undefined, minimumNights: number | undefined, labels: HomeCalendarViewport['labels']) {
  const blocked = night?.closed || night?.available === false
  const minimum = night?.available && !night.closed && !night.closed_to_arrival && night.min_stay_arrival !== minimumNights
    ? homeMinimumLabel(labels.minimum_nights, night.min_stay_arrival) : undefined
  const blockedLabel = night?.sibling_closure?.reason ?? (blocked ? (night?.booking_id ? labels.held : night?.closed ? labels.blocked : labels.unavailable ?? labels.blocked) : undefined)
  const value = night?.booking_id ? labels.held : !night ? '…' : blockedLabel ?? price ?? labels.no_price
  return { blocked, minimum, blockedLabel, value }
}

import { addLocalDays, calendarDayOffset } from './calendar-date'
import type { CalendarNight, CalendarPresentation, CalendarStay, HomeCalendarViewport } from './home-calendar-viewport'

export function calendarNightSelects(night: CalendarNight, editable: boolean) {
  return editable && !night.booking_id && (night.available || night.closed)
}

export function calendarOpensReservation(destination: URL, calendar: URL) {
  return destination.pathname.startsWith(calendar.pathname.replace(/\/$/, '') + '/reservation/')
}

/** A stay drawn on a home's row: the whole stay, or one home's part of a stay the host moved partway through. */
export type CalendarBarStay = CalendarStay & { segment_key?: string; continues_from?: boolean; continues_to?: boolean }

export type VisibleStay = {
  stay: CalendarBarStay
  /** The bar's own key: its stay's, or its part's when the stay went on at another home. */
  key: string
  day: { date: string; label: string }
  left: number; right: number; startsHere: boolean; endsHere: boolean
  /**
   * The bar's caption, decided once when the window places the stay, by the days of it the window draws (`stayCaption`): a stay with one
   * column showing reads as its initial, not a clipped name. The first paint and the live grid each pass the columns they draw. A stay that owes is
   * overdue on its last part only, the home it ends at, not on the part at a home the guest moved from; its mark sits on that checkout end.
   */
  caption: { name: boolean; mark: boolean; overdue: boolean }
}

// Arrivals and departures meet one third of the way through the turnover day.
export function staysInView(bookings: Iterable<CalendarBarStay>, columns: VisibleStay['day'][], dayWidth: number) {
  const rows = new Map<string, VisibleStay[]>()
  const indices = new Map(columns.map((column, index) => [column.date, index]))
  const first = columns[0]!.date
  const last = columns[columns.length - 1]!.date
  for (const stay of bookings) {
    if (stay.check_out_date < first || stay.check_in_date > last) continue
    const start = indices.get(stay.check_in_date)
    const end = indices.get(stay.check_out_date)
    // A part that goes on at another home has a straight edge there, not a check-in or checkout end.
    const endsHere = end !== undefined && !stay.continues_to
    // The caption fits the part drawn: the days of the bar inside the window, so a long stay at the window's edge reads as its initial.
    const drawn = (end === undefined ? columns.length : end + 1 / 3) - (start === undefined ? 0 : start + 1 / 3)
    const bar = { stay, key: stay.segment_key ?? stay.booking_id, day: columns[start ?? 0]!, startsHere: start !== undefined && !stay.continues_from, endsHere,
      caption: { ...stayCaption(drawn), overdue: Boolean(stay.owed_minor) && !stay.continues_to },
      left: start === undefined ? 0 : (start + 1 / 3) * dayWidth + 2,
      right: end === undefined ? columns.length * dayWidth : (end + 1 / 3) * dayWidth - 2 }
    const existing = rows.get(stay.product_id)
    if (existing) existing.push(bar)
    else rows.set(stay.product_id, [bar])
  }
  return rows
}

/** A stretch of a stay's bar: where two stays hold the same nights of a home they share its row's height, the holder above. */
export type BarPart = { left: number; right: number; top: number; height: number }
export type BarCrowd = BarPart & { count: number; at: number }

const SHARE_MINIMUM = 16
const CROWD_WIDTH = 34

/**
 * How a home's stays share its row. A stay alone on its nights is the row's height, as ever. Stays on the same nights split the height
 * equally over that stretch, the holder first, each still its own bar to read and open; the row itself is never measured and never grows.
 * When a share would be under 16pt the first two stays are drawn and the rest are counted at the end of the stretch.
 */
export function barParts(bars: readonly VisibleStay[], height: number) {
  const parts = new Map<string, BarPart[]>()
  const crowds: BarCrowd[] = []
  const edges = [...new Set(bars.flatMap(bar => [bar.left, bar.right]))].sort((a, b) => a - b)
  const order = [...bars].sort((a, b) => Number(Boolean(a.stay.overbooked)) - Number(Boolean(b.stay.overbooked))
    || a.stay.check_in_date.localeCompare(b.stay.check_in_date) || a.stay.booking_id.localeCompare(b.stay.booking_id))
  for (let index = 0; index + 1 < edges.length; index++) {
    const left = edges[index]!, right = edges[index + 1]!
    const here = order.filter(bar => bar.left <= left && bar.right >= right)
    if (!here.length) continue
    const fits = here.length === 1 || (height - 4 - 2 * (here.length - 1)) / here.length >= SHARE_MINIMUM
    const drawn = fits ? here : here.slice(0, 2)
    const share = drawn.length === 1 ? height - 8 : (height - 4 - 2 * (drawn.length - 1)) / drawn.length
    const counted = fits ? 0 : Math.min(CROWD_WIDTH, (right - left) / 2)
    drawn.forEach((bar, slot) => {
      const part = { left, right: slot === drawn.length - 1 ? right - counted : right, top: drawn.length === 1 ? 4 : 2 + slot * (share + 2), height: share }
      const own = parts.get(bar.key)
      const before = own?.[own.length - 1]
      if (before && before.right === part.left && before.top === part.top && before.height === part.height) before.right = part.right
      else if (own) own.push(part)
      else parts.set(bar.key, [part])
    })
    if (!fits) crowds.push({ left: right - counted, right, top: 2 + share + 2, height: share, count: here.length - 2, at: left })
  }
  return { parts, crowds }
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
  /** Every calendar view's header actions (view, add, settings, search, filters): filled circles, five beside a whole short month label at 375. */
  headerButton: { size: 40, icon: 20 },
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
  /** Below the wide breakpoint every row narrows its spacing and cover, so a status keeps two whole lines beside it. */
  compactHome: { gap: 4, paddingLeft: 4, paddingRight: 3 },
  compactCover: { width: 24, height: 24 },
  cover: { width: 32, height: 32, borderRadius: 6, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  coverInitial: { fontSize: 14, fontWeight: '600' },
  homeName: { fontSize: 13, lineHeight: 16, fontWeight: '600' },
  homeMinimum: { fontSize: 10, lineHeight: 13 },
  nightValue: { paddingHorizontal: 2, minWidth: 0, overflow: 'hidden' },
  nightAmount: { textAlign: 'center', fontSize: 12, fontVariant: ['tabular-nums'] as 'tabular-nums'[] },
  nightMinimum: { fontSize: 11, fontWeight: '600' },
  reservationCaption: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  reservationName: { fontSize: 12, fontWeight: '600', flexShrink: 0 },
  reservationInitial: { fontWeight: 'bold', fontSize: 13 },
  reservationOverdue: { position: 'absolute', top: 2, right: 3, width: 9, height: 9, borderRadius: 5, borderWidth: 1 },
} as const

/**
 * What a stay's labelled stretch says by the day columns it spans, the same in the first paint, All Homes and the Month: fewer than two shows the
 * guest's initial in a circle, two or more the first name (the text control ellipsizes a long one), and three or more the channel's mark beside it.
 */
export function stayCaption(days: number) {
  const span = Math.round(days * 100) / 100
  return { name: span >= 2, mark: span >= 3 }
}

export function reservationCorners(bar: VisibleStay, part: BarPart) {
  const radius = Math.min(16, part.height / 2)
  return {
    start: bar.startsHere && part.left === bar.left ? radius : 0,
    end: bar.endsHere && part.right === bar.right ? radius : 0,
  }
}

export function allHomesDateLabels(locale: string) {
  return {
    weekday: new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }),
    monthBoundary: new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' }),
    day: new Intl.DateTimeFormat(locale, { day: 'numeric', timeZone: 'UTC' }),
    date: new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }),
    month: new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    compactMonth: new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }),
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

export function nightWords(night: CalendarNight | undefined, price: string | undefined, minimumNights: number, labels: HomeCalendarViewport['labels']) {
  const blocked = night?.closed || night?.available === false
  const minimum = night?.available && !night.closed && !night.closed_to_arrival && night.min_stay_arrival !== minimumNights
    ? labels.minimum_nights.replace('{value_1}', String(night.min_stay_arrival)) : undefined
  const blockedLabel = night?.sibling_closure?.reason ?? (blocked ? (night?.closed ? labels.blocked : labels.held) : undefined)
  const value = night?.booking_id ? labels.held : !night ? '…' : blockedLabel ?? price ?? labels.no_price
  return { blocked, minimum, blockedLabel, value }
}

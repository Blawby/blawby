import { calendarDateOf, isValidTimezone, localPartsAt, assertCalendarDate, addLocalDays, localNow, formatTime, MINUTE_TIME_PATTERN, calendarDateSchema as dateSchema, minuteTimeSchema as timeSchema } from '../utils/timezone.ts'
export const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
export type WeekPoint = { day: number; hour: number; minute: number }
export type WeeklyPeriod = { open: WeekPoint; close: WeekPoint } | { open: { day: 0; hour: 0; minute: 0 }; close?: never }
export type OpeningHours = { periods: WeeklyPeriod[] } | null
export type DatePeriod = { open_time: string; close_time: string; close_day_offset: 0 | 1 }
export type Closure = { kind: 'closure'; starts_on: string; ends_on: string | null; note: string | null }
export type SpecialHours = Array<Closure | { kind: 'hours'; date: string; periods: DatePeriod[]; note: string | null }> | null
export type HoursInterval = { start: number; end: number }
const DAY = 1440
const WEEK = DAY * 7
export const TIME_PATTERN = MINUTE_TIME_PATTERN

const pointSchema = { type: 'object', additionalProperties: false, required: ['day', 'hour', 'minute'], properties: {
  day: { type: 'integer', minimum: 0, maximum: 6 }, hour: { type: 'integer', minimum: 0, maximum: 23 }, minute: { type: 'integer', minimum: 0, maximum: 59 },
} }
export const openingHoursSchema = { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['periods'], properties: {
  periods: { type: 'array', items: { anyOf: [
    { type: 'object', additionalProperties: false, required: ['open', 'close'], properties: { open: pointSchema, close: pointSchema } },
    { type: 'object', additionalProperties: false, required: ['open'], properties: { open: { type: 'object', additionalProperties: false, required: ['day', 'hour', 'minute'], properties: { day: { const: 0 }, hour: { const: 0 }, minute: { const: 0 } } } } },
  ] } },
} }] }
const noteSchema = { type: ['string', 'null'], maxLength: 1000 }
export const specialHoursSchema = { anyOf: [{ type: 'null' }, { type: 'array', items: { anyOf: [
  { type: 'object', additionalProperties: false, required: ['kind', 'starts_on', 'ends_on', 'note'], properties: { kind: { const: 'closure' }, starts_on: dateSchema, ends_on: { anyOf: [dateSchema, { type: 'null' }] }, note: noteSchema } },
  { type: 'object', additionalProperties: false, required: ['kind', 'date', 'periods', 'note'], properties: { kind: { const: 'hours' }, date: dateSchema, note: noteSchema, periods: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['open_time', 'close_time', 'close_day_offset'], properties: { open_time: timeSchema, close_time: timeSchema, close_day_offset: { enum: [0, 1] } } } } } },
] } }] }

function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new Error('Invalid hours object or unsupported field')
  return value as Record<string, unknown>
}
function point(value: unknown): WeekPoint {
  const p = record(value, ['day', 'hour', 'minute'])
  if (typeof p.day !== 'number' || !Number.isInteger(p.day) || p.day < 0 || p.day > 6
    || typeof p.hour !== 'number' || !Number.isInteger(p.hour) || p.hour < 0 || p.hour > 23
    || typeof p.minute !== 'number' || !Number.isInteger(p.minute) || p.minute < 0 || p.minute > 59) throw new Error('Invalid weekly hours endpoint')
  return { day: p.day, hour: p.hour, minute: p.minute }
}
const weekMinute = (p: WeekPoint) => p.day * DAY + p.hour * 60 + p.minute
export const toMinutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
export const toTimeString = (minute: number): string => `${String(Math.floor(((minute % DAY) + DAY) % DAY / 60)).padStart(2, '0')}:${String(((minute % 60) + 60) % 60).padStart(2, '0')}`
function rejectOverlap(intervals: HoursInterval[]): void {
  const sorted = [...intervals].sort((a, b) => a.start - b.start)
  if (sorted.some((p, i) => i > 0 && p.start < sorted[i - 1]!.end)) throw new Error('Hours periods must not overlap')
}
export function parseOpeningHours(value: unknown): OpeningHours {
  if (value === null) return null
  const hours = record(value, ['periods'])
  if (!Array.isArray(hours.periods)) throw new Error('opening_hours.periods must be an array')
  const periods = hours.periods.map((value): WeeklyPeriod => {
    const p = record(value, ['open', 'close'])
    const open = point(p.open)
    if (p.close === undefined) {
      if (open.day !== 0 || open.hour !== 0 || open.minute !== 0) throw new Error('Always-open hours require Sunday 00:00 with no close')
      return { open: { day: 0, hour: 0, minute: 0 } }
    }
    const close = point(p.close)
    if (weekMinute(open) === weekMinute(close)) throw new Error('Opening and closing endpoints must differ')
    return { open, close }
  })
  rejectOverlap(periods.flatMap(p => {
    if (!p.close) return [{ start: 0, end: WEEK }]
    const start = weekMinute(p.open)
    const end = weekMinute(p.close)
    if (end > start) return [{ start, end }]
    return end === 0 ? [{ start, end: WEEK }] : [{ start, end: WEEK }, { start: 0, end }]
  }))
  return { periods }
}
export function isFullDayOpeningPeriod({ open, close }: WeeklyPeriod): boolean {
  return close !== undefined && open.hour === 0 && open.minute === 0
    && close.day === (open.day + 1) % 7 && close.hour === 0 && close.minute === 0
}

/** The always-open storage sentinel gains individual days only in a weekly editor. */
export function weeklyHoursForEditing(hours: OpeningHours): OpeningHours {
  if (hours?.periods.length !== 1 || hours.periods[0]!.close) return hours
  return { periods: WEEKDAYS.map((_, day) => ({
    open: { day, hour: 0, minute: 0 },
    close: { day: (day + 1) % 7, hour: 0, minute: 0 },
  })) }
}

export function parseSpecialHours(value: unknown): SpecialHours {
  if (value === null) return null
  if (!Array.isArray(value)) throw new Error('special_hours must be an array or null')
  const dates = new Set<string>()
  return value.map((value): NonNullable<SpecialHours>[number] => {
    const item = record(value, ['kind', 'starts_on', 'ends_on', 'date', 'periods', 'note'])
    if (item.note !== null && (typeof item.note !== 'string' || item.note.length > 1000)) throw new Error('Hours note must be text or null')
    if (item.kind === 'closure') {
      record(value, ['kind', 'starts_on', 'ends_on', 'note'])
      assertCalendarDate(item.starts_on)
      if (item.ends_on !== null) {
        assertCalendarDate(item.ends_on)
        if (item.ends_on < item.starts_on) throw new Error('Closure ends_on must not precede starts_on')
      }
      return { kind: 'closure', starts_on: item.starts_on, ends_on: item.ends_on, note: item.note }
    }
    if (item.kind !== 'hours') throw new Error('Special hours kind must be closure or hours')
    record(value, ['kind', 'date', 'periods', 'note'])
    assertCalendarDate(item.date)
    if (dates.has(item.date)) throw new Error('Only one hours override is allowed per date')
    dates.add(item.date)
    if (!Array.isArray(item.periods)) throw new Error('Dated hours periods must be an array')
    const periods = item.periods.map((value): DatePeriod => {
      const p = record(value, ['open_time', 'close_time', 'close_day_offset'])
      if (typeof p.open_time !== 'string' || !TIME_PATTERN.test(p.open_time) || typeof p.close_time !== 'string' || !TIME_PATTERN.test(p.close_time) || (p.close_day_offset !== 0 && p.close_day_offset !== 1)) throw new Error('Invalid dated hours endpoint')
      if (toMinutes(p.close_time) + p.close_day_offset * DAY <= toMinutes(p.open_time)) throw new Error('Dated closing endpoint must follow opening')
      return { open_time: p.open_time, close_time: p.close_time, close_day_offset: p.close_day_offset }
    })
    rejectOverlap(periods.map(p => ({ start: toMinutes(p.open_time), end: toMinutes(p.close_time) + p.close_day_offset * DAY })))
    return { kind: 'hours', date: item.date, periods, note: item.note }
  })
}
/**
 * The tenant's special hours with the dates from `from` to `to` closed: one
 * closure for the range, beside whatever was there. Weekdays narrow the range
 * to the days falling on them, one closure per run of them.
 */
export function closeDates(special: SpecialHours, from: string, to: string, weekdays: number[] | null = null): SpecialHours {
  const closures = dateRuns(from, to, weekdays).map((run): Closure => ({ kind: 'closure', starts_on: run.from, ends_on: run.to, note: null }))
  return [...(special ?? []), ...closures]
}
/** The dates from `from` to `to` on the given weekdays (0 Sunday to 6 Saturday; null is every day), as runs of consecutive dates. */
export function dateRuns(from: string, to: string, weekdays: number[] | null): Array<{ from: string; to: string }> {
  assertCalendarDate(from)
  assertCalendarDate(to)
  if (to < from) throw new Error('A range ends on or after the day it starts')
  if (weekdays && (!weekdays.length || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6))) throw new Error('Weekdays run from 0 (Sunday) to 6 (Saturday)')
  const runs: Array<{ from: string; to: string }> = []
  for (let date = from; date <= to; date = addLocalDays(date, 1)) {
    if (weekdays && !weekdays.includes(new Date(`${date}T00:00:00Z`).getUTCDay())) continue
    const last = runs.at(-1)
    if (last && addLocalDays(last.to, 1) === date) last.to = date
    else runs.push({ from: date, to: date })
  }
  if (!runs.length) throw new Error('No date in this range falls on the chosen weekdays')
  return runs
}
/**
 * The tenant's special hours with the dates from `from` to `to` open again:
 * every closure covering any of them is cut around the range, so the days
 * outside it stay closed with their note. Weekdays narrow the range to the
 * days falling on them, each run cut out on its own.
 */
export function openDates(special: SpecialHours, from: string, to: string, weekdays: number[] | null = null): SpecialHours {
  const runs = dateRuns(from, to, weekdays)
  if (!special) return null
  if (runs.length > 1 || runs[0]!.from !== from || runs[0]!.to !== to) return runs.reduce<SpecialHours>((hours, run) => openDates(hours, run.from, run.to), special)
  const next = special.flatMap((entry): NonNullable<SpecialHours> => {
    // Dated hours with no periods close that date as surely as a closure does.
    if (entry.kind === 'hours') return entry.periods.length === 0 && entry.date >= from && entry.date <= to ? [] : [entry]
    if (entry.starts_on > to || (entry.ends_on !== null && entry.ends_on < from)) return [entry]
    const before = entry.starts_on < from ? [{ ...entry, ends_on: addLocalDays(from, -1) }] : []
    const after = entry.ends_on === null || entry.ends_on > to ? [{ ...entry, starts_on: addLocalDays(to, 1) }] : []
    return [...before, ...after]
  })
  return next.length ? next : null
}
export function closureOnDate(special: SpecialHours, date: string): Closure | undefined {
  return special?.find((p): p is Closure => p.kind === 'closure' && p.starts_on <= date && (p.ends_on === null || p.ends_on >= date))
}
export function datedHours(special: SpecialHours, date: string) {
  return special?.find(p => p.kind === 'hours' && p.date === date)
}
/** Why a location takes nobody on a date, or null when it is open: the one rule the host calendar and the MCP calendar read. */
export type LocationDayClosure = { reason: 'inactive' | 'closure' | 'dated_hours' | 'regular_hours'; note: string | null }
export function locationDayClosure(location: { status: string }, hours: OpeningHours, special: SpecialHours, date: string): LocationDayClosure | null {
  if (location.status !== 'active') return { reason: 'inactive', note: null }
  const closure = closureOnDate(special, date)
  if (closure) return { reason: 'closure', note: closure.note ?? null }
  const dated = datedHours(special, date)
  if (dated?.kind === 'hours' && !dated.periods.length) return { reason: 'dated_hours', note: dated.note ?? null }
  const intervals = getDateIntervals(hours, special, date)
  return intervals !== null && !intervals.length ? { reason: 'regular_hours', note: null } : null
}
export function getDateIntervals(hours: OpeningHours, special: SpecialHours, date: string): HoursInterval[] | null {
  if (closureOnDate(special, date)) return []
  const dated = datedHours(special, date)
  const previousDate = addLocalDays(date, -1)
  const previous = datedHours(special, previousDate)
  const nextDate = addLocalDays(date, 1)
  const nextReplacesSpill = Boolean(datedHours(special, nextDate) || closureOnDate(special, nextDate))
  const bounds = new Date(`${date}T00:00:00Z`).getUTCDay() * DAY
  let periods: HoursInterval[]
  if (dated?.kind === 'hours') {
    periods = dated.periods.map(p => ({ start: toMinutes(p.open_time), end: toMinutes(p.close_time) + p.close_day_offset * DAY }))
  } else {
    const weekly = hours?.periods
    periods = weekly?.flatMap((p): HoursInterval[] => {
      if (!p.close) return [{ start: 0, end: DAY * 2 }]
      const start = weekMinute(p.open)
      const close = weekMinute(p.close)
      let end = close > start ? close : close + WEEK
      // A full open day still offers times across midnight when the following
      // weekly period starts there too. A dated override replaces that spill.
      if (!nextReplacesSpill && start === bounds && isFullDayOpeningPeriod(p)) {
        const nextOpening = weekly?.find(period => weekMinute(period.open) === close)
        if (nextOpening?.close) {
          const continuation = (weekMinute(nextOpening.close) - close + WEEK) % WEEK
          end += Math.min(DAY, continuation)
        }
      }
      return [-WEEK, 0, WEEK].flatMap(offset => {
        if (start + offset >= bounds + DAY || end + offset <= bounds) return []
        if (start + offset < bounds && start + offset >= bounds - DAY && (previous || closureOnDate(special, previousDate))) return []
        return [{ start: start + offset - bounds, end: end + offset - bounds }]
      })
    }) ?? []
    if (previous?.kind === 'hours' && !closureOnDate(special, previousDate)) periods.push(...previous.periods.filter(p => p.close_day_offset === 1 && toMinutes(p.close_time) > 0).map(p => ({ start: toMinutes(p.open_time) - DAY, end: toMinutes(p.close_time) })))
    if (!hours && !previous) return null
  }
  const merged: HoursInterval[] = []
  for (const period of [...periods].sort((a, b) => a.start - b.start)) {
    const end = nextReplacesSpill ? Math.min(DAY, period.end) : period.end
    const previous = merged.at(-1)
    if (previous && previous.end >= period.start) previous.end = Math.max(previous.end, end)
    else merged.push({ start: period.start, end })
  }
  return merged
}
export function getTodayHoursLabel(hours: OpeningHours, closedLabel: string, timezone?: string | null, now = new Date(), special: SpecialHours = null, locale = 'en'): string | null {
  if (!timezone) return null
  const intervals = getDateIntervals(hours, special, localNow(timezone, now).date)
  if (intervals === null) return null
  return intervals.length ? intervals.map(p => `${formatTime(toTimeString(Math.max(0, p.start)), locale)} – ${formatTime(toTimeString(p.end), locale)}`).join(', ') : closedLabel
}
export interface OpeningHoursSpecification {
  '@type': 'OpeningHoursSpecification'
  dayOfWeek: string
  opens: string
  closes: string
}

const SCHEMA_WEEKDAY = WEEKDAYS.map(day => `https://schema.org/${day[0]!.toUpperCase()}${day.slice(1)}`)

/**
 * The weekly hours as schema.org states them, read from the stored periods.
 *
 * This reads the canonical `periods` through the same interval logic the page
 * renders from, so the markup and the visible table cannot disagree. It does
 * not parse the formatted table back into times: that is display text, built
 * for a locale and a reader, and a machine-readable claim must not be recovered
 * from it.
 *
 * A period running past midnight is stated on the day it opens, closing at
 * 23:59 — schema.org has no way to say "and on into tomorrow" on one entry.
 */
export function schemaOpeningHours(hours: OpeningHours): OpeningHoursSpecification[] {
  if (hours === null) return []
  // Seven consecutive dates, so every weekday is read once. 2024-01-01 is a
  // Monday; the weekday is taken from the date rather than from the offset.
  return Array.from({ length: 7 }, (_, index) => addLocalDays('2024-01-01', index)).flatMap((date) => {
    const dayOfWeek = SCHEMA_WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()]!
    return (getDateIntervals(hours, null, date) ?? []).map(interval => ({
      '@type': 'OpeningHoursSpecification' as const,
      dayOfWeek,
      opens: toTimeString(Math.max(0, interval.start)),
      closes: interval.end >= DAY ? '23:59' : toTimeString(interval.end),
    }))
  })
}

export function isOpenNow(hours: OpeningHours, timezone?: string | null, now = new Date(), special: SpecialHours = null): boolean | undefined {
  if (!timezone) return undefined
  const local = localNow(timezone, now)
  const periods = getDateIntervals(hours, special, local.date)
  return periods === null ? undefined : periods.some(p => p.start <= toMinutes(local.time) && p.end > toMinutes(local.time))
}
export function normalizeGoogleOpeningHours(periods: unknown): OpeningHours {
  if (periods === null || periods === undefined) return null
  if (!Array.isArray(periods)) throw new Error('Google opening periods must be an array')
  const endpoint = (value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Google hours endpoint')
    const p = value as Record<string, unknown>
    return { day: p.day, hour: p.hour ?? 0, minute: p.minute ?? 0 }
  }
  return parseOpeningHours({ periods: periods.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Google hours period')
    const p = value as Record<string, unknown>
    return { open: endpoint(p.open), ...(p.close === undefined ? {} : { close: endpoint(p.close) }) }
  }) })
}

/**
 * Whether a location takes a booking over a session's times: the check reads the location's hours once, and is asked of every session a
 * read holds there. A location that is closed or has no valid timezone takes none.
 */
export function bookingHours(location: { timezone: string | null; status: string; opening_hours: string | null; special_hours: string | null }): (session: { starts_at: string; ends_at: string }) => boolean {
  const timezone = location.timezone
  if (location.status !== 'active' || !timezone || !isValidTimezone(timezone)) return () => false
  const hours = parseOpeningHours(location.opening_hours ? JSON.parse(location.opening_hours) : null)
  const special = parseSpecialHours(location.special_hours ? JSON.parse(location.special_hours) : null)
  const times = new Map<string, { date: string; minute: number }>()
  const dates = new Map<string, HoursInterval[] | null>()
  const local = (instant: string) => {
    const saved = times.get(instant)
    if (saved) return saved
    const parts = localPartsAt(new Date(instant), timezone)
    const time = { date: calendarDateOf(parts), minute: parts.hour * 60 + parts.minute }
    times.set(instant, time)
    return time
  }
  return (session) => {
    const start = local(session.starts_at), end = local(session.ends_at)
    let intervals = dates.get(start.date)
    if (intervals === undefined) {
      intervals = getDateIntervals(hours, special, start.date)
      dates.set(start.date, intervals)
    }
    // Unknown opening hours do not override an explicitly scheduled session.
    if (intervals === null) return true
    const lastMinute = end.minute + (Date.parse(`${end.date}T00:00:00Z`) - Date.parse(`${start.date}T00:00:00Z`)) / 60000
    return intervals.some(interval => start.minute >= interval.start && lastMinute <= interval.end)
  }
}

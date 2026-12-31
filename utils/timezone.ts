import { parseDateTime } from '@internationalized/date'
import { assertCalendarDate, CALENDAR_DATE_PATTERN, isValidCalendarDate } from '../shared/calendar-date.ts'

export { addLocalDays, assertCalendarDate, CALENDAR_DATE_PATTERN, isValidCalendarDate } from '../shared/calendar-date.ts'

const UTC_ALIASES = new Set(['UTC', 'Etc/UTC', 'Etc/GMT', 'GMT'])

const formats = new Map<string, Intl.DateTimeFormat>()
/**
 * One formatter per locale and options: building one loads ICU's zone and locale data, which a page of dates paid on every call.
 * Keys are the caller's spellings, so the isolate keeps at most 500 and starts over past that.
 */
export function dateTimeFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, options])
  let format = formats.get(key)
  if (!format) {
    if (formats.size >= 500) formats.clear()
    const { calendar, ...fields } = options
    // The locale gives Foundation its Gregorian default even when Hermes passes an unrecognized calendar identifier.
    const tag = calendar ? new Intl.Locale(locale ?? Intl.DateTimeFormat().resolvedOptions().locale, { calendar }).toString() : locale
    formats.set(key, format = new Intl.DateTimeFormat(tag, fields))
  }
  return format
}

/** Fixed en-US numeric fields keep a one-to-one correspondence with Hermes’s Apple pattern tokens. */
export function dateTimeParts(format: Intl.DateTimeFormat, at: Date) {
  // eslint-disable-next-line no-restricted-syntax -- The receiver is constrained to Intl.DateTimeFormat.
  return format.formatToParts(at)
}

let labels = { hour: -1, byZone: new Map<string, string>() }
/**
 * A zone named the way an owner thinks of it — "Bangkok · GMT+7" rather than
 * "Asia/Bangkok". The offset comes from the current date so it follows DST,
 * and carries no clock time: a live time would differ between the server
 * render and hydration.
 */
export function timezoneLabel(zone: string): string {
  // Offsets change on the hour, so an hour's labels are formatted once: the zone picker labels every zone.
  const hour = Math.floor(Date.now() / 3_600_000)
  if (labels.hour !== hour) labels = { hour, byZone: new Map() }
  const known = labels.byZone.get(zone)
  if (known) return known
  const city = zone.split('/').pop()?.replace(/_/g, ' ') ?? zone
  const offset = dateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).format(new Date()).match(/GMT(?:[+\u2212-]\d{1,2}(?::\d{2})?)?$/u)?.[0]
  const label = offset ? `${city} · ${offset}` : city
  labels.byZone.set(zone, label)
  return label
}

export function normalizeTimezone(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return UTC_ALIASES.has(trimmed) ? 'UTC' : trimmed
}

export function isValidTimezone(value: string | null | undefined): value is string {
  const normalized = normalizeTimezone(value)
  if (!normalized) return false

  try {
    dateTimeFormat('en-US', { timeZone: value! })
    return true
  } catch {
    return false
  }
}

// Calendar dates and local times are civil values, never timestamp instants.
// UTC below anchors civil formatting so neither SSR nor the browser moves them.
export const MINUTE_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/
export const PRECISE_TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?$/
export const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/
export const calendarDateSchema = { type: 'string', format: 'date', pattern: CALENDAR_DATE_PATTERN.source, description: 'YYYY-MM-DD; no timezone conversion.' } as const
export const minuteTimeSchema = { type: 'string', pattern: MINUTE_TIME_PATTERN.source, description: 'Local wall-clock time, HH:mm (24-hour), in the explicitly selected location timezone.' } as const
export const timezoneSchema = { type: 'string', minLength: 1, description: 'Explicit IANA timezone identifier, such as Asia/Bangkok. Missing timezone is an error, never the browser timezone.' } as const

export function isValidInstant(value: unknown): value is string {
  return typeof value === 'string' && INSTANT_PATTERN.test(value) && isValidCalendarDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value))
}
export function instantDate(value: string | Date): Date {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new Error('Invalid timestamp instant')
    return value
  }
  if (!isValidInstant(value)) throw new Error('Timestamp must be RFC 3339 with an explicit UTC offset')
  return new Date(value)
}
export function formatCalendarDate(value: string, locale: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  assertCalendarDate(value)
  return dateTimeFormat(locale, { ...options, calendar: 'gregory', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`))
}
/** Format each endpoint. Dates outside today's year carry a year once per calendar year. */
export function formatCalendarRange(start: string, end: string, locale: string, today?: string): string {
  assertCalendarDate(start)
  assertCalendarDate(end)
  if (start > end) throw new Error(`The range ${start} – ${end} ends before it starts`)
  const startYear = start.slice(0, 4)
  const endYear = end.slice(0, 4)
  const todayYear = today?.slice(0, 4)
  const showYear = todayYear !== undefined && (startYear !== todayYear || endYear !== todayYear)
  const endpoint = (date: string, year: boolean) => formatCalendarDate(date, locale, {
    month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}),
  }).replace(/[\u2009\u202f]/g, ' ')
  if (start === end) return endpoint(start, showYear)
  return `${endpoint(start, showYear && startYear !== endYear)} – ${endpoint(end, showYear)}`
}
export function formatTime(value: string, locale: string): string {
  if (!MINUTE_TIME_PATTERN.test(value) && !PRECISE_TIME_PATTERN.test(value)) throw new Error('Invalid local wall-clock time')
  const time = MINUTE_TIME_PATTERN.test(value) ? `${value}:00` : value
  const meaningfulSeconds = /[1-9]/.test(time.slice(6))
  const formatted = dateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', ...(meaningfulSeconds ? { second: '2-digit' as const } : {}), timeZone: 'UTC' })
    .format(new Date(`2000-01-01T${time}Z`)).replace(/[\u00a0\u202f]/g, ' ')
  const fraction = time.includes('.') ? time.slice(time.indexOf('.')) : ''
  return meaningfulSeconds && fraction ? formatted.replace(/\p{Nd}+(?=\P{Nd}*$)/u, seconds => seconds + fraction) : formatted
}

/**
 * A time with its zone named as people say it: "2:00 PM Thailand Time", "2:00 PM ET", "2:00 PM UTC". The generic name comes first;
 * where a locale has none it would print an offset ("GMT+0"), so the zone's own short and then long name are used instead.
 */
export function formatTimestampWithZone(value: string | Date, locale: string, timeZone: string, options: Intl.DateTimeFormatOptions): string {
  if (!isValidTimezone(timeZone)) throw new Error('A valid explicit timezone is required')
  const at = instantDate(value)
  return dateTimeFormat(locale, { ...options, calendar: 'gregory', timeZone, timeZoneName: zoneNameStyle(at, locale, timeZone) }).format(at)
}

/** The zone as formatTimestampWithZone names it, alone: "Thailand Time", "ET". */
export function zoneNameAt(value: string | Date, locale: string, timeZone: string): string {
  if (!isValidTimezone(timeZone)) throw new Error('A valid explicit timezone is required')
  const at = instantDate(value)
  const part = dateTimeParts(dateTimeFormat(locale, { timeZone, timeZoneName: zoneNameStyle(at, locale, timeZone) }), at).find(entry => entry.type === 'timeZoneName')
  if (!part) throw new Error(`${locale} has no name for ${timeZone}`)
  return part.value
}

function zoneNameStyle(at: Date, locale: string, timeZone: string): 'shortGeneric' | 'short' | 'long' {
  for (const name of ['shortGeneric', 'short'] as const) {
    if (!/(?:GMT|UTC)\s?[+\u2212-]\d/u.test(dateTimeFormat(locale, { timeZone, timeZoneName: name }).format(at))) return name
  }
  return 'long'
}

export function formatTimestamp(value: string | Date, locale: string, timeZone: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }): string {
  if (!isValidTimezone(timeZone)) throw new Error('A valid explicit timezone is required')
  return dateTimeFormat(locale, { ...options, calendar: 'gregory', timeZone }).format(instantDate(value))
}
// A calendar draws the local parts of every opening, so each zone's formatter is found by the zone alone. Keys are the stored spellings, so
// the isolate keeps at most 500 and starts over past that.
const partsFormats = new Map<string, Intl.DateTimeFormat>()
export function localPartsAt(instant: Date, timeZone: string) {
  let format = partsFormats.get(timeZone)
  if (!format) {
    if (!isValidTimezone(timeZone)) throw new Error('A valid explicit timezone is required')
    if (partsFormats.size >= 500) partsFormats.clear()
    partsFormats.set(timeZone, format = dateTimeFormat('en-US', { timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }))
  }
  const p = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 }
  for (const part of dateTimeParts(format, instantDate(instant))) if (part.type in p) p[part.type as keyof typeof p] = Number(part.value)
  return p
}
export function localDateAt(instant: Date, timeZone: string): string {
  return calendarDateOf(localPartsAt(instant, timeZone))
}
/** The calendar date local parts fall on. */
export function calendarDateOf(p: { year: number; month: number; day: number }): string {
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}
export function localNow(timeZone: string, now: Date = new Date()): { date: string; time: string } {
  const p = localPartsAt(now, timeZone)
  return { date: calendarDateOf(p), time: `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}` }
}
// Bookings must identify exactly one instant. Calendar-day boundaries explicitly
// include the whole day: the earlier repeated midnight or the end of a gap.
export function localDateTimeToInstant(date: string, time: string, timeZone: string, disambiguation: 'reject' | 'compatible' | 'earlier' | 'later' = 'reject'): Date {
  assertCalendarDate(date)
  if (!MINUTE_TIME_PATTERN.test(time) && !PRECISE_TIME_PATTERN.test(time)) throw new Error('Invalid local time')
  if (!isValidTimezone(timeZone)) throw new Error('A valid explicit timezone is required')
  return parseDateTime(`${date}T${time}`).toDate(timeZone, disambiguation)
}

/** The last moment of a calendar date on a zone's clock: when something due that day, with no time of its own, is due. */
export const endOfLocalDay = (date: string, timeZone: string) => localDateTimeToInstant(date, '23:59:59.999', timeZone, 'later').toISOString()
/** The instant is a day and no time: the last minute of its day, as `endOfLocalDay` stores it and the released iOS apps send it. */
export const isEndOfLocalDay = (instant: string, timeZone: string) => localNow(timeZone, new Date(instant)).time === '23:59'

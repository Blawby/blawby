// Civil dates use UTC only to place Gregorian days on a calendar.
export const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function isValidCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !CALENDAR_DATE_PATTERN.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function assertCalendarDate(value: unknown): asserts value is string {
  if (!isValidCalendarDate(value)) throw new Error('A valid Gregorian YYYY-MM-DD calendar date is required')
}

export function addLocalDays(value: string, days: number): string {
  assertCalendarDate(value)
  if (!Number.isInteger(days)) throw new Error('Calendar day offset must be an integer')
  const date = new Date(`${value}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function calendarDayOffset(from: string, to: string): number {
  assertCalendarDate(from)
  assertCalendarDate(to)
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
}

/** The cookie the web dashboard keeps its reader's time zone in, so a page the server draws marks the reader's today before any script runs. */
export const VIEWER_TIMEZONE_COOKIE = 'blawby_timezone'

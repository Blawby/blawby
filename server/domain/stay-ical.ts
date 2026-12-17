import ICAL from 'ical.js'
import { addLocalDays, calendarDateOf, isValidCalendarDate, localDateAt, localDateTimeToInstant } from '~/utils/timezone'

/** A lodging event occupies the arrival date through the night before checkout. */
export function busyCalendarNights(source: string, today: string, timezone: string): string[] {
  const parsed: unknown = ICAL.parse(source)
  if (!Array.isArray(parsed) || parsed[0] !== 'vcalendar') throw new Error('Expected one iCalendar document')
  const calendar = new ICAL.Component(parsed)
  if (calendar.getFirstPropertyValue('version') !== '2.0') throw new Error('Expected iCalendar 2.0')
  const ranges: Array<[string, string]> = []
  for (const component of calendar.getAllSubcomponents('vevent')) {
    if (String(component.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED'
      || String(component.getFirstPropertyValue('transp')).toUpperCase() === 'TRANSPARENT') continue
    for (const key of ['dtstart', 'dtend']) {
      const raw: unknown = component.getFirstProperty(key)?.toJSON()[3]
      if ((key === 'dtstart' || raw !== undefined) && (typeof raw !== 'string' || !isValidCalendarDate(raw.slice(0, 10)))) {
        throw new Error('Invalid event dates')
      }
    }
    const event = new ICAL.Event(component)
    if (event.isRecurring() || event.isRecurrenceException()) throw new Error('The calendar must list individual stays')
    const start = event.startDate
    const end = event.endDate
    if (!start || !end || start.isDate !== end.isDate) throw new Error('Invalid event dates')
    const day = (time: InstanceType<typeof ICAL.Time>, key: string) => {
      const date = calendarDateOf(time)
      if (!isValidCalendarDate(date)) throw new Error('Invalid event date')
      if (time.isDate) return { date, instant: Date.parse(date) }
      const tzid = component.getFirstProperty(key)?.getParameter('tzid')
        ?? component.getFirstProperty('dtstart')?.getParameter('tzid')
      const instant = time.zone !== ICAL.Timezone.localTimezone ? time.toJSDate()
        : localDateTimeToInstant(date, time.toString().slice(11, 19), String(tzid ?? timezone), 'compatible')
      return { date: localDateAt(instant, timezone), instant: instant.getTime() }
    }
    const from = day(start, 'dtstart')
    const to = day(end, 'dtend')
    if (to.instant < from.instant || (start.isDate && to.instant === from.instant)) throw new Error('The event ends before it starts')
    const checkout = !start.isDate && to.date === from.date && to.instant > from.instant ? addLocalDays(from.date, 1) : to.date
    if (checkout > today) ranges.push([from.date, checkout])
  }
  const busy: string[] = []
  let next = today
  for (const [from, to] of ranges.sort(([a], [b]) => a.localeCompare(b))) {
    if (from > next) next = from
    for (; next < to; next = addLocalDays(next, 1)) {
      busy.push(next)
      if (busy.length > 10_000) throw new Error('The calendar lists too many nights')
    }
  }
  return busy
}

import { parseDate, type CalendarDate } from '@internationalized/date'
import { HTTPError, type H3Event } from 'nitro'
import { ACCOUNT_CALENDAR_PATH, accountCalendarLink, calendarMonthCells, type CalendarMode } from '~/shared/account-calendar'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { prepareAgenda, type AgendaPayload } from '~/server/utils/dashboard-agenda'
import type { AccountPane } from '~/server/utils/dashboard-context'
import { isValidCalendarDate, isValidTimezone, localDateAt, formatTimestamp } from '~/utils/timezone'
import { todayIllustration } from '~/utils/today-illustration'

const modes: { value: CalendarMode; label: string }[] = [
  { value: 'list', label: 'List' }, { value: 'month', label: 'Month' }, { value: 'year', label: 'Year' },
]
const monthName = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })
const fullDay = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const formatDay = (formatter: Intl.DateTimeFormat, date: string) => formatter.format(new Date(`${date}T00:00:00Z`))

/** The reader's own visits as a calendar: a month, a year, a list or one day, read with their session. */
export function accountCalendarPane(event: H3Event, path: unknown): AccountPane<CatalogScreenDocument> {
  const refuse = () => new HTTPError({ statusCode: 401, statusMessage: 'Sign in to view your bookings' })
  let screen: ReturnType<typeof accountCalendarScreen>
  try {
    screen = accountCalendarScreen(event, path)
  } catch (error) {
    return { refuse, prepare: () => ({ queries: [], read: () => Promise.reject(error) }) }
  }
  const { from, to, draw } = screen
  return { refuse, prepare(user) {
    const plan = prepareAgenda({ buyerUserId: user }, { from, to, kinds: ['booking', 'stay'] }, null)
    return { queries: plan.queries, read: async (_session, rows) => draw(await plan.read(rows, false)) }
  } }
}

function accountCalendarScreen(event: H3Event, path: unknown) {
  if (typeof path !== 'string' || !path.startsWith(ACCOUNT_CALENDAR_PATH) || path.includes('\\') || path.includes('#')) throw new HTTPError({ statusCode: 404, statusMessage: 'Calendar not found' })
  const [pathname, query, extra] = path.split('?')
  if (extra !== undefined) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a valid calendar date' })
  const selectedDay = pathname === ACCOUNT_CALENDAR_PATH ? undefined : pathname?.slice(ACCOUNT_CALENDAR_PATH.length + 1)
  if (pathname !== ACCOUNT_CALENDAR_PATH && (!pathname?.startsWith(ACCOUNT_CALENDAR_PATH + '/') || !isValidCalendarDate(selectedDay))) throw new HTTPError({ statusCode: 404, statusMessage: 'Calendar day not found' })
  const params = new URLSearchParams(query)
  const keys = [...params.keys()]
  if (new Set(keys).size !== keys.length || keys.some(key => !['view', 'month', 'date'].includes(key))) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a valid calendar view' })
  const date = params.get('date')
  if (date !== null && !isValidCalendarDate(date)) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a valid calendar date' })
  const rawMode = params.get('view') ?? 'month'
  const mode = modes.find(item => item.value === rawMode)?.value
  if (!mode) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a calendar view' })
  const cf = event.req.runtime?.cloudflare as { request?: { cf?: { timezone?: string } } } | undefined
  const timezone = event.req.headers.get('x-blawby-timezone') ?? cf?.request?.cf?.timezone ?? 'UTC'
  if (typeof timezone !== 'string' || !isValidTimezone(timezone)) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a valid timezone' })
  const today = localDateAt(new Date(), timezone)
  const month = params.get('month') ?? (selectedDay ?? date ?? today).slice(0, 7)
  if (!isValidCalendarDate(month + '-01')) throw new HTTPError({ statusCode: 400, statusMessage: 'Choose a valid calendar month' })
  const first = parseDate(mode === 'year' && !selectedDay ? month.slice(0, 4) + '-01-01' : month + '-01')
  const span = mode === 'year' ? { years: 1 } : { months: 1 }
  const lastDay = first.add(span).subtract({ days: 1 })
  const period = (view: CalendarMode, anchor: string, day?: string) => accountCalendarLink(ACCOUNT_CALENDAR_PATH + (day ? '/' + day : '') + '?' + new URLSearchParams({ view, month: anchor }))
  const dayLink = (day: string) => period(mode, month, day)
  const move = (delta: -1 | 1) => selectedDay ? dayLink(parseDate(selectedDay).add({ days: delta }).toString())
    : period(mode, first.add(mode === 'year' ? { years: delta } : { months: delta }).toString().slice(0, 7))
  const months = Array.from({ length: mode === 'year' ? 12 : 1 }, (_, index) => first.add({ months: index }))
  const grids = !selectedDay && mode !== 'list' ? months.map(date => ({ date, cells: calendarMonthCells(date) })) : []
  const from = selectedDay ?? grids[0]?.cells[0]?.key ?? first.toString()
  const to = selectedDay ?? grids.at(-1)?.cells.at(-1)?.key ?? lastDay.toString()
  return { from, to, draw: (agenda: AgendaPayload) => calendarDocument(agenda, { selectedDay, mode, first, month, today, grids, move, dayLink, period }) }
}

function calendarDocument(agenda: AgendaPayload, { selectedDay, mode, first, month, today, grids, move, dayLink, period }: {
  selectedDay: string | undefined; mode: CalendarMode; first: CalendarDate; month: string; today: string
  grids: { date: CalendarDate; cells: ReturnType<typeof calendarMonthCells> }[]
  move: (delta: -1 | 1) => ReturnType<typeof accountCalendarLink>; dayLink: (day: string) => ReturnType<typeof accountCalendarLink>
  period: (view: CalendarMode, anchor: string, day?: string) => ReturnType<typeof accountCalendarLink>
}): CatalogScreenDocument {
  const byDay = Map.groupBy(agenda.items, item => item.day_key)
  const title = selectedDay ? formatDay(fullDay, selectedDay) : mode === 'year' ? String(first.year) : `${formatDay(monthName, first.toString())} ${first.year}`
  const unit = selectedDay ? 'day' : mode === 'year' ? 'year' : 'month'
  const rows: CatalogRow[] = []
  const screen: CatalogScreenDocument = { title: selectedDay ? title : 'Calendar', rows, fields: [], presentation: dashboardPresentation,
    toolbar: [{ id: 'previous', replace: true, label: `Previous ${unit}`, ...move(-1), icon: 'i-lucide-chevron-left', symbol: 'chevron.left' },
      { id: 'today', replace: true, label: 'Today', ...(selectedDay ? dayLink(today) : period(mode, today.slice(0, 7))) },
      { id: 'next', replace: true, label: `Next ${unit}`, ...move(1), icon: 'i-lucide-chevron-right', symbol: 'chevron.right' }],
  }
  if (!selectedDay) {
    screen.filter_label = 'Calendar view'
    screen.active_filter = mode
    screen.filters = modes.map(item => ({ ...item, ...period(item.value, month) }))
  }
  if (grids.length) {
    screen.date_grid = { title, weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], months: grids.map(({ date, cells }) => ({
      key: date.toString().slice(0, 7), label: formatDay(monthName, date.toString()), ...period('month', date.toString().slice(0, 7)),
      days: cells.map(cell => {
        const entries = (byDay.get(cell.key) ?? []).map(item => item.title)
        return { date: cell.key, label: String(cell.number), accessibility_label: [formatDay(fullDay, cell.key), ...entries].join(', '),
          in_month: cell.inMonth, today: cell.key === today, entries, ...dayLink(cell.key) }
      }),
    })) }
  } else {
    screen.groups = []
    screen.row_style = 'cards'
    screen.image_size = 60
    screen.empty_title = selectedDay ? 'Nothing scheduled' : `No visits in ${title}`
    screen.empty_illustration = '/images/empty-states/calendar.webp'
    screen.empty_image_size = 112
    for (const [day, items] of byDay) {
      screen.groups.push({ id: day, label: formatDay(fullDay, day) })
      for (const item of items) {
        if (!item.to || !item.conversation_id) throw new Error('A booked visit has no conversation destination')
        rows.push({ id: item.id, group: day, label: item.title, summary: item.subtitle ?? undefined,
          lines: [formatTimestamp(item.starts_at, 'en', item.timezone, { hour: 'numeric', minute: '2-digit' }), item.location_title].filter((line): line is string => Boolean(line)),
          image: item.resource_image_url ?? todayIllustration[item.kind === 'stay' ? 'i-lucide-house' : 'i-lucide-calendar-check'], image_fit: item.resource_image_url ? 'cover' : 'contain',
          to: item.to, native: 'guest-conversation', query: { conversation_id: item.conversation_id } })
      }
    }
  }
  return screen
}

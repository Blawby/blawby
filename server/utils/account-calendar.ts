import { viewerTimeZone } from '~/server/utils/request-scope'
import { parseDate, type CalendarDate } from '@internationalized/date'
import { HTTPError, type H3Event } from 'nitro'
import { ACCOUNT_CALENDAR_PATH, accountCalendarLink, calendarMonthCells, type CalendarMode } from '~/shared/account-calendar'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { prepareAgenda, type AgendaPayload } from '~/server/utils/dashboard-agenda'
import type { AccountPane } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { formatCalendarDate, isValidCalendarDate, localDateAt, formatTimestamp } from '~/utils/timezone'
import { todayIllustration } from '~/server/utils/today-illustration'
import { heldNights } from '~/shared/year-calendar'

const modes = ['list', 'month', 'year'] as const satisfies readonly CalendarMode[]

/** The reader's own visits as a calendar: a month, a year, a list or one day, read with their session. */
export function accountCalendarPane(event: H3Event, path: unknown): AccountPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const refuse = () => new HTTPError({ statusCode: 401, message: platformText(locale, 'cms.account_sign_in_required') })
  let screen: ReturnType<typeof accountCalendarScreen>
  try {
    screen = accountCalendarScreen(event, path, locale)
  } catch (error) {
    return { refuse, prepare: () => ({ queries: [], read: () => Promise.reject(error) }) }
  }
  const { from, to, draw } = screen
  return { refuse, prepare(user) {
    const plan = prepareAgenda({ buyerUserId: user }, { from, to, kinds: ['booking', 'stay'] }, null)
    return { queries: plan.queries, read: async (_session, rows) => draw(await plan.read(rows, false)) }
  } }
}

function accountCalendarScreen(event: H3Event, path: unknown, locale: string) {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  if (typeof path !== 'string' || !path.startsWith(ACCOUNT_CALENDAR_PATH) || path.includes('\\') || path.includes('#')) throw new HTTPError({ statusCode: 404, message: t('page_not_found') })
  const [pathname, query, extra] = path.split('?')
  if (extra !== undefined) throw new HTTPError({ statusCode: 400, message: t('choose_a_valid_calendar_date') })
  const selectedDay = pathname === ACCOUNT_CALENDAR_PATH ? undefined : pathname?.slice(ACCOUNT_CALENDAR_PATH.length + 1)
  if (pathname !== ACCOUNT_CALENDAR_PATH && (!pathname?.startsWith(ACCOUNT_CALENDAR_PATH + '/') || !isValidCalendarDate(selectedDay))) throw new HTTPError({ statusCode: 404, message: t('choose_a_valid_calendar_day') })
  const params = new URLSearchParams(query)
  const keys = [...params.keys()]
  if (new Set(keys).size !== keys.length || keys.some(key => !['view', 'month', 'date'].includes(key))) throw new HTTPError({ statusCode: 400, message: t('the_calendar_view_could_not_be_opened') })
  const date = params.get('date')
  if (date !== null && !isValidCalendarDate(date)) throw new HTTPError({ statusCode: 400, message: t('choose_a_valid_calendar_date') })
  const rawMode = params.get('view') ?? 'month'
  const mode = modes.find(item => item === rawMode)
  if (!mode) throw new HTTPError({ statusCode: 400, message: t('the_calendar_view_could_not_be_opened') })
  const timezone = viewerTimeZone(event)
  if (!timezone) throw new HTTPError({ statusCode: 400, message: t('choose_the_time_zone') })
  const today = localDateAt(new Date(), timezone)
  const month = params.get('month') ?? (selectedDay ?? date ?? today).slice(0, 7)
  if (!isValidCalendarDate(month + '-01')) throw new HTTPError({ statusCode: 400, message: t('choose_a_valid_calendar_month') })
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
  return { from, to, draw: (agenda: AgendaPayload) => calendarDocument(agenda, locale, { selectedDay, mode, first, month, today, grids, move, dayLink, period }) }
}

function calendarDocument(agenda: AgendaPayload, locale: string, { selectedDay, mode, first, month, today, grids, move, dayLink, period }: {
  selectedDay: string | undefined; mode: CalendarMode; first: CalendarDate; month: string; today: string
  grids: { date: CalendarDate; cells: ReturnType<typeof calendarMonthCells> }[]
  move: (delta: -1 | 1) => ReturnType<typeof accountCalendarLink>; dayLink: (day: string) => ReturnType<typeof accountCalendarLink>
  period: (view: CalendarMode, anchor: string, day?: string) => ReturnType<typeof accountCalendarLink>
}): CatalogScreenDocument {
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const fullDay = (day: string) => formatCalendarDate(day, locale, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const byDay = Map.groupBy(agenda.items, item => item.day_key)
  const title = selectedDay ? fullDay(selectedDay) : formatCalendarDate(first.toString(), locale, { ...mode !== 'year' && { month: 'long' }, year: 'numeric' })
  const unit = selectedDay ? 'day' : mode === 'year' ? 'year' : 'month'
  const rows: CatalogRow[] = []
  const screen: CatalogScreenDocument = { title: selectedDay ? title : t('calendar'), rows, fields: [], presentation: dashboardPresentation,
    toolbar: [{ id: 'previous', replace: true, label: t(`previous_${unit}`), ...move(-1), icon: 'i-lucide-chevron-left', symbol: 'chevron.left' },
      { id: 'today', replace: true, label: t('today'), ...(selectedDay ? dayLink(today) : period(mode, today.slice(0, 7))) },
      { id: 'next', replace: true, label: t(`next_${unit}`), ...move(1), icon: 'i-lucide-chevron-right', symbol: 'chevron.right' }],
  }
  if (!selectedDay) {
    screen.filter_label = t('account_calendar_view')
    screen.active_filter = mode
    screen.filters = modes.map(value => ({ value, label: t(value), ...period(value, month) }))
  }
  const weekdays = (weekday: 'short' | 'narrow') => grids[0]!.cells.slice(0, 7).map(cell => formatCalendarDate(cell.key, locale, { weekday }))
  // A month and a year mark every night of a stay and the day of each timed visit; each day opens by its address.
  const held = new Set<string>(), scheduled = new Set<string>()
  const onDay = new Map<string, string[]>()
  for (const item of agenda.items) {
    if (item.kind !== 'stay') { scheduled.add(item.day_key); onDay.set(item.day_key, [...onDay.get(item.day_key) ?? [], item.title]); continue }
    if (!item.check_out_date) throw new Error(`Stay ${item.booking_id} has no check-out date`)
    for (const night of heldNights(item.day_key, item.check_out_date)) { held.add(night); onDay.set(night, [...onDay.get(night) ?? [], item.title]) }
  }
  if (grids.length && mode === 'year') {
    screen.year_grid = { title, locale, weekdays: weekdays('narrow'), today,
      labels: { booked: platformText(locale, 'cms_metadata.stay.booked'), scheduled: t('scheduled'), blocked: t('blocked') },
      day_to: dayLink('YYYY-MM-DD').to, months: grids.map(({ date, cells }) => {
        const days = cells.filter(cell => cell.inMonth)
        return { key: date.toString().slice(0, 7), label: formatCalendarDate(date.toString(), locale, { month: 'long' }), ...period('month', date.toString().slice(0, 7)),
          booked: days.filter(cell => held.has(cell.key)).map(cell => cell.number), scheduled: days.filter(cell => scheduled.has(cell.key)).map(cell => cell.number), unavailable: [] }
      }) }
  } else if (grids.length) {
    screen.date_grid = { title, today, weekdays: weekdays('short'), months: grids.map(({ date, cells }) => ({
      key: date.toString().slice(0, 7), label: formatCalendarDate(date.toString(), locale, { month: 'long' }), ...period('month', date.toString().slice(0, 7)),
      days: cells.map(cell => {
        const entries = onDay.get(cell.key) ?? []
        return { date: cell.key, label: String(cell.number), accessibility_label: [fullDay(cell.key), ...entries].join(', '),
          in_month: cell.inMonth, entries, to: dayLink(cell.key).to }
      }),
    })) }
  } else {
    screen.groups = []
    screen.row_style = 'cards'
    screen.image_size = 60
    screen.empty_title = selectedDay ? t('nothing_scheduled') : t('nothing_scheduled_in_value_1', { value_1: title })
    screen.empty_illustration = '/images/empty-states/calendar.webp'
    screen.empty_image_size = 112
    for (const [day, items] of byDay) {
      screen.groups.push({ id: day, label: fullDay(day) })
      for (const item of items) {
        if (!item.to || !item.conversation_id) throw new Error('A booked visit has no conversation destination')
        rows.push({ id: item.id, group: day, label: item.title, summary: item.subtitle ?? undefined,
          lines: [formatTimestamp(item.starts_at, locale, item.timezone, { hour: 'numeric', minute: '2-digit' }), item.location_title].filter((line): line is string => Boolean(line)),
          image: item.resource_image_url ?? todayIllustration[item.kind === 'stay' ? 'i-lucide-house' : 'i-lucide-calendar-check'], image_fit: item.resource_image_url ? 'cover' : 'contain',
          to: item.to, native: 'guest-conversation', query: { conversation_id: item.conversation_id } })
      }
    }
  }
  return screen
}

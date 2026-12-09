import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { readDashboardMemberResources, type MemberPane } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { locationClosures, placesCalendarOf, placesCalendarQueries, placesWindow, setPlacesDates, visiblePlaces, type Place, type PlaceDay, type PlaceKind } from '~/server/domain/places'
import { hoursSummary } from '~/shared/availability-settings'
import { stayGuestFirstName } from '~/shared/bookings'
import type { LocationDayClosure } from '~/shared/reservation-hours'
import { addLocalDays, isValidCalendarDate } from '~/shared/calendar-date'
import { formatCalendarRange } from '~/utils/timezone'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { finishCatalogDocument } from '~/server/utils/dashboard-catalog'

const DATES_PATH = '/api/dashboard/places/dates'
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const

/** The places and days a selection names: `kind:id` places, a range of dates and the weekdays that narrow it. */
function selection(query: Record<string, unknown>) {
  const { org: slug, from, to } = query
  const places = typeof query.places === 'string' ? query.places.split(',').map(entry => ({ kind: entry.slice(0, entry.indexOf(':')), id: entry.slice(entry.indexOf(':') + 1) })) : []
  if (typeof slug !== 'string' || !slug || !places.length || places.some(place => (place.kind !== 'location' && place.kind !== 'offering') || !place.id)) {
    throw new HTTPError({ statusCode: 422, message: 'Choose the places and the days to edit' })
  }
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to) || to <= from) throw new HTTPError({ statusCode: 422, message: 'Choose calendar dates with to after from' })
  return { slug, places: places as Array<{ kind: PlaceKind; id: string }>, from, to }
}

/** The form for opening or blocking a selection of days at places, as a pane. `query` is the document's own. */
export function placeDatesPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  let chosen: ReturnType<typeof selection>
  try {
    chosen = selection(query)
    placesWindow({ from: chosen.from, to: chosen.to })
  } catch (error) {
    return { slug, statements: [], read: () => Promise.reject(error) }
  }
  // The form names the selected places; their days are the calendar grid's. One offering's days are read as the grid reads them, so the form can say why a day can't change.
  const organization = { query: BATCH_VIEWER.organization, params: [] }
  const offering = chosen.places.length === 1 && chosen.places[0]!.kind === 'offering' ? chosen.places[0]! : null
  if (offering) {
    const window = { from: chosen.from, to: chosen.to }
    return { slug, statements: placesCalendarQueries(organization, { sql: BATCH_VIEWER.user }, window, offering), read: async ({ rows, organization: member, env }) => {
      const calendar = await placesCalendarOf(memberAccessPrincipal(member, { env, event }), window, rows, offering)
      return placeDatesDocument(event, query, chosen, calendar.places.map(entry => entry.place), rows, calendar.places[0]!.days)
    } }
  }
  const places = visiblePlaces(organization, { sql: BATCH_VIEWER.user })
  return { slug, statements: places.queries, read: async ({ rows }) => placeDatesDocument(event, query, chosen, places.read(rows), rows) }
}

function placeDatesDocument(event: H3Event, query: Record<string, unknown>, { slug, places, from, to }: ReturnType<typeof selection>, visible: Place[], rows: Parameters<typeof locationClosures>[0], offeringDays?: PlaceDay[]): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const chosen = places.map(place => visible.find(entry => entry.kind === place.kind && entry.id === place.id)
    ?? (() => { throw new HTTPError({ statusCode: 404, message: 'A selected place is not available in this workspace calendar', data: { code: 'PLACE_NOT_FOUND' } }) })())
  const org = `/dashboard/${encodeURIComponent(slug)}`
  const route = `${org}/calendar`
  // One place's hours decide which of its days are open: a link to them, and for a location why the selected days are closed.
  const place = chosen.length === 1 ? chosen[0]! : undefined
  const closures = place?.kind === 'location' ? locationClosures(rows, place.id, { from, to }) : null
  // A location says why its selected days are closed, from the hours the batch read with it; an offering, which of its days have nothing to open or block. Runs of one reason read as one range.
  const reason = (closure: LocationDayClosure) => closure.reason === 'inactive' ? t('inactive_location')
    : closure.reason === 'regular_hours' ? platformText(locale, 'cms_metadata.stay.outside_opening_hours') : closure.note || t('closed')
  const held = (day: PlaceDay) => day.held!.kind === 'booked' ? t('booked_by_guests') : day.held!.kind === 'hours' ? t('outside_value_1_s_hours', { value_1: stayGuestFirstName(place!.provider!.name) ?? place!.provider!.name }) : t('no_sessions_scheduled')
  const reasons = closures ? closures.days.map(day => ({ date: day.date, text: reason(day.closure) }))
    : (offeringDays ?? []).filter(day => day.held).map(day => ({ date: day.date, text: held(day) }))
  const runs = reasons.reduce<Array<{ from: string; to: string; reason: string }>>((all, day) => {
    const last = all.at(-1), text = day.text
    if (last && last.reason === text && addLocalDays(last.to, 1) === day.date) last.to = day.date
    else all.push({ from: day.date, to: day.date, reason: text })
    return all
  }, [])
  const closed = runs.length ? runs.map(run => `${formatCalendarRange(run.from, run.to, locale)} · ${run.reason}`).join('\n') : closures && hoursSummary(closures.hours, locale)
  const hours = place && { id: 'hours', ...closed ? { summary: closed } : {}, ...place.kind === 'location' ? { label: t('edit_hours'), to: `${org}/locations/${encodeURIComponent(place.slug!)}/hours` }
    : place.provider ? { label: t('bookable_times'), to: `${org}/team/${encodeURIComponent(place.provider.member_id)}/hours` }
      : { label: t('repeating_times'), to: `${org}/products/${encodeURIComponent(place.id)}/booking/schedule` } }
  const back = `${route}?${new URLSearchParams({ view: 'places', from })}`
  const last = addLocalDays(to, -1)
  const weekdays = typeof query.weekdays === 'string' && query.weekdays ? query.weekdays.split(',') : []
  const fields: CatalogField[] = [
    { key: 'availability', label: t('availability'), kind: 'radio', value: '', choices: [
      { value: 'open', label: t('open_selected_value_1', { value_1: platformText(locale, 'cms_metadata.stay.dates') }), body: { closed: false } },
      { value: 'block', label: t('block_value_1', { value_1: platformText(locale, 'cms_metadata.stay.dates') }), body: { closed: true } }] },
    { key: 'weekdays', label: t('apply_to_weekdays'), kind: 'tags', value: '', values: weekdays, optional: true, empty_as_null: true as const,
      choices: WEEKDAYS.map((name, index) => ({ value: String(index), label: platformText(locale, `cms.${name}`) })) },
  ]
  return finishCatalogDocument(event, {
    title: t('dates'), presentation: dashboardPresentation, fields,
    rows: hours ? [hours] : [],
    lead: [formatCalendarRange(from, last, locale), chosen.map(entry => entry.name).join(', ')].join(' · '),
    save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, back_to: back,
    commit: { kind: 'submit_request', path: `${DATES_PATH}?${new URLSearchParams({ org: slug })}`, method: 'POST', return_to: back,
      base: { places: places.map(place => `${place.kind}:${place.id}`), from, to } },
  } satisfies CatalogScreenDocument)
}

/** Every selected place saves in one batch, or none does. */
export async function writePlaceDates(event: H3Event) {
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const { places, from, to } = selection({ ...getQuery(event), ...body, places: Array.isArray(body.places) ? body.places.join(',') : undefined })
  const { env, db, organization } = await readDashboardMemberResources(event)
  const principal = memberAccessPrincipal(organization, { env, event })
  const weekdays = Array.isArray(body.weekdays) && body.weekdays.length ? body.weekdays.map(Number) : undefined
  await setPlacesDates(db, principal, places.map(place => ({ ...place, body: { from, to, closed: body.closed, ...(weekdays ? { weekdays } : {}) } })))
  return jsonResponse({ places: places.map(place => `${place.kind}:${place.id}`) })
}

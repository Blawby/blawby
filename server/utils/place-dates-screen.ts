import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { getDashboardMemberContext, type MemberPane } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { placesCalendarOf, placesCalendarQueries, placesWindow, setPlacesDates, type PlaceKind, type PlacesCalendar } from '~/server/domain/places'
import { addLocalDays, isValidCalendarDate } from '~/shared/calendar-date'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'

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
  let window: ReturnType<typeof placesWindow>
  try {
    chosen = selection(query)
    window = placesWindow({ from: chosen.from, to: chosen.to })
  } catch (error) {
    return { slug, statements: [], read: () => Promise.reject(error) }
  }
  return { slug, statements: placesCalendarQueries({ query: BATCH_VIEWER.organization, params: [] }, { sql: BATCH_VIEWER.user }, window),
    read: async ({ env, organization, rows }) => placeDatesDocument(event, query, chosen, await placesCalendarOf(memberAccessPrincipal(organization, { env, event }), window, rows)) }
}

function placeDatesDocument(event: H3Event, query: Record<string, unknown>, { slug, places, from, to }: ReturnType<typeof selection>, calendar: PlacesCalendar): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const chosen = places.map(place => calendar.places.find(entry => entry.place.kind === place.kind && entry.place.id === place.id)
    ?? (() => { throw new HTTPError({ statusCode: 404, message: 'A selected place is not available in this workspace calendar', data: { code: 'PLACE_NOT_FOUND' } }) })())
  const route = `/dashboard/${encodeURIComponent(slug)}/calendar`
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
  return {
    title: t('selected_nights'), presentation: dashboardPresentation, rows: [], fields,
    lead: [from === last ? from : `${from} – ${last}`, chosen.map(entry => entry.place.name).join(', ')].join(' · '),
    save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, back_to: back,
    commit: { kind: 'submit_request', path: `${DATES_PATH}?${new URLSearchParams({ org: slug })}`, method: 'POST', return_to: back,
      base: { places: places.map(place => `${place.kind}:${place.id}`), from, to } },
  } satisfies CatalogScreenDocument
}

/** Every selected place saves in one batch, or none does. */
export async function writePlaceDates(event: H3Event) {
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const { places, from, to } = selection({ ...getQuery(event), ...body, places: Array.isArray(body.places) ? body.places.join(',') : undefined })
  const { env, db, organization } = await getDashboardMemberContext(event, {})
  const principal = memberAccessPrincipal(organization, { env, event })
  const weekdays = Array.isArray(body.weekdays) && body.weekdays.length ? body.weekdays.map(Number) : undefined
  await setPlacesDates(db, principal, places.map(place => ({ ...place, body: { from, to, closed: body.closed, ...(weekdays ? { weekdays } : {}) } })))
  return jsonResponse({ places: places.map(place => `${place.kind}:${place.id}`) })
}

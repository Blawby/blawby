import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { createSession, prepareOfferingSchedule, prepareScheduleSession, sessionBlocked, updateSession } from '~/server/utils/availability'
import { assertProductEditorRole, authorizedProductQueries } from '~/server/utils/dashboard-editor-resources'
import { finishCatalogDocument } from '~/server/utils/dashboard-catalog'
import { readMemberPane, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { businessCalendarLink } from '~/shared/business-calendar'
import { PRODUCT_SESSION_STATUSES, type ProductSessionStatus } from '~/shared/bookings'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { isValidCalendarDate, localDateAt, localDateTimeToInstant, localNow } from '~/utils/timezone'

const SESSION_PATH = '/api/dashboard/sessions/form'
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

interface SessionLocation { id: string; title: string; status: string; timezone: string }

/** The offerings a scheduled time belongs to. */
const scheduled = (_productId: string, kind: string) => kind === 'experience' || kind === 'service'

/** The member, the offering they may edit, its schedule as every calendar reads it and the saved session, in one batch. */
function sessionScopePane(query: Record<string, unknown>, sessionId: string | undefined) {
  const { org: slug, product_id: productId } = query
  if (typeof slug !== 'string' || !slug || typeof productId !== 'string' || !productId) throw new HTTPError({ statusCode: 400, message: 'Choose the offering whose availability you want to edit' })
  const organization = { query: 'editor_product.organization_id', params: [] }
  const session = sessionId ? prepareScheduleSession(organization, { productId, sessionId }) : null
  const offering = session ? null : prepareOfferingSchedule(organization, productId, scheduled)
  const authorized = authorizedProductQueries(productId, [{ query: 'SELECT editor_product.id AS id', params: [] }, ...session?.queries ?? offering!.queries])
  return { slug, statements: authorized.queries, read: async (resources: MemberResources) => {
    await assertProductEditorRole(resources.organization)
    const [editable, ...rows] = authorized.read(resources.rows)
    if (!editable!.results.length) throw new HTTPError({ statusCode: 404, message: 'Offering not found or access denied', data: { code: 'PRODUCT_NOT_FOUND', field: 'product_id' } })
    const read = session ? await session.read(resources.env, rows, { operator: true, include: scheduled }) : { session: undefined, schedule: offering!.read(rows) }
    const schedule = read.schedule
    if (!schedule) throw new HTTPError({ statusCode: 404, message: 'This offering has no scheduled times' })
    return { ...resources, slug, product: { id: productId, kind: schedule.kind, duration_minutes: schedule.config.duration_minutes, default_capacity: schedule.config.default_capacity },
      locations: [...schedule.locations.values()] as SessionLocation[], saved: read.session }
  } } satisfies MemberPane
}

/** The local date and time an instant reads as at a zone, the form's two fields for it. */
function local(instant: string, timezone: string) {
  const parts = localNow(timezone, new Date(instant))
  return { date: parts.date, time: parts.time.slice(0, 5) }
}

/** A zone as people say it, with its city: Eastern Time (New York). */
function zoneName(locale: string, timezone: string) {
  const name = new Intl.DateTimeFormat(locale, { timeZone: timezone, timeZoneName: 'longGeneric' }).formatToParts(new Date()).find(part => part.type === 'timeZoneName')!.value
  return `${name} (${timezone.split('/').at(-1)!.replaceAll('_', ' ')})`
}

/** The form for one scheduled time of an offering: a new one at an active location, or a saved one's times, limit and status. */
export function readSessionScreen(event: H3Event): Promise<CatalogScreenDocument> {
  return readMemberPane(event, sessionScreenPane(event, getQuery(event)))
}

/** The scheduled time's form as a pane: the dashboard page's batch carries its statements. */
export function sessionScreenPane(event: H3Event, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const sessionId = typeof query.session_id === 'string' && query.session_id !== 'new' ? query.session_id : undefined
  const scope = sessionScopePane(query, sessionId)
  return { slug: scope.slug, statements: scope.statements, read: async resources => {
    const { slug, product, locations, saved, organization } = await scope.read(resources)
    const now = new Date()
    const service = product.kind === 'service'
    const hasGuests = (saved?.claimed ?? 0) > 0
    const back = businessCalendarLink(slug, { product_id: product.id, month: query.month, view: query.view, location_id: query.location_id }).to
    const placeLabel = t(service ? 'office_5cc3f8' : 'location_e6eaea')
    // The address names a place, or online: a place the offering is not at, or a saved time elsewhere, is refused rather than shown as another place's form.
    const scopeId = typeof query.location_id === 'string' && query.location_id ? query.location_id : null
    // The not-found screen says the sentence, and its Back returns to the calendar.
    const refuse = (detail: string, to = back, title?: string): never => {
      throw new HTTPError({ statusCode: 404, message: detail, data: { title, detail, return_to: to } })
    }
    // A place the offering is not at leaves the address, so Back opens the offering's calendar without it.
    if (scopeId && scopeId !== 'online' && !locations.some(entry => entry.id === scopeId)) refuse(t('this_value_1_isn_t_available_for_this_value_2', { value_1: placeLabel, value_2: t(service ? 'consultation' : 'experience') }),
      businessCalendarLink(slug, { product_id: product.id, month: query.month, view: query.view }).to, service ? t('office_unavailable') : undefined)
    const savedPlace = saved?.location_id ? locations.find(entry => entry.id === saved.location_id) ?? refuse(t('this_scheduled_time_s_saved_value_1_could_not_be_loaded', { value_1: placeLabel })) : undefined
    if (saved && scopeId && (scopeId === 'online' ? saved.location_id !== null : saved.location_id !== scopeId)) {
      refuse(t('this_value_1_does_not_belong_to_the_value_2_in_this', { value_1: t(service ? 'consultation' : 'session'), value_2: placeLabel }))
    }
    // An online time is not added here: it follows the assignee's working hours.
    if (!saved && scopeId === 'online') return finishCatalogDocument(event, { title: t('add_availability'), presentation: dashboardPresentation, rows: [], fields: [], back_to: back,
      lead: t('online_times_follow_the_value_1_s_working_hours', { value_1: getVerticalCopy(service ? 'service' : 'experience', locale).assigneeNoun }) })
    const fields: CatalogField[] = []
    let timezone: string
    if (saved) {
      timezone = saved.timezone
      const start = local(saved.starts_at, timezone), end = local(saved.ends_at, timezone)
      const today = localDateAt(now, timezone)
      fields.push(
        { key: 'date', label: t('date'), kind: 'date', value: start.date, today, disabled: hasGuests },
        { key: 'start_time', label: t('starts'), kind: 'time', value: start.time, disabled: hasGuests },
        { key: 'ends', label: t('ends'), kind: 'datetime', value: `${end.date}T${end.time}`, date_from: 'date', today, disabled: hasGuests },
      )
    } else {
      const active = locations.filter(entry => entry.status === 'active')
      // The place is the owner's to choose, as Vue's form left it: only one named by the calendar's own filter comes chosen.
      const chosen = active.find(entry => entry.id === query.location_id)
      if (!active.length) throw new HTTPError({ statusCode: 409, message: t('no_active_value_1_is_assigned_to_this_value_2', { value_1: placeLabel, value_2: t(service ? 'consultation' : 'experience') }) })
      // With several places the times' zone and today follow the place chosen, as Vue's lead followed it; until one is chosen the dates are the business's own day.
      timezone = active.length === 1 ? active[0]!.timezone : ''
      const date = typeof query.date === 'string' && isValidCalendarDate(query.date) ? query.date : ''
      const today = localDateAt(now, timezone || organization.timezone)
      const duration = product.duration_minutes
      // The zone is named once, under Ends, as the single-place form names it.
      const perPlace = (named: boolean) => active.length > 1 || named && duration !== null ? { per_choice: { field: 'location_id', values: Object.fromEntries(active.map(entry =>
        [entry.id, { ...(named && active.length > 1 ? { note: t('times_are_in_value_1', { value_1: zoneName(locale, entry.timezone) }) } : {}),
          ...(named && duration !== null ? { timezone: entry.timezone } : {}), today: localDateAt(now, entry.timezone) }])) } } : {}
      fields.push(
        { key: 'location_id', label: t(service ? 'office' : 'location'), kind: 'select', value: chosen?.id ?? '', placeholder: t(service ? 'choose_an_office' : 'choose_a_location'),
          choices: active.map(entry => ({ value: entry.id, label: entry.title, description: active.length > 1 ? zoneName(locale, entry.timezone) : undefined })) },
        { key: 'date', label: t('date'), kind: 'date', value: date, today, ...perPlace(false) },
        { key: 'start_time', label: t('starts'), kind: 'time', value: '' },
        { key: 'ends', label: t('ends'), kind: 'datetime', value: '', date_from: 'date', today, ...perPlace(true),
          ...(duration !== null ? { suggested_end: { start_time_field: 'start_time', duration_minutes: duration } } : {}) },
      )
    }
    const ends = fields.find(field => field.key === 'ends')!
    if (timezone) ends.note = t('times_are_in_value_1', { value_1: zoneName(locale, timezone) })
    // A consultation is one client's request, so a law office's time has no client limit to set; it keeps the practice area's own.
    if (!service) fields.push({ key: 'capacity', label: t('guest_limit'), kind: 'number', value: String(saved ? saved.capacity ?? '' : product.default_capacity ?? ''),
      optional: true, empty_as_null: true, min: saved?.claimed ?? 0, hint: t('blank_means_no_limit') })
    if (saved) fields.push({ key: 'status', label: t('status'), kind: 'radio', value: saved.status, disabled: hasGuests, choices: PRODUCT_SESSION_STATUSES.map(value => ({ value, label: t(value) })),
      ...hasGuests && { note: t('this_value_1_has_value_2_or_active_checkouts_manage_their_bookings', { value_1: t(service ? 'consultation' : 'session'), value_2: t(service ? 'clients_8f4d90' : 'guests_21d1f8') }) } })
    return finishCatalogDocument(event, {
      title: t(saved ? 'edit_availability' : 'add_availability'), presentation: dashboardPresentation, rows: [], fields,
      lead: saved ? [savedPlace ? savedPlace.title : t('online'), sessionBlocked(saved) ? t('blocked') : undefined].filter(Boolean).join(' · ')
        : t(service ? 'choose_the_office_for_this_consultation' : 'choose_where_this_experience_takes_place'),
      save_label: t(saved ? 'save' : 'add_to_calendar'), cancel_label: t('cancel'), desktop_cancel: true, back_to: back,
      commit: { kind: 'submit_request', path: `${SESSION_PATH}?${new URLSearchParams({ org: slug })}`, method: 'POST', return_key: 'to', idempotency_key: 'idempotency_key',
        base: { product_id: product.id, ...(saved ? { session_id: saved.id, updated_at: saved.updated_at } : {}),
          // A booked time keeps its times and status: those fields are disabled, so the form does not send them.
          ...(saved && hasGuests ? { date: local(saved.starts_at, timezone).date, start_time: local(saved.starts_at, timezone).time, ends: `${local(saved.ends_at, timezone).date}T${local(saved.ends_at, timezone).time}`, status: saved.status } : {}), month: typeof query.month === 'string' ? query.month : undefined,
          view: typeof query.view === 'string' ? query.view : undefined, scope: typeof query.location_id === 'string' ? query.location_id : undefined } },
    } satisfies CatalogScreenDocument)
  } }
}

/** Creates or updates one scheduled time and answers the calendar the owner returns to. */
export async function writeSession(event: H3Event) {
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const text = (key: string) => typeof body[key] === 'string' ? (body[key] as string) : ''
  const sessionId = text('session_id') || undefined
  const { env, db, session: auth, organization, slug, product, locations, saved } = await readMemberPane(event, sessionScopePane({ ...getQuery(event), product_id: body.product_id }, sessionId))
  const place = saved ? undefined : locations.find(entry => entry.id === text('location_id'))
  if (!saved && !place) throw new HTTPError({ statusCode: 422, message: 'Choose a location' })
  if (place && place.status !== 'active') throw new HTTPError({ statusCode: 422, message: `${place.title} is inactive` })
  const timezone = saved?.timezone ?? place!.timezone
  const [date, startTime] = [text('date'), text('start_time')]
  // The end is one date and one time, nothing after it: a longer value is refused, never cut down to its first time.
  const [, endDate = '', endTime = ''] = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(text('ends')) ?? []
  if (!isValidCalendarDate(date) || !isValidCalendarDate(endDate) || !TIME.test(startTime) || !TIME.test(endTime)) throw new HTTPError({ statusCode: 422, message: 'Choose a complete start and end date and time' })
  // A time the owner did not change keeps the instant it was saved with, so a repeated hour or a changed zone rule cannot move it.
  const instant = (day: string, time: string, original?: string) => {
    if (original && local(original, timezone).date === day && local(original, timezone).time === time) return original
    try { return localDateTimeToInstant(day, time, timezone).toISOString() }
    catch (cause) { throw new HTTPError({ statusCode: 422, message: `${day} ${time} is not a single time in ${timezone}`, cause }) }
  }
  const startsAt = instant(date, startTime, saved?.starts_at), endsAt = instant(endDate, endTime, saved?.ends_at)
  if (endsAt <= startsAt) throw new HTTPError({ statusCode: 422, message: 'The end time must be after the start time' })
  const capacity = product.kind === 'service' ? saved ? saved.capacity : product.default_capacity
    : body.capacity === null || body.capacity === undefined || body.capacity === '' ? null : Number(body.capacity)
  if (product.kind !== 'service' && capacity !== null && (!Number.isSafeInteger(capacity) || capacity < (saved?.claimed ?? 0))) throw new HTTPError({ statusCode: 422, message: `Enter a whole limit of ${saved?.claimed ?? 0} or more, or leave it blank` })
  const common = { env, organizationId: organization.id, productId: product.id, actorId: auth.user.id, startsAt, endsAt, capacity }
  let result
  if (saved) {
    const status = text('status')
    if (!(PRODUCT_SESSION_STATUSES as readonly string[]).includes(status)) throw new HTTPError({ statusCode: 422, message: 'Choose scheduled or cancelled' })
    result = await updateSession(db, { ...common, sessionId: saved.id, expectedUpdatedAt: typeof body.updated_at === 'string' ? body.updated_at : null, status: status as ProductSessionStatus })
  } else {
    const created = await createSession(db, { ...common, locationId: place!.id, idempotencyKey: text('idempotency_key') })
    if (created.length !== 1) throw new Error('The saved availability did not identify one session')
    result = created[0]!
  }
  const saveDate = local(result.starts_at, result.timezone).date
  const scope = text('scope')
  return jsonResponse({ session: result, to: businessCalendarLink(slug, { product_id: product.id, location_id: scope || undefined, month: saveDate.slice(0, 7), date: saveDate }).to })
}

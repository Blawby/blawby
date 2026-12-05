import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { queryAll } from '~/server/db'
import { jsonResponse, readRequiredBody } from '~/server/utils/api-response'
import { createSession, getScheduleSession, updateSession } from '~/server/utils/availability'
import { getDashboardMemberContext } from '~/server/utils/dashboard-context'
import { requireProductAccess } from '~/server/utils/location-access'
import { applicationLocale } from '~/server/utils/localization'
import { requireOrganizationProduct } from '~/server/utils/product-management'
import { businessCalendarLink } from '~/shared/business-calendar'
import { PRODUCT_SESSION_STATUSES, type ProductSessionStatus } from '~/shared/bookings'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { isValidCalendarDate, localDateTimeToInstant, localNow } from '~/utils/timezone'

const SESSION_PATH = '/api/dashboard/sessions/form'
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

interface SessionLocation { id: string; title: string; status: string; timezone: string }

async function readSessionScope(event: H3Event, query: Record<string, unknown>) {
  const { org: slug, product_id: productId } = query
  if (typeof slug !== 'string' || !slug || typeof productId !== 'string' || !productId) throw new HTTPError({ statusCode: 400, message: 'Choose the offering whose availability you want to edit' })
  const context = await getDashboardMemberContext(event, {})
  await requireProductAccess(event, context.organization.id, productId)
  const product = await requireOrganizationProduct(context.db, { organizationId: context.organization.id, productId })
  if ((product.kind !== 'experience' && product.kind !== 'service') || !product.booking) throw new HTTPError({ statusCode: 404, message: 'This offering has no scheduled times' })
  const locations = await queryAll<SessionLocation>(context.db, `SELECT l.id, l.title, l.status, l.timezone FROM product_locations pl
    JOIN business_locations l ON l.organization_id = pl.organization_id AND l.id = pl.location_id
    WHERE pl.organization_id = ? AND pl.product_id = ? ORDER BY l.title, l.id`, [context.organization.id, productId])
  return { ...context, slug, product, locations }
}

/** The local date and time an instant reads as at a zone, the form's two fields for it. */
function local(instant: string, timezone: string) {
  const parts = localNow(timezone, new Date(instant))
  return { date: parts.date, time: parts.time.slice(0, 5) }
}

/** The form for one scheduled time of an offering: a new one at an active location, or a saved one's times, limit and status. */
export async function readSessionScreen(event: H3Event): Promise<CatalogScreenDocument> {
  const query = getQuery(event)
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const { env, db, organization, slug, product, locations } = await readSessionScope(event, query)
  const sessionId = typeof query.session_id === 'string' && query.session_id !== 'new' ? query.session_id : undefined
  const saved = sessionId ? await getScheduleSession(db, env, { organizationId: organization.id, productId: product.id, sessionId }) : undefined
  const service = product.kind === 'service'
  const hasGuests = (saved?.claimed ?? 0) > 0
  const back = businessCalendarLink(slug, { product_id: product.id, month: query.month, view: query.view, location_id: query.location_id }).to
  const placeLabel = t(service ? 'office_5cc3f8' : 'location_e6eaea')
  const fields: CatalogField[] = []
  let timezone: string
  if (saved) {
    timezone = saved.timezone
    const start = local(saved.starts_at, timezone), end = local(saved.ends_at, timezone)
    fields.push(
      { key: 'date', label: t('start_date'), kind: 'date', value: start.date, disabled: hasGuests },
      { key: 'start_time', label: t('starts'), kind: 'time', value: start.time, disabled: hasGuests },
      { key: 'end_date', label: t('end_date'), kind: 'date', value: end.date, disabled: hasGuests },
      { key: 'end_time', label: t('ends'), kind: 'time', value: end.time, disabled: hasGuests },
    )
  } else {
    const active = locations.filter(entry => entry.status === 'active')
    const chosen = locations.find(entry => entry.id === query.location_id) ?? (active.length === 1 ? active[0] : undefined)
    if (!active.length) throw new HTTPError({ statusCode: 409, message: t('no_active_value_1_is_assigned_to_this_value_2', { value_1: placeLabel, value_2: t(service ? 'consultation' : 'experience') }) })
    // With several places the zone follows the selected place, which the choice labels show; a fixed lead would go stale.
    timezone = active.length === 1 ? chosen!.timezone : ''
    const date = typeof query.date === 'string' && isValidCalendarDate(query.date) ? query.date : ''
    fields.push(
      { key: 'location_id', label: placeLabel, kind: 'select', value: chosen?.id ?? '', choices: active.map(entry => ({ value: entry.id, label: active.length > 1 ? `${entry.title} · ${entry.timezone}` : entry.title })) },
      { key: 'date', label: t('start_date'), kind: 'date', value: date },
      { key: 'start_time', label: t('starts'), kind: 'time', value: '' },
      { key: 'end_date', label: t('end_date'), kind: 'date', value: '', optional: true, empty_as_null: true },
      { key: 'end_time', label: t('ends'), kind: 'time', value: '' },
    )
  }
  fields.push({ key: 'capacity', label: t(service ? 'client_limit' : 'guest_limit'), kind: 'number', value: String(saved ? saved.capacity ?? '' : product.booking!.default_capacity ?? ''),
    optional: true, empty_as_null: true, min: saved?.claimed ?? 0, hint: t('blank_means_no_limit') })
  if (saved) fields.push({ key: 'status', label: t('status'), kind: 'radio', value: saved.status, disabled: hasGuests, choices: PRODUCT_SESSION_STATUSES.map(value => ({ value, label: t(value) })) })
  const savedPlace = saved?.location_id ? locations.find(entry => entry.id === saved.location_id) : undefined
  return {
    title: t(saved ? 'edit_availability' : 'add_availability'), presentation: dashboardPresentation, rows: [], fields,
    lead: [timezone ? t('times_are_in_value_1', { value_1: timezone }) : undefined, saved ? savedPlace?.title ?? t('online') : undefined].filter(Boolean).join(' · '),
    save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, back_to: back,
    commit: { kind: 'submit_request', path: `${SESSION_PATH}?${new URLSearchParams({ org: slug })}`, method: 'POST', return_key: 'to', idempotency_key: 'idempotency_key',
      base: { product_id: product.id, ...(saved ? { session_id: saved.id, updated_at: saved.updated_at } : {}),
        // A booked time keeps its times and status: those fields are disabled, so the form does not send them.
        ...(saved && hasGuests ? { date: local(saved.starts_at, timezone).date, start_time: local(saved.starts_at, timezone).time, end_date: local(saved.ends_at, timezone).date, end_time: local(saved.ends_at, timezone).time, status: saved.status } : {}), month: typeof query.month === 'string' ? query.month : undefined,
        view: typeof query.view === 'string' ? query.view : undefined, scope: typeof query.location_id === 'string' ? query.location_id : undefined } },
  } satisfies CatalogScreenDocument
}

/** Creates or updates one scheduled time and answers the calendar the owner returns to. */
export async function writeSession(event: H3Event) {
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const { env, db, session: auth, organization, slug, product, locations } = await readSessionScope(event, { ...getQuery(event), product_id: body.product_id })
  const text = (key: string) => typeof body[key] === 'string' ? (body[key] as string) : ''
  const sessionId = text('session_id') || undefined
  const saved = sessionId ? await getScheduleSession(db, env, { organizationId: organization.id, productId: product.id, sessionId }) : undefined
  const place = saved ? undefined : locations.find(entry => entry.id === text('location_id'))
  if (!saved && !place) throw new HTTPError({ statusCode: 422, message: 'Choose a location' })
  if (place && place.status !== 'active') throw new HTTPError({ statusCode: 422, message: `${place.title} is inactive` })
  const timezone = saved?.timezone ?? place!.timezone
  const [date, startTime, endTime] = [text('date'), text('start_time'), text('end_time')]
  const endDate = text('end_date') || date
  if (!isValidCalendarDate(date) || !isValidCalendarDate(endDate) || !TIME.test(startTime) || !TIME.test(endTime)) throw new HTTPError({ statusCode: 422, message: 'Choose a complete start and end date and time' })
  // A time the owner did not change keeps the instant it was saved with, so a repeated hour or a changed zone rule cannot move it.
  const instant = (day: string, time: string, original?: string) => {
    if (original && local(original, timezone).date === day && local(original, timezone).time === time) return original
    try { return localDateTimeToInstant(day, time, timezone).toISOString() }
    catch (cause) { throw new HTTPError({ statusCode: 422, message: `${day} ${time} is not a single time in ${timezone}`, cause }) }
  }
  const startsAt = instant(date, startTime, saved?.starts_at), endsAt = instant(endDate, endTime, saved?.ends_at)
  if (endsAt <= startsAt) throw new HTTPError({ statusCode: 422, message: 'The end time must be after the start time' })
  const capacity = body.capacity === null || body.capacity === undefined || body.capacity === '' ? null : Number(body.capacity)
  if (capacity !== null && (!Number.isSafeInteger(capacity) || capacity < (saved?.claimed ?? 0))) throw new HTTPError({ statusCode: 422, message: `Enter a whole limit of ${saved?.claimed ?? 0} or more, or leave it blank` })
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

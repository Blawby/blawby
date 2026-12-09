import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { readDashboardMemberResources, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardCalendarNight } from '~/server/utils/dashboard-bookings'
import { organizationEventContext } from '~/server/utils/organization-events'
import { readRequiredBody, jsonResponse } from '~/server/utils/api-response'
import { prepareStayCalendar, setStayNightsAtHomes, stayAccessFor } from '~/server/domain/stays'
import { parseCalendarEditorHomeIds } from '~/shared/home-calendar-viewport'
import { isValidCalendarDate } from '~/shared/calendar-date'
import { MAX_STAY_NIGHTS, NIGHT_PRICE_CHANGE_PERCENT, STAY_CALENDAR_DAYS } from '~/shared/bookings'
import { currencyFractionDigits } from '~/shared/currencies'
import { formatMinorAmount } from '~/shared/prices'
import { businessCalendarLink } from '~/shared/business-calendar'
import { bookingEditorPath } from '~/shared/messages-contract'
import { formatCalendarRange } from '~/utils/timezone'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { finishCatalogDocument } from '~/server/utils/dashboard-catalog'

const NIGHTS_PATH = '/api/dashboard/stay-homes/nights'
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const

/** The nights a selection names, as the form shows and writes them: the homes, a range of dates and the weekdays that narrow it. */
function selection(query: Record<string, unknown>) {
  const slug = query.org
  const ids = parseCalendarEditorHomeIds(query.product_ids)
  const { from, to } = query
  if (typeof slug !== 'string' || !slug || !ids) throw new HTTPError({ statusCode: 422, message: 'Choose the homes and the nights to edit' })
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to) || to <= from || (Date.parse(to) - Date.parse(from)) / 86_400_000 > STAY_CALENDAR_DAYS) {
    throw new HTTPError({ statusCode: 422, message: 'Choose calendar dates with to after from' })
  }
  const weekdays = query.weekdays === undefined || query.weekdays === '' ? null : String(query.weekdays).split(',').map(Number)
  if (weekdays && weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw new HTTPError({ statusCode: 422, message: 'Choose weekdays from Sunday to Saturday' })
  return { slug, ids, from, to, weekdays }
}

/** The form for editing a selection of nights, as a pane: what changes is chosen, and one request writes every home. `query` is the document's own. */
export function stayNightsPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  let chosen: ReturnType<typeof selection>
  try {
    chosen = selection(query)
  } catch (error) {
    return { slug, statements: [], read: () => Promise.reject(error) }
  }
  const plan = prepareStayCalendar({ from: chosen.from, to: chosen.to, productId: null, productIds: chosen.ids })
  return { slug, statements: plan.queries, read: ({ env, organization, rows }) => stayNightsDocument(event, chosen, plan.read, { env, organization, rows }) }
}

async function stayNightsDocument(event: H3Event, { slug, ids, from, to, weekdays }: ReturnType<typeof selection>, readCalendar: ReturnType<typeof prepareStayCalendar>['read'],
  { env, organization, rows }: Pick<MemberResources, 'env' | 'organization' | 'rows'>): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const calendar = readCalendar(rows, access.manage)
  if (calendar.homes.length !== ids.length || calendar.homes.some(row => !row.can_edit_nights)) {
    throw new HTTPError({ statusCode: 404, message: 'A selected home is not available in this workspace calendar', data: { code: 'PRODUCT_NOT_FOUND' } })
  }
  const chosen = calendar.homes.flatMap(row => row.nights.map(dashboardCalendarNight).filter(night => !weekdays || weekdays.includes(weekdayOf(night.date))).map(night => ({ home: row.home, night })))
  const free = chosen.filter(entry => !entry.night.booking_id)
  // Every home is priced in its business's one currency.
  const currency = calendar.homes[0]!.home.currency
  const prices = access.manage && !access.operationalOnly
  const only = (pick: (night: (typeof free)[number]['night']) => string) => new Set(free.map(entry => pick(entry.night))).size === 1 ? pick(free[0]!.night) : t('mixed')
  const route = `/dashboard/${encodeURIComponent(slug)}/calendar`
  const one = ids.length === 1 ? calendar.homes[0]!.home : undefined
  const editor = one && access.manage ? `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(one.product_id)}` : undefined
  const minimums = new Set(calendar.homes.map(row => row.home.min_nights))
  const minimum = minimums.size === 1 ? calendar.homes[0]!.home.min_nights : undefined
  const basePrice = one ? t('default_nightly_price_value_1', { value_1: one.base_price_minor === null ? t('not_set') : formatMinorAmount(one.base_price_minor, currency, locale) })
    : t('default_nightly_prices_are_set_per_home')
  // What Airbnb has not taken of the free nights: refused and waiting for review, or not sent yet.
  const channel = [...new Set(free.flatMap(({ night }) => night.channel?.state === 'needs_review' && night.channel.detail ? [night.channel.detail]
    : night.channel?.state === 'pending' ? [platformText(locale, 'cms_metadata.stay.not_on_the_channel_yet_detail', { detail: night.channel.detail ?? platformText(locale, 'cms_metadata.stay.waiting_to_be_sent') })] : []))]
  const keep = (key: string, label: string, choices: Array<[string, string, Record<string, unknown>]>, extra: Partial<CatalogField> = {}): CatalogField => ({
    key, label, kind: 'radio', value: 'keep', ...extra,
    choices: [{ value: 'keep', label: t('keep_each_night_s_setting'), body: {} }, ...choices.map(([value, text, body]) => ({ value, label: text, body }))],
  })
  const fields: CatalogField[] = [
    keep('availability', t('availability'), [['open', t('open_selected_value_1', { value_1: t('nights') }), { closed: false }], ['block', t('block_value_1', { value_1: t('nights') }), { closed: true }]]),
    ...(prices ? [
      keep('price_mode', t('nightly_price'), [['set', t('set_price'), {}], ['percent', t('adjust_by_percentage'), {}], ['listing', t('use_listing_price'), { price_minor: null }]],
        { hint: t('existing_bookings_keep_the_price_they_were_booked_at') }),
      { key: 'price_minor', label: t('set_price'), kind: 'money' as const, suffix: currency, value: '', optional: true, omit_empty: true as const, minor_digits: currencyFractionDigits(currency), min: 0,
        hint: only(night => night.price_minor === null ? t('no_price_set') : String(night.price_minor)), note: basePrice, visible_when: [{ field: 'price_mode', values: ['set'] }] },
      { key: 'price_change_percent', label: t('price_change'), kind: 'number' as const, value: '', optional: true, omit_empty: true as const, min: -NIGHT_PRICE_CHANGE_PERCENT, max: NIGHT_PRICE_CHANGE_PERCENT,
        visible_when: [{ field: 'price_mode', values: ['percent'] }] },
    ] : []),
    { key: 'min_stay_arrival', label: t('minimum_nights_on_arrival'), kind: 'number', value: '', optional: true, omit_empty: true as const, min: 1, max: MAX_STAY_NIGHTS,
      hint: only(night => String(night.min_stay_arrival)),
      note: minimum === undefined ? t('home_defaults_differ_by_home') : t('home_default_value_1_value_2', { value_1: minimum, value_2: t(minimum === 1 ? 'night' : 'nights') }) },
    { key: 'max_stay', label: t('maximum_nights'), kind: 'number', value: '', optional: true, omit_empty: true as const, min: 1, max: MAX_STAY_NIGHTS,
      hint: only(night => night.max_stay === null ? t('not_set') : String(night.max_stay)) },
    { key: 'weekdays', label: t('apply_to_weekdays'), kind: 'tags', value: '', values: weekdays?.map(String) ?? [], optional: true, empty_as_null: true as const,
      choices: WEEKDAYS.map((name, index) => ({ value: String(index), label: platformText(locale, `cms.${name}`) })) },
    ...(prices ? [keep('reset', t('reset_all_night_settings'), [['reset', t('reset_value_1_remove_the_selected_nights_custom_prices_closures_and_stay', { value_1: t('nights') }), { reset: true }]])] : []),
    keep('closed_to_arrival', t('allow_check_in'), [['open', t('allowed'), { closed_to_arrival: false }], ['block', t('not_allowed'), { closed_to_arrival: true }]]),
    keep('closed_to_departure', t('allow_checkout'), [['open', t('allowed'), { closed_to_departure: false }], ['block', t('not_allowed'), { closed_to_departure: true }]]),
  ]
  const days = weekdays ?? WEEKDAYS.map((_, index) => index)
  // `to` is the exclusive end: the last night is the day before it.
  const last = new Date(Date.parse(`${to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  return finishCatalogDocument(event, {
    title: t('selected_nights'), presentation: dashboardPresentation, fields,
    ...(channel.length ? { issues: [{ group: 'channel', title: t('airbnb'), detail: channel.join(' ') }] } : {}),
    rows: [
      ...[...new Set(chosen.flatMap(entry => entry.night.booking_id ? [entry.night.booking_id] : []))].map(id => ({ id: `stay:${id}`, label: t('view_stay'), to: bookingEditorPath(slug, id) })),
      ...(one ? [{ id: 'calendar', label: t('open_calendar'), to: businessCalendarLink(slug, { product_id: one.product_id, month: from.slice(0, 7), date: from }).to }] : []),
      ...(editor ? [{ id: 'internal-name', label: t('edit_internal_name'), to: `${editor}/internal-name` }] : []),
      ...(editor && prices ? [{ id: 'price', label: t('edit_default_price'), summary: basePrice, to: `${editor}/price` }] : []),
    ],
    lead: [formatCalendarRange(from, last, locale), one ? one.internal_name : `${ids.length} ${t('homes_cd6688')}`, `${free.length} ${t(free.length === 1 ? 'night' : 'nights')}`,
      ...(chosen.length > free.length ? [platformText(locale, 'cms_metadata.stay.count_booked_night_is_left_out_count_booked_nights_are_left_out', { count: chosen.length - free.length })] : []),
      ...(weekdays ? [days.map(day => platformText(locale, `cms.${WEEKDAYS[day]}`)).join(', ')] : [])].join(' · '),
    save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, back_to: route,
    commit: { kind: 'submit_request', path: `${NIGHTS_PATH}?${new URLSearchParams({ org: slug })}`, method: 'POST', return_to: route,
      base: { product_ids: ids, from, to, booked: Object.fromEntries(calendar.homes.map(row => [row.home.product_id, row.nights.map(dashboardCalendarNight).filter(night => night.booking_id).map(night => night.date)])) } },
  } satisfies CatalogScreenDocument)
}

/** One write for the selection: every home's nights commit together, or none do. */
export async function writeStayNights(event: H3Event) {
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const { ids, from, to, weekdays } = selection({ ...getQuery(event), ...body, product_ids: JSON.stringify(body.product_ids), weekdays: Array.isArray(body.weekdays) && body.weekdays.length ? body.weekdays.join(',') : undefined })
  const { env, db, organization, session } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  access.audit = organizationEventContext(event, 'dashboard', session.user.id, session.session)
  const { product_ids: _ids, from: _from, to: _to, weekdays: _weekdays, booked, ...patch } = body
  const bookedAtOpen = typeof booked === 'object' && booked !== null && !Array.isArray(booked) ? booked as Record<string, unknown> : {}
  // A home whose every selected night was booked when the form opened has nothing to write; the rest still save.
  const selected: string[] = []
  for (let day = from; day < to; day = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) if (!weekdays || weekdays.includes(weekdayOf(day))) selected.push(day)
  const editable = ids.filter(product_id => { const excluded = Array.isArray(bookedAtOpen[product_id]) ? bookedAtOpen[product_id] as string[] : []; return selected.some(day => !excluded.includes(day)) })
  if (!editable.length) throw new HTTPError({ statusCode: 422, message: 'Every selected night is booked', data: { code: 'NO_EDITABLE_NIGHTS' } })
  const results = await setStayNightsAtHomes(db, env, access, editable.map(product_id => ({ ...patch, product_id, from, to, ...(weekdays ? { weekdays } : {}), ...(Array.isArray(bookedAtOpen[product_id]) ? { exclude_dates: bookedAtOpen[product_id] } : {}) })), { requireUnbooked: true, requireCurrentOrFuture: true })
  return jsonResponse({ homes: results.map(result => ({ product_id: result.home.product_id, channel_push: result.channel_push })) })
}

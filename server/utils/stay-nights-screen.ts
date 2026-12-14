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
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { businessCalendarLink } from '~/shared/business-calendar'
import { calendarReservationPath } from '~/shared/messages-contract'
import { formatCalendarRange } from '~/utils/timezone'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { finishCatalogDocument } from '~/server/utils/dashboard-catalog'

const NIGHTS_PATH = '/api/dashboard/stay-homes/nights'
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay()
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
/** The selection's summary, then one screen per setting it opens, as Vue's night inspector. */
const CONCERNS = ['summary', 'price', 'minimum', 'custom', 'maximum', 'arrival'] as const
type Concern = (typeof CONCERNS)[number]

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
  const concern = query.concern === undefined || query.concern === '' ? 'summary' : String(query.concern)
  if (!(CONCERNS as readonly string[]).includes(concern)) throw new HTTPError({ statusCode: 404, message: 'Night setting not found' })
  // The calendar the selection was made in, by its own query alone, so the address of each screen keeps the grid beside it as it was.
  const { from: _selection, ...beside } = Object.fromEntries(new URL(typeof query.calendar === 'string' && query.calendar ? query.calendar : '/', 'https://dashboard.local').searchParams)
  const calendar = businessCalendarLink(slug, beside).to
  return { slug, ids, from, to, weekdays, calendar, concern: concern as Concern, mode: query.mode === 'percent' ? 'percent' as const : 'set' as const }
}

/** The form for editing a selection of nights, as a pane: what changes is chosen, and one request writes every home. `query` is the document's own. */
export function stayNightsPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  let chosen: ReturnType<typeof selection>
  try {
    chosen = selection(query)
  } catch (error) {
    return { slug, statements: [], read: () => Promise.reject(error) }
  }
  const plan = prepareStayCalendar({ from: chosen.from, to: chosen.to, productId: null, productIds: chosen.ids, explainMinimumGaps: true })
  return { slug, statements: plan.queries, read: ({ env, organization, rows }) => stayNightsDocument(event, chosen, plan.read, { env, organization, rows }) }
}

async function stayNightsDocument(event: H3Event, { slug, ids, from, to, weekdays, calendar: route, concern, mode }: ReturnType<typeof selection>, readCalendar: ReturnType<typeof prepareStayCalendar>['read'],
  { env, organization, rows }: Pick<MemberResources, 'env' | 'organization' | 'rows'>): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const calendar = readCalendar(rows, access.manage)
  if (calendar.homes.length !== ids.length || calendar.homes.some(row => !row.can_edit_nights)) {
    throw new HTTPError({ statusCode: 404, message: 'A selected home is not available in this workspace calendar', data: { code: 'PRODUCT_NOT_FOUND' } })
  }
  const chosen = calendar.homes.flatMap(row => row.nights.map(night => dashboardCalendarNight(night, locale)).filter(night => !weekdays || weekdays.includes(weekdayOf(night.date))).map(night => ({ home: row.home, night })))
  const free = chosen.filter(entry => !entry.night.booking_id)
  // Every home is priced in its business's one currency.
  const currency = calendar.homes[0]!.home.currency
  const prices = access.manage && !access.operationalOnly
  const one = ids.length === 1 ? calendar.homes[0]!.home : undefined
  const editor = one && access.manage ? `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(one.product_id)}` : undefined
  const minimums = new Set(calendar.homes.map(row => row.home.min_nights))
  const minimum = minimums.size === 1 ? calendar.homes[0]!.home.min_nights : undefined
  const basePrice = one ? t('default_nightly_price_value_1', { value_1: one.base_price_minor === null ? t('not_set') : formatMinorAmount(one.base_price_minor, currency, locale, 'omit_whole_fraction') })
    : t('default_nightly_prices_are_set_per_home')
  // What Airbnb has not taken of the free nights: refused and waiting for review, or not sent yet.
  const channel = [...new Set(free.flatMap(({ night }) => night.channel?.state === 'needs_review' && night.channel.detail ? [night.channel.detail]
    : night.channel?.state === 'pending' ? [platformText(locale, 'cms_metadata.stay.not_on_the_channel_yet_detail', { detail: night.channel.detail ?? platformText(locale, 'cms_metadata.stay.waiting_to_be_sent') })] : []))]
  const keep = (key: string, label: string, choices: Array<[string, string, Record<string, unknown>]>): CatalogField => ({
    key, label, kind: 'radio', value: 'keep',
    choices: [{ value: 'keep', label: t('keep_each_night_s_setting'), body: {} }, ...choices.map(([value, text, body]) => ({ value, label: text, body }))],
  })
  const nouns = t('nights')
  const count = (value: number) => `${value} ${t(value === 1 ? 'night' : 'nights')}`
  // One value the free nights share, or undefined where they differ.
  const same = <T>(pick: (night: (typeof free)[number]['night']) => T): T | undefined => new Set(free.map(entry => pick(entry.night))).size === 1 ? pick(free[0]!.night) : undefined
  const price = same(night => night.price_minor)
  const digits = currencyFractionDigits(currency)
  const priceLabel = price === undefined ? t('mixed_prices') : price === null ? t('no_price_set')
    : formatMinorAmount(price, currency, locale, 'compact')
  const nightMinimum = same(night => night.min_stay_arrival)
  const minimumLabel = nightMinimum === undefined ? t('mixed') : count(nightMinimum)
  const defaultMinimum = minimum === undefined ? t('home_defaults_differ_by_home') : t('home_default_value_1_value_2', { value_1: minimum, value_2: t(minimum === 1 ? 'night' : 'nights') })
  const days = weekdays ?? WEEKDAYS.map((_, index) => index)
  // `to` is the exclusive end: the last night is the day before it.
  const last = new Date(Date.parse(`${to}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  const date_chip = formatCalendarRange(from, last, locale)
  const lead = [one ? one.internal_name : `${ids.length} ${t('homes_cd6688')}`, count(free.length),
    // With every night booked the summary's own row says so; the lead does not say it again.
    ...(free.length && chosen.length > free.length ? [platformText(locale, 'cms_metadata.stay.count_booked_night_is_left_out_count_booked_nights_are_left_out', { count: chosen.length - free.length })] : []),
    ...(weekdays ? [days.map(day => platformText(locale, `cms.${WEEKDAYS[day]}`)).join(', ')] : [])].join(' · ')
  // Every screen writes the selection in one request; the nights booked when it opened are left out of it.
  const write = `${NIGHTS_PATH}?${new URLSearchParams({ org: slug })}`
  const base = { product_ids: ids, from, to,
    booked: Object.fromEntries(calendar.homes.map(row => [row.home.product_id, row.nights.filter(night => night.booking_id).map(night => night.date)])) }
  const request = (label: string, body: Record<string, unknown>, confirm?: { title: string; detail: string; confirm_label: string; cancel_label: string }) =>
    ({ kind: 'request' as const, label, requests: [{ path: write, method: 'POST' as const, body: { ...base, ...(weekdays ? { weekdays } : {}), ...body } }], ...(confirm ? { confirm } : {}) })
  const [calendarPath, calendarQuery = ''] = route.split('?') as [string, string?]
  const selected = { ...Object.fromEntries(new URLSearchParams(calendarQuery)), product_ids: JSON.stringify(ids), from, to, ...(weekdays ? { weekdays: weekdays.join(',') } : {}) }
  const summary = `${calendarPath}/nights?${new URLSearchParams(selected)}`
  const screen = (name: Concern, extra: Record<string, string> = {}) => `${calendarPath}/nights/${name}?${new URLSearchParams({ ...selected, ...extra })}`
  const editable = access.manage && free.length > 0
  if (concern !== 'summary' && !editable || (concern === 'price' && !prices)) throw new HTTPError({ statusCode: 403, message: t('only_owners_and_admins_can_change_these_value_1', { value_1: nouns }) })
  const gap = one ? chosen[0]?.night.minimum_gap : undefined
  const issues = [
    ...(channel.length ? [{ group: 'channel', title: t('airbnb'), detail: channel.join(' ') }] : []),
    ...(gap && from >= gap.from && to <= gap.to ? [{ group: 'availability', title: t('minimum_nights'), detail: gap.detail }] : []),
  ]
  const page = { presentation: dashboardPresentation, lead, date_chip, ...(issues.length ? { issues } : {}), save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true as const }
  // A setting's screen saves the selection's nights and returns to its summary.
  const form = (title: string, fields: CatalogField[], rows: CatalogScreenDocument['rows'] = [], extra: Partial<CatalogScreenDocument> = {}) => finishCatalogDocument(event, {
    ...page, title, fields: [...fields, { key: 'weekdays', label: t('apply_to_weekdays'), kind: 'tags', value: '', values: weekdays?.map(String) ?? [], optional: true, empty_as_null: true as const,
      hint: t('the_change_applies_only_to_the_chosen_weekdays_within_these_dates'), choices: WEEKDAYS.map((name, index) => ({ value: String(index), label: platformText(locale, `cms.${name}`) })) }],
    rows, back_to: summary, ...extra, commit: { kind: 'submit_request', path: write, method: 'POST', return_to: summary, base },
  } satisfies CatalogScreenDocument)

  if (concern === 'price') return form(t('nightly_price_for_selected_dates'), mode === 'set'
    ? [{ key: 'price_minor', label: t('nightly_price'), kind: 'money', suffix: currency, minor_digits: digits, min: 0,
      figure: { money: { currency, locale }, ...(editor && { help: { label: t('price_and_fees'), to: `${editor}/price` } }) },
      value: typeof price === 'number' ? minorAmountToMajor(price, currency) : '', placeholder: price === undefined ? t('mixed_prices') : t('use_listing_price'), note: basePrice,
      hint: t('existing_bookings_keep_the_price_they_were_booked_at') }]
    : [{ key: 'price_change_percent', label: t('adjust_by_percentage'), kind: 'number', value: '', min: -NIGHT_PRICE_CHANGE_PERCENT, max: NIGHT_PRICE_CHANGE_PERCENT, placeholder: '0',
      suffix: '%', figure: { range: { min: -NIGHT_PRICE_CHANGE_PERCENT, max: NIGHT_PRICE_CHANGE_PERCENT, step: 1, initial: 0 } },
      note: t('each_night_s_own_price_changes_by_this_percent_from_value_1', { value_1: NIGHT_PRICE_CHANGE_PERCENT, value_2: NIGHT_PRICE_CHANGE_PERCENT }) }],
  [{ id: 'restore', label: t('restore_listing_price'), action: request(t('restore_listing_price'), { price_minor: null }) }],
  { filters: [{ value: 'set', label: t('set_price'), to: screen('price') }, { value: 'percent', label: t('adjust_by_percentage'), to: screen('price', { mode: 'percent' }) }],
    filter_label: t('price_change'), active_filter: mode, filter_style: 'segmented' })

  if (concern === 'minimum') return form(t('minimum_nights'), [{ key: 'min_stay_arrival', label: t('minimum_nights_on_arrival'), kind: 'number', value: nightMinimum === undefined ? '' : String(nightMinimum), optional: true, min: 1, max: MAX_STAY_NIGHTS,
    placeholder: nightMinimum === undefined ? t('mixed_settings') : t('use_home_default'), hint: minimumLabel, suffix: nouns, figure: { step: 1 },
    presets: [{ label: t('1_night'), value: '1' }, { label: t('3_nights'), value: '3' }, { label: t('1_week'), value: '7' },
      { label: minimum === undefined ? t('home_default') : t('home_default_value_1', { value_1: minimum }), value: '' }],
    note: [...(chosen.length > free.length ? [t('existing_bookings_keep_the_stay_rules_they_were_booked_with')] : []),
      t('set_a_minimum_stay_for_specific_dates_it_applies_to_arrivals_on', { value_1: one ? t('the_home_default_of_value_1_value_2_stays_on_every_other', { value_1: one.min_nights, value_2: t(one.min_nights === 1 ? 'night' : 'nights') })
        : t('each_home_s_default_stays_on_every_other_night') })].join(' ') }])

  const maximum = same(night => night.max_stay)
  if (concern === 'maximum') return form(t('maximum_nights'), [{ key: 'max_stay', label: t('maximum_nights'), kind: 'number', value: maximum == null ? '' : String(maximum), optional: true, min: 1, max: MAX_STAY_NIGHTS,
    placeholder: maximum === undefined ? t('mixed_settings') : t('use_default'), suffix: nouns, figure: { step: 1 }, note: t('clear_this_override_to_remove_the_night_s_maximum') }])

  if (concern === 'arrival') return form(t('check_in_and_checkout'), [
    keep('closed_to_arrival', t('allow_check_in'), [['open', t('allowed'), { closed_to_arrival: false }], ['block', t('not_allowed'), { closed_to_arrival: true }]]),
    keep('closed_to_departure', t('allow_checkout'), [['open', t('allowed'), { closed_to_departure: false }], ['block', t('not_allowed'), { closed_to_departure: true }]]),
  ])

  if (concern === 'custom') {
    return finishCatalogDocument(event, { ...page, title: t('custom_settings'), fields: [], back_to: summary, compact_sheet: true, done_label: t('done'), rows: [
      { id: 'maximum', label: t('maximum_nights'), value: maximum === undefined ? t('mixed') : maximum === null ? t('not_set') : count(maximum), to: screen('maximum') },
      { id: 'arrival', label: t('check_in_and_checkout'), to: screen('arrival') },
      ...(prices ? [{ id: 'reset', label: t('reset_all_night_settings'), action: request(t('reset_all_night_settings'), { reset: true }, { title: t('reset_all_night_settings'),
        detail: t('reset_value_1_remove_the_selected_nights_custom_prices_closures_and_stay', { value_1: nouns }), confirm_label: t('reset_all_night_settings'), cancel_label: t('cancel') }) }] : []),
    ] } satisfies CatalogScreenDocument)
  }

  // The summary: whether the nights are open, what they cost and their minimum, then the screens for the rest.
  const closed = same(night => night.closed)
  const availability = !free.length ? [{ id: 'availability', label: chosen.length ? platformText(locale, 'cms_metadata.stay.count_booked_night_is_left_out_count_booked_nights_are_left_out', { count: chosen.length })
    : t('no_selected_value_1_falls_on_the_chosen_weekdays', { value_1: t('night') }) }]
    : closed === undefined ? [
      { id: 'availability', label: t('availability'), value: t('mixed_availability') },
      ...(access.manage ? [
        { id: 'open-all', label: t('open_all_value_1', { value_1: nouns }), action: request(t('open_all_value_1', { value_1: nouns }), { closed: false }, { title: t('mixed_availability'),
          detail: platformText(locale, 'cms_semantics.open_selected_dates', { count: free.length }), confirm_label: t('open_all_value_1', { value_1: nouns }), cancel_label: t('keep_dates_blocked') }) },
        { id: 'block-all', label: t('block_all_value_1', { value_1: nouns }), action: request(t('block_all_value_1', { value_1: nouns }), { closed: true }, { title: t('mixed_availability'),
          detail: platformText(locale, 'cms_semantics.block_selected_dates', { count: free.length }), confirm_label: t('block_all_value_1', { value_1: nouns }), cancel_label: t('keep_dates_open') }) },
      ] : []),
    ]
      : [access.manage ? { id: 'availability', label: t(closed ? 'blocked' : 'available'), checked: !closed,
        action: request(closed ? t('open_selected_value_1', { value_1: nouns }) : t('block_value_1', { value_1: nouns }), { closed: !closed }) }
        : { id: 'availability', label: t('availability'), value: t(closed ? 'blocked' : 'available') }]
  return finishCatalogDocument(event, {
    ...page, title: t('selected_nights'), fields: [], back_to: route, compact_sheet: true, done_label: t('done'),
    // A price and a minimum describe free nights: a selection of booked nights alone has neither.
    cards: free.length ? [
      { id: 'night-price', label: t('nightly_price'), value: priceLabel, card_style: 'tile' as const, ...(prices && editable ? { to: screen('price') } : {}) },
      { id: 'night-minimum', label: t('minimum_nights'), value: minimumLabel, summary: defaultMinimum, card_style: 'tile' as const, ...(editable ? { to: screen('minimum') } : {}) },
    ] : [],
    rows: [
      ...availability,
      ...[...new Set(chosen.flatMap(entry => entry.night.booking_id ? [entry.night.booking_id] : []))].map(id => ({ id: `stay:${id}`, label: t('view_stay'), to: calendarReservationPath(slug, id) })),
      ...(editable ? [{ id: 'custom', label: t('custom_settings'), to: screen('custom') }] : []),
      ...(one && editable ? [{ id: 'add-stay', label: t('add_stay'), icon: 'i-lucide-plus', to: `/dashboard/${encodeURIComponent(slug)}/calendar/stays/new?${new URLSearchParams({ product_id: one.product_id, check_in_date: from, check_out_date: to })}` }] : []),
      ...(editor && prices ? [{ id: 'price', label: t('edit_default_price'), summary: basePrice, to: `${editor}/price` }] : []),
      ...(one ? [{ id: 'calendar', label: t('open_calendar'), to: businessCalendarLink(slug, { product_id: one.product_id, month: from.slice(0, 7), date: from }).to }] : []),
      ...(editor ? [{ id: 'internal-name', label: t('edit_internal_name'), to: `${editor}/internal-name` }] : []),
      ...(access.manage ? [] : [{ id: 'managers', label: t('only_owners_and_admins_can_change_these_value_1', { value_1: nouns }) }]),
    ],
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

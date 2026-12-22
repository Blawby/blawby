import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { readDashboardMemberResources, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardCalendarNight } from '~/server/utils/dashboard-bookings'
import { organizationEventContext } from '~/server/utils/organization-events'
import { readRequiredBody, jsonResponse } from '~/server/utils/api-response'
import { prepareStayCalendar, setStayNightsAtHomes, stayAccessFor, stayNightPriceTotal, type StayNight } from '~/server/domain/stays'
import { parseCalendarEditorHomeIds } from '~/shared/home-calendar-viewport'
import { addLocalDays, isValidCalendarDate } from '~/shared/calendar-date'
import { bookedPolicyFor, bookedPolicyTerms, STAY_NIGHT_CANCELLATION_POLICIES } from '~/shared/stay-cancellation'
import { MAX_STAY_NIGHTS, NIGHT_PRICE_CHANGE_PERCENT, STAY_CALENDAR_DAYS, STAY_ENDPOINT_RULES, stayWeekday } from '~/shared/bookings'
import { currencyFractionDigits } from '~/shared/currencies'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { calendarSettingsLink } from '~/shared/calendar-settings'
import { businessCalendarLink } from '~/shared/business-calendar'
import { calendarReservationPath } from '~/shared/messages-contract'
import { formatCalendarDate, formatCalendarRange, localDateAt } from '~/utils/timezone'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { airbnbNotice, connectedAssistants } from '~/server/utils/product-screen-pane'
import { finishCatalogDocument } from '~/server/utils/dashboard-catalog'

const NIGHTS_PATH = '/api/dashboard/stay-homes/nights'
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
/** The selection's summary, then one screen per setting it opens, as Vue's night inspector. */
const CONCERNS = ['summary', 'dates', 'price', 'minimum', 'custom', 'maximum', 'arrival', 'cancellation'] as const
type Concern = (typeof CONCERNS)[number]

/** The most separate date ranges one selection holds. */
const MAX_RANGES = 12
const refuse = (message: string, field?: string): never => { throw new HTTPError({ statusCode: 422, message, data: { code: 'INVALID_STAY_FIELD', ...(field ? { field } : {}) } }) }

/**
 * The date ranges a selection names, each `[from, to)` with `to` the morning after its last night, in order and apart. The query names one range as
 * `from` and `to`, or several as `ranges`, a JSON list of such pairs; together they span no more than the calendar reads at once.
 */
function selectionRanges(query: Record<string, unknown>, locale: string): Array<[string, string]> {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  let ranges: unknown = query.ranges
  if (typeof ranges === 'string' && ranges) {
    try { ranges = JSON.parse(ranges) } catch { refuse(t('choose_a_start_and_end_date_for_each_range'), 'ranges') }
  }
  const list = ranges === undefined || ranges === '' ? [[query.from, query.to]] : ranges
  if (!Array.isArray(list) || !list.length) refuse(t('choose_a_start_and_end_date_for_each_range'), 'ranges')
  if ((list as unknown[]).length > MAX_RANGES) refuse(t('choose_up_to_value_1_date_ranges', { value_1: MAX_RANGES }), 'ranges')
  const pairs = (list as unknown[]).map(pair => {
    const [from, to] = Array.isArray(pair) && pair.length === 2 ? pair as unknown[] : []
    if (!isValidCalendarDate(from) || !isValidCalendarDate(to) || to <= from) return refuse(t('choose_a_start_and_end_date_for_each_range'), 'ranges')
    return [from, to] as [string, string]
  }).sort((a, b) => a[0].localeCompare(b[0]))
  if (pairs.some((pair, index) => index > 0 && pair[0] < pairs[index - 1]![1])) refuse(t('choose_date_ranges_that_do_not_overlap'), 'ranges')
  if ((Date.parse(pairs.at(-1)![1]) - Date.parse(pairs[0]![0])) / 86_400_000 > STAY_CALENDAR_DAYS) refuse(t('choose_dates_within_value_1_days_of_each_other', { value_1: STAY_CALENDAR_DAYS }), 'ranges')
  return pairs
}

/** The nights a selection names, as the form shows and writes them: the homes, its date ranges and the weekdays that narrow them. */
function selection(query: Record<string, unknown>, locale: string) {
  const slug = query.org
  const ids = parseCalendarEditorHomeIds(query.product_ids)
  if (typeof slug !== 'string' || !slug || !ids) throw new HTTPError({ statusCode: 422, message: 'Choose the homes and the nights to edit' })
  const ranges = selectionRanges(query, locale)
  const weekdays = query.weekdays === undefined || query.weekdays === '' ? null : String(query.weekdays).split(',').map(Number)
  if (weekdays && weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw new HTTPError({ statusCode: 422, message: 'Choose weekdays from Sunday to Saturday' })
  const concern = query.concern === undefined || query.concern === '' ? 'summary' : String(query.concern)
  if (!(CONCERNS as readonly string[]).includes(concern)) throw new HTTPError({ statusCode: 404, message: 'Night setting not found' })
  // The calendar the selection was made in, by its own query alone, so the address of each screen keeps the grid beside it as it was.
  const { from: _selection, ranges: _ranges, ...beside } = Object.fromEntries(new URL(typeof query.calendar === 'string' && query.calendar ? query.calendar : '/', 'https://dashboard.local').searchParams)
  const calendar = businessCalendarLink(slug, beside).to
  return { slug, ids, ranges, from: ranges[0]![0], to: ranges.at(-1)![1], weekdays, calendar, concern: concern as Concern, mode: query.mode === 'percent' ? 'percent' as const : 'set' as const }
}

/** Where a selection's screen is: its summary, or the screen of one of its settings, beside the calendar it was made in. */
function selectionPath({ ids, ranges, weekdays, calendar }: Pick<ReturnType<typeof selection>, 'ids' | 'ranges' | 'weekdays' | 'calendar'>, concern?: Concern, extra: Record<string, string> = {}) {
  const [calendarPath, calendarQuery = ''] = calendar.split('?') as [string, string?]
  const dates: Record<string, string> = ranges.length === 1 ? { from: ranges[0]![0], to: ranges[0]![1] } : { ranges: JSON.stringify(ranges) }
  const query = { ...Object.fromEntries(new URLSearchParams(calendarQuery)), product_ids: JSON.stringify(ids), ...dates, ...(weekdays ? { weekdays: weekdays.join(',') } : {}), ...extra }
  return `${calendarPath}/nights${concern ? `/${concern}` : ''}?${new URLSearchParams(query)}`
}

/** The nights of a selection that fall in its ranges and on its weekdays. */
const inSelection = ({ ranges, weekdays }: Pick<ReturnType<typeof selection>, 'ranges' | 'weekdays'>) => (date: string) =>
  ranges.some(([from, to]) => date >= from && date < to) && (!weekdays || weekdays.includes(stayWeekday(date)))

/** The form for editing a selection of nights, as a pane: what changes is chosen, and one request writes every home. `query` is the document's own. */
export function stayNightsPane(event: H3Event, slug: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  let chosen: ReturnType<typeof selection>
  try {
    chosen = selection(query, applicationLocale(event))
  } catch (error) {
    return { slug, statements: [], read: () => Promise.reject(error) }
  }
  const plan = prepareStayCalendar({ from: chosen.from, to: chosen.to, productId: null, productIds: chosen.ids, coverPhotoOnly: true, explainMinimumGaps: chosen.ids.length === 1, stays: false })
  return { slug, statements: [...plan.queries, connectedAssistants(chosen.ids)], read: ({ env, organization, rows }) =>
    stayNightsDocument(event, chosen, plan.read, { env, organization, rows: rows.slice(0, -1) }, rows.at(-1)!.results) }
}

async function stayNightsDocument(event: H3Event, chosenNights: ReturnType<typeof selection>, readCalendar: ReturnType<typeof prepareStayCalendar>['read'],
  { env, organization, rows }: Pick<MemberResources, 'env' | 'organization' | 'rows'>, assistants: unknown[]): Promise<CatalogScreenDocument> {
  const { slug, ids, ranges, from, to, weekdays, calendar: route, concern, mode } = chosenNights
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const calendar = readCalendar(rows, access.manage)
  if (calendar.homes.length !== ids.length || calendar.homes.some(row => !row.can_edit_nights)) {
    throw new HTTPError({ statusCode: 404, message: 'A selected home is not available in this workspace calendar', data: { code: 'PRODUCT_NOT_FOUND' } })
  }
  const picked = inSelection(chosenNights)
  const chosen = calendar.homes.flatMap(row => row.nights.filter(night => picked(night.date)).map(night => dashboardCalendarNight(night, locale)).map(night => ({ home: row.home, night })))
  // A night another home of the unit blocked is this home's to open too; one its reservation holds is not.
  const siblingBooked = (night: Pick<StayNight, 'sibling_closure'>) => night.sibling_closure?.code === 'booked'
  const locked = (night: Pick<StayNight, 'booking_id' | 'sibling_closure' | 'connected_calendar'>) => Boolean(night.booking_id || siblingBooked(night) || night.connected_calendar)
  const free = chosen.filter(entry => !locked(entry.night))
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
  const days = weekdays ?? WEEKDAYS.map((_, index) => index)
  // Each range's `to` is the exclusive end: its last night is the day before it.
  const date_chip = ranges.map(([start, end]) => formatCalendarRange(start, addLocalDays(end, -1), locale)).join(', ')
  const lead = [one ? one.internal_name : `${ids.length} ${t('homes_cd6688')}`, count(chosen.length),
    // With every night booked the summary's own row says so; the lead does not say it again.
    ...(free.length && chosen.length > free.length ? [chosen.some(entry => siblingBooked(entry.night) || entry.night.connected_calendar) ? `${t('unavailable')}: ${count(chosen.length - free.length)}` : platformText(locale, 'cms_metadata.stay.count_booked_night_is_left_out_count_booked_nights_are_left_out', { count: chosen.length - free.length })] : []),
    ...(weekdays ? [days.map(day => platformText(locale, `cms.${WEEKDAYS[day]}`)).join(', ')] : [])].join(' · ')
  // Every screen writes the selection in one request; the nights booked when it opened are left out of it.
  const write = `${NIGHTS_PATH}?${new URLSearchParams({ org: slug })}`
  const base = { product_ids: ids, ranges,
    booked: Object.fromEntries(calendar.homes.map(row => [row.home.product_id, row.nights.filter(night => locked(night) && picked(night.date)).map(night => night.date)])) }
  const request = (label: string, body: Record<string, unknown>, confirm?: { title: string; detail: string; confirm_label: string; cancel_label: string }) =>
    ({ kind: 'request' as const, label, requests: [{ path: write, method: 'POST' as const, body: { ...base, ...(weekdays ? { weekdays } : {}), ...body } }], ...(confirm ? { confirm } : {}) })
  const summary = selectionPath(chosenNights)
  const screen = (name: Concern, extra: Record<string, string> = {}) => selectionPath(chosenNights, name, extra)
  const editable = access.manage && free.length > 0
  if (concern !== 'summary' && concern !== 'dates' && !editable || (concern === 'price' && !prices)) throw new HTTPError({ statusCode: 403, message: t('only_owners_and_admins_can_change_these_value_1', { value_1: nouns }) })
  const gap = one ? chosen[0]?.night.minimum_gap : undefined
  const issues = [
    ...(channel.length ? [{ group: 'channel', title: t('airbnb'), detail: channel.join(' ') }] : []),
    ...(gap && from >= gap.from && to <= gap.to ? [{ group: 'availability', title: t('minimum_nights'), detail: gap.detail }] : []),
  ]
  const airbnb_notice = airbnbNotice(locale, JSON.stringify(ids), organization.id, assistants)
  const page = { airbnb_notice: airbnb_notice && { ...airbnb_notice, date_cancellation_policy_label: t('selected_dates_cancellation_policy'), date_cancellation_policy_prompt: t('finish_date_policy_on_airbnb_prompt') }, presentation: dashboardPresentation, lead, date_chip, ...(issues.length ? { issues } : {}), save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true as const }
  // A setting's screen saves the selection's nights and returns to its summary.
  const form = (title: string, fields: CatalogField[], rows: CatalogScreenDocument['rows'] = [], extra: Partial<CatalogScreenDocument> = {}) => finishCatalogDocument(event, {
    ...page, title, fields: [...fields, { key: 'weekdays', label: t('apply_to_weekdays'), kind: 'tags', value: '', values: weekdays?.map(String) ?? [], optional: true, empty_as_null: true as const,
      hint: t('the_change_applies_only_to_the_chosen_weekdays_within_these_dates'), choices: WEEKDAYS.map((name, index) => ({ value: String(index), label: platformText(locale, `cms.${name}`) })) }],
    rows, back_to: summary, ...extra, commit: { kind: 'submit_request', path: write, method: 'POST', return_to: summary, base },
  } satisfies CatalogScreenDocument)

  // The dates of the selection as separate ranges, each a start and an end night; saving opens the selection those ranges name.
  if (concern === 'dates') return finishCatalogDocument(event, {
    ...page, lead: one ? one.internal_name : `${ids.length} ${t('homes_cd6688')}`, date_chip: undefined,
    title: t('select_nights_by_dates'), rows: [], back_to: summary, require_valid_save: true, save_label: t('edit_selected_nights'),
    fields: [{ key: 'ranges', label: t('dates'), hide_label: true, kind: 'records', today: localDateAt(new Date(), calendar.homes[0]!.home.timezone),
      value: JSON.stringify(ranges.map(([start, end]) => ({ start, end: end === addLocalDays(start, 1) ? '' : addLocalDays(end, -1) }))),
      records: { columns: [{ key: 'start', label: t('start_night'), kind: 'date' }, { key: 'end', label: t('end_night_optional'), kind: 'date', optional: true, not_before: 'start' }],
        as_arrays: true, min_rows: 1, item_label: t('dates_value_1'), remove_label: t('remove_value_1'), add_label: t('add_dates') } }],
    commit: { kind: 'submit_request', path: `${NIGHTS_PATH}/dates?${new URLSearchParams({ org: slug })}`, method: 'POST', return_key: 'to',
      base: { product_ids: ids, calendar: route, ...(weekdays ? { weekdays } : {}) } },
  } satisfies CatalogScreenDocument)

  // Disjoint dates, booked nights and other homes start a separate price calculation.
  const priceRanges: Array<{ home: (typeof free)[number]['home']; nights: Array<(typeof free)[number]['night']> }> = []
  if (concern === 'price' && prices) for (const { home, night } of free) {
    const previous = priceRanges.at(-1)
    if (previous?.home === home && addLocalDays(previous.nights.at(-1)!.date, 1) === night.date) previous.nights.push(night)
    else priceRanges.push({ home, nights: [night] })
  }
  const totals = priceRanges.map(({ home, nights }) => stayNightPriceTotal(home, nights))
  const guestTotal = totals.length && totals.every(total => total !== null) ? totals.reduce<number>((sum, total) => sum + total!, 0) : null
  const guestTotalLabel = guestTotal === null ? undefined : t('current_guest_total_before_taxes', { amount: formatMinorAmount(guestTotal, currency, locale, 'omit_whole_fraction') })
  if (concern === 'price') return form(t('nightly_price_for_selected_dates'), mode === 'set'
    ? [{ key: 'price_minor', label: t('nightly_price'), kind: 'money', suffix: currency, minor_digits: digits, min: 0,
      figure: { money: { currency, locale }, ...(editor && { help: { label: t('pricing'), to: `${editor}/price` } }) },
      value: typeof price === 'number' ? minorAmountToMajor(price, currency) : '', placeholder: price === undefined ? t('mixed_prices') : t('use_listing_price'), note: basePrice,
      hint: [guestTotalLabel, t('existing_bookings_keep_the_price_they_were_booked_at')].filter(Boolean).join('\n') }]
    : [{ key: 'price_change_percent', label: t('adjust_by_percentage'), kind: 'number', value: '', min: -NIGHT_PRICE_CHANGE_PERCENT, max: NIGHT_PRICE_CHANGE_PERCENT, placeholder: '0',
      suffix: '%', hint: guestTotalLabel, figure: { range: { min: -NIGHT_PRICE_CHANGE_PERCENT, max: NIGHT_PRICE_CHANGE_PERCENT, step: 1, initial: 0 } },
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

  const policies = new Set(free.map(({ home, night }) => bookedPolicyFor(1, home, night.cancellation_policy)))
  const policy = policies.size === 1 ? [...policies][0]! : undefined
  const policyLabel = policy === undefined ? t('mixed') : policy === null ? t('not_set') : bookedPolicyTerms(policy, 'host', locale).label
  const policyTitle = t('cancellation_policy')
  if (concern === 'cancellation') {
    if (!prices) throw new HTTPError({ statusCode: 403, message: t('only_owners_and_admins_can_change_these_value_1', { value_1: nouns }) })
    const custom = screen('custom')
    const reset = t('reset_to_default')
    return finishCatalogDocument(event, {
      ...page, title: policyTitle, lead: t('selected_dates_cancellation_policy_lead'), back_to: custom, rows: [], require_valid_save: true,
      fields: [{ key: 'cancellation_policy', label: policyTitle, kind: 'radio', value: policy && policy !== 'strict' ? policy : '', choice_layout: 'cards',
        selected_features_only: true, choices: STAY_NIGHT_CANCELLATION_POLICIES.map(value => {
          const { label, terms } = bookedPolicyTerms(value, 'host', locale)
          return { value, label, features: [...terms] }
        }) }],
      footer_action: { id: 'reset-policy', label: reset, action: { ...request(reset, { cancellation_policy: null }), return_to: custom } },
      commit: { kind: 'submit_request', path: write, method: 'POST', return_to: custom, base: { ...base, ...(weekdays ? { weekdays } : {}) } },
    } satisfies CatalogScreenDocument)
  }

  const maximum = same(night => night.max_stay)
  if (concern === 'maximum') return form(t('maximum_nights'), [{ key: 'max_stay', label: t('maximum_nights'), kind: 'number', value: maximum == null ? '' : String(maximum), optional: true, min: 1, max: MAX_STAY_NIGHTS,
    placeholder: maximum === undefined ? t('mixed_settings') : t('use_default'), suffix: nouns, figure: { step: 1 }, note: t('clear_this_override_to_remove_the_night_s_maximum') }])

  if (concern === 'arrival') {
    const title = t('check_in_and_checkout')
    const fields: CatalogField[] = []
    const rows: CatalogScreenDocument['rows'] = []
    const endpoints = [
      ['closed_to_arrival', 'allow_check_in', 'restricted_checkin'],
      ['closed_to_departure', 'allow_checkout', 'restricted_checkout'],
    ] as const
    for (const [flag, label, restriction] of endpoints) {
      const isRestricted = ({ home, night }: typeof free[number]) =>
        calendar.weekdayRules.get(home.product_id)![STAY_ENDPOINT_RULES[flag]].includes(stayWeekday(night.date))
      const weekly = free.filter(isRestricted)
      const open = free.filter(entry => !isRestricted(entry))
      if (open.length) {
        fields.push({ ...keep(flag, t(label), [['open', t('allowed'), { [flag]: false }], ['block', t('not_allowed'), { [flag]: true }]]),
          ...(weekly.length || new Set(open.map(({ night }) => night[flag])).size > 1 ? { hint: t('mixed') } : {}) })
      }
      for (const [productId, affected] of Map.groupBy(weekly, ({ home }) => home.product_id)) {
        const { home } = affected[0]!
        const weekdays = [...new Map(affected.map(({ night }) => [stayWeekday(night.date), formatCalendarDate(night.date, locale, { weekday: 'short' })])).values()]
        rows.push({
          id: `${flag}:${productId}`, label: t(restriction),
          summary: [t('not_allowed_weekly_rule'), !one ? home.internal_name : null, new Intl.ListFormat(locale).format(weekdays)].filter(Boolean).join(' · '),
          ...(prices ? calendarSettingsLink(slug, { product_id: productId, category: 'availability' }, '/stay/restricted-check-in-checkout') : {}),
        })
      }
    }
    const intro = rows.length ? { rows } : undefined
    return fields.length ? form(title, fields, [], { intro, allow_unchanged: false })
      : finishCatalogDocument(event, { ...page, title, intro, rows: [], fields, back_to: summary })
  }

  if (concern === 'custom') {
    return finishCatalogDocument(event, { ...page, title: t('custom_settings'), fields: [], back_to: summary, compact_sheet: true, done_label: t('done'), rows: [
      ...(free.length ? [{ id: 'minimum', label: t('minimum_nights'), value: minimumLabel, to: screen('minimum') }] : []),
      { id: 'maximum', label: t('maximum_nights'), value: maximum === undefined ? t('mixed') : maximum === null ? t('not_set') : count(maximum), to: screen('maximum') },
      { id: 'arrival', label: t('check_in_and_checkout'), to: screen('arrival') },
      { id: 'cancellation', label: policyTitle, value: policyLabel, ...(prices ? { to: screen('cancellation') } : {}) },
      ...(prices ? [{ id: 'reset', label: t('reset_all_night_settings'), action: request(t('reset_all_night_settings'), { reset: true }, { title: t('reset_all_night_settings'),
        detail: t('reset_value_1_remove_the_selected_nights_custom_prices_closures_and_stay', { value_1: nouns }), confirm_label: t('reset_all_night_settings'), cancel_label: t('cancel') }) }] : []),
    ] } satisfies CatalogScreenDocument)
  }

  // The summary holds only what acts on the selected nights: whether they are open, their price, their custom settings and a stay on them.
  // The home's default price and name are the listing's (Calendar settings · Pricing, the listing editor), and its calendar is the one beside this sheet.
  const closed = same(night => night.closed)
  // Free nights that are all open or all blocked, and the viewer's to change, are a switch beside their price; any other selection says its state in a row.
  const switchable = free.length > 0 && closed !== undefined && access.manage
  const availability = switchable ? [] : !free.length ? [{ id: 'availability', label: chosen.some(entry => siblingBooked(entry.night) || entry.night.connected_calendar) ? t('unavailable') : chosen.length ? platformText(locale, 'cms_metadata.stay.count_booked_night_is_left_out_count_booked_nights_are_left_out', { count: chosen.length })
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
      : [{ id: 'availability', label: t('availability'), value: t(closed ? 'blocked' : 'available') }]
  return finishCatalogDocument(event, {
    ...page, title: t('selected_nights'), fields: [], back_to: route, compact_sheet: true, done_label: t('done'), date_chip_to: screen('dates'),
    read_ahead: free.length && editable ? [...(prices ? [screen('price')] : []), screen('minimum')] : [],
    // A price and a minimum describe free nights: a selection of booked nights alone has neither.
    cards: free.length ? [
      ...(switchable ? [{ id: 'availability', label: t('availability'), value: t(closed ? 'blocked' : 'available'), checked: !closed, card_style: 'tile' as const,
        action: request(closed ? t('open_selected_value_1', { value_1: nouns }) : t('block_value_1', { value_1: nouns }), { closed: !closed }) }] : []),
      { id: 'night-price', label: t('nightly_price'), value: priceLabel, card_style: 'tile' as const, ...(prices && editable ? { to: screen('price') } : {}) },
    ] : [],
    rows: [
      ...availability,
      ...(editable ? [{ id: 'custom', label: t('custom_settings'), value: policyLabel, to: screen('custom') }] : []),
      ...[...new Set(chosen.flatMap(({ night }) => night.connected_calendar ? [night.connected_calendar.name] : []))].map((name, index) => ({
        id: `connected-calendar:${index}`, label: name ? t('blocked_by_connected_calendar', { value_1: name }) : t('blocked_by_a_connected_calendar'),
        summary: t('change_nights_on_connected_calendar'),
      })),
      ...chosen.filter(entry => entry.night.sibling_closure && !entry.night.connected_calendar).map(({ home, night }) => ({
        id: `sibling-${home.product_id}-${night.date}`, label: t(night.sibling_closure!.internal_name ? (night.sibling_closure!.code === 'booked' ? 'booked_on_home' : 'blocked_on_home') : (night.sibling_closure!.code === 'booked' ? 'booked_on_unit' : 'blocked_on_unit'), { home: night.sibling_closure!.internal_name ?? '' }),
        summary: t(night.sibling_closure!.code === 'booked' ? 'same_unit_change_at_source' : 'same_unit_open_opens_unit'),
        ...night.sibling_closure!.product_id ? { to: night.sibling_closure!.booking_id ? calendarReservationPath(slug, night.sibling_closure!.booking_id) : `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(night.sibling_closure!.product_id)}` } : {},
      })),
      ...[...new Set(chosen.flatMap(entry => entry.night.booking_id ? [entry.night.booking_id] : []))].map(id => ({ id: `stay:${id}`, label: t('view_stay'), to: calendarReservationPath(slug, id) })),
      ...(one && editable && ranges.length === 1 ? [{ id: 'add-stay', label: t('add_stay'), icon: 'i-lucide-plus', to: `/dashboard/${encodeURIComponent(slug)}/calendar/stays/new?${new URLSearchParams({ product_id: one.product_id, check_in_date: from, check_out_date: to })}` }] : []),
      ...(access.manage ? [] : [{ id: 'managers', label: t('only_owners_and_admins_can_change_these_value_1', { value_1: nouns }) }]),
    ],
  } satisfies CatalogScreenDocument)
}

/** One write for the selection: every home's nights commit together, or none do. */
export async function writeStayNights(event: H3Event) {
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const chosen = selection({ ...getQuery(event), ...body, product_ids: JSON.stringify(body.product_ids), weekdays: Array.isArray(body.weekdays) && body.weekdays.length ? body.weekdays.join(',') : undefined }, applicationLocale(event))
  const { env, db, organization, session } = await readDashboardMemberResources(event)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  access.audit = organizationEventContext(event, 'dashboard', session.user.id, session.session)
  const { product_ids: _ids, from: _from, to: _to, ranges: _ranges, weekdays: _weekdays, booked, ...patch } = body
  const bookedAtOpen = typeof booked === 'object' && booked !== null && !Array.isArray(booked) ? booked as Record<string, unknown> : {}
  const picked = inSelection(chosen)
  // Each home writes each range it has a free night in: a range whose every selected night was booked when the form opened has nothing to write.
  const inputs = chosen.ids.flatMap(product_id => {
    const excluded = Array.isArray(bookedAtOpen[product_id]) ? bookedAtOpen[product_id] as string[] : []
    return chosen.ranges.flatMap(([from, to]) => {
      const nights = Array.from({ length: (Date.parse(to) - Date.parse(from)) / 86_400_000 }, (_, offset) => addLocalDays(from, offset))
      return nights.some(day => picked(day) && !excluded.includes(day))
        ? [{ ...patch, product_id, from, to, ...(chosen.weekdays ? { weekdays: chosen.weekdays } : {}), ...(excluded.length ? { exclude_dates: excluded } : {}) }] : []
    })
  })
  if (!inputs.length) throw new HTTPError({ statusCode: 422, message: 'Every selected night is booked', data: { code: 'NO_EDITABLE_NIGHTS' } })
  const results = await setStayNightsAtHomes(db, env, access, inputs, { requireUnbooked: true, requireCurrentOrFuture: true, respectWeeklyRules: true })
  return jsonResponse({ airbnb_unsynced: results.flatMap(result => result.airbnb_unsynced), homes: results.map(result => ({ product_id: result.home.product_id, channel_push: result.channel_push })) })
}

/** The selection a host's date ranges name: each range is its start and end night, and the response names the summary of those nights. */
export async function selectStayNightDates(event: H3Event) {
  const body = await readRequiredBody<Record<string, unknown>>(event)
  const locale = applicationLocale(event)
  // Only a member of the business chooses its nights.
  await readDashboardMemberResources(event)
  const ranges = Array.isArray(body.ranges) ? body.ranges.map(pair => {
    if (!Array.isArray(pair) || pair.length !== 2) return pair
    const [start, end] = pair
    const last = end === null ? start : end
    return isValidCalendarDate(last) ? [start, addLocalDays(last, 1)] : pair
  }) : body.ranges
  const chosen = selection({ ...getQuery(event), product_ids: JSON.stringify(body.product_ids), calendar: body.calendar, ranges,
    weekdays: Array.isArray(body.weekdays) && body.weekdays.length ? body.weekdays.join(',') : undefined }, locale)
  return jsonResponse({ to: selectionPath(chosen) })
}

import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { readDashboardMemberResources, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardCalendarNight } from '~/server/utils/dashboard-bookings'
import { organizationEventContext } from '~/server/utils/organization-events'
import { readRequiredBody, jsonResponse } from '~/server/utils/api-response'
import { prepareStayCalendar, seasonalRulesFrom, seasonalRulesQuery, setStayNightsAtHomes, stayAccessFor, stayNightPriceTotal, type StayNight } from '~/server/domain/stays'
import { parseCalendarEditorHomeIds, businessCalendarLink } from '~/shared/business-calendar'
import { addLocalDays, isValidCalendarDate } from '~/shared/calendar-date'
import { bookedPolicyFor, bookedPolicyTerms, STAY_NIGHT_CANCELLATION_POLICIES } from '~/shared/stay-cancellation'
import { stayAvailabilityWindowLabel } from '~/shared/lodging-booking'
import { MAX_STAY_NIGHTS, NIGHT_PRICE_CHANGE_PERCENT, STAY_CALENDAR_DAYS, STAY_ENDPOINT_RULES, stayPricingDiscount, stayWeekday } from '~/shared/bookings'
import { currencyFractionDigits } from '~/shared/currencies'
import { changeNightPrice, formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
import { calendarSettingsLink } from '~/shared/calendar-settings'
import { calendarReservationPath } from '~/shared/messages-contract'
import { formatCalendarDate, formatCalendarRange, localDateAt } from '~/utils/timezone'
import { opensSeasonalRules } from '~/server/utils/app-version'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { resolveDashboardRoute } from '~/shared/dashboard-route'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogScreenDocument } from '~/shared/catalog-screen'
import { seasonalRuleSummary } from '~/server/utils/seasonal-rules-screen'
import { airbnbNotice, connectedAssistants } from '~/server/utils/product-screen-pane'
import { finishCatalogDocument } from '~/server/utils/catalog-document'

const NIGHTS_PATH = '/api/dashboard/stay-homes/nights'
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
/** The selection's summary, then one screen per setting it opens, as Vue's night inspector. */
const CONCERNS = ['summary', 'dates', 'price', 'minimum', 'custom', 'maximum', 'arrival', 'cancellation', 'seasonal'] as const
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
  let locale: string
  try {
    locale = applicationLocale(event)
    chosen = selection(query, locale)
  } catch (error) {
    return { slug, statements: [], read: () => Promise.reject(error) }
  }
  const plan = prepareStayCalendar({ from: chosen.from, to: chosen.to, productId: null, productIds: chosen.ids, explainMinimumGaps: chosen.ids.length === 1, stays: false })
  return { slug, statements: [...plan.queries, connectedAssistants(chosen.ids), seasonalRulesQuery({ query: BATCH_VIEWER.organization, params: [] })], read: ({ env, organization, rows }) =>
    stayNightsDocument(event, locale, chosen, plan.read, { env, organization, rows: rows.slice(0, plan.queries.length) }, rows[plan.queries.length]!.results, seasonalRulesFrom(rows[plan.queries.length + 1])) }
}

async function stayNightsDocument(event: H3Event, locale: string, chosenNights: ReturnType<typeof selection>, readCalendar: ReturnType<typeof prepareStayCalendar<false>>['read'],
  { env, organization, rows }: Pick<MemberResources, 'env' | 'organization' | 'rows'>, assistants: unknown[], rules: ReturnType<typeof seasonalRulesFrom>): Promise<CatalogScreenDocument> {
  const { slug, ids, ranges, from, to, weekdays, calendar: route, concern, mode } = chosenNights
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const calendar = readCalendar(rows, access.manage)
  if (calendar.homes.length !== ids.length || calendar.homes.some(row => !row.can_edit_nights)) {
    throw new HTTPError({ statusCode: 404, message: 'A selected home is not available in this workspace calendar', data: { code: 'PRODUCT_NOT_FOUND' } })
  }
  const picked = inSelection(chosenNights)
  const chosen = calendar.homes.flatMap(({ home, nights }) => nights.filter(night => picked(night.date)).map(night => ({ home, night: dashboardCalendarNight(night, locale) })))
  // A night another home of the unit blocked is this home's to open too; one its reservation holds is not.
  const siblingBooked = (night: Pick<StayNight, 'sibling_closure'>) => night.sibling_closure?.code === 'booked'
  const locked = (night: Pick<StayNight, 'booking_id' | 'sibling_closure'>) => Boolean(night.booking_id || siblingBooked(night))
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
  const same = <T>(pick: (night: (typeof free)[number]['night'], home: (typeof free)[number]['home']) => T, among = free): T | undefined => {
    const first = among[0]
    if (!first) return undefined
    const value = pick(first.night, first.home)
    return among.every(({ night, home }, index) => index === 0 || pick(night, home) === value) ? value : undefined
  }
  const price = same(night => night.price_minor)
  const digits = currencyFractionDigits(currency)
  const priceText = (minor: number | null | undefined) => minor === undefined ? t('mixed_prices') : minor === null ? t('no_price_set') : formatMinorAmount(minor, currency, locale, 'omit_whole_fraction')
  const nightMinimum = same(night => night.min_stay_arrival)
  const minimumLabel = nightMinimum === undefined ? t('mixed') : count(nightMinimum)
  // Each range's `to` is the exclusive end: its last night is the day before it.
  const now = new Date()
  const timezone = calendar.homes[0]!.home.timezone
  const today = localDateAt(now, timezone)
  const dates = ranges.map(([start, end]) => formatCalendarRange(start, addLocalDays(end, -1), locale, today)).join(', ')
  const homes = one ? one.internal_name : `${ids.length} ${t('homes_cd6688')}`
  // Every screen writes the selection in one request; the nights booked when it opened are left out of it.
  const write = `${NIGHTS_PATH}?${new URLSearchParams({ org: slug })}`
  const base = { product_ids: ids, ranges,
    booked: Object.fromEntries(calendar.homes.map(row => [row.home.product_id, row.nights.filter(night => locked(night) && picked(night.date)).map(night => night.date)])) }
  const request = (label: string, body: Record<string, unknown>, confirm?: { title: string; detail: string; confirm_label: string; cancel_label: string }) =>
    ({ kind: 'request' as const, label, requests: [{ path: write, method: 'POST' as const, body: { ...base, ...(weekdays ? { weekdays } : {}), ...body } }], ...(confirm ? { confirm } : {}) })
  const summary = selectionPath(chosenNights)
  const screen = (name: Concern, extra: Record<string, string> = {}) => selectionPath(chosenNights, name, extra)
  const editable = access.manage && free.length > 0
  if (concern !== 'summary' && concern !== 'dates' && !editable || ((concern === 'price' || concern === 'seasonal') && !prices)) throw new HTTPError({ statusCode: 403, message: t('only_owners_and_admins_can_change_these_value_1', { value_1: nouns }) })
  const gap = one ? chosen[0]?.night.minimum_gap : undefined
  const issues = [
    ...(channel.length ? [{ group: 'channel', title: t('airbnb'), detail: channel.join(' ') }] : []),
    ...(gap && from >= gap.from && to <= gap.to ? [{ group: 'availability', title: t('minimum_nights'), detail: gap.detail }] : []),
  ]
  const airbnb_notice = airbnbNotice(locale, JSON.stringify(ids), organization.id, assistants)
  const page = { airbnb_notice: airbnb_notice && { ...airbnb_notice, date_cancellation_policy_label: t('selected_dates_cancellation_policy'), date_cancellation_policy_prompt: t('finish_date_policy_on_airbnb_prompt') }, presentation: dashboardPresentation, lead: dates, ...(issues.length ? { issues } : {}), save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true as const }
  // A price or stay rule set on the nights themselves takes them out of the season they are in.
  const left = rules.filter(rule => free.some(({ night }) => night.seasonal_rule_id === rule.id)).map(rule => rule.name)
  const leaving = left.length ? [{ id: 'leaves-season', label: t('seasonal_rule'), icon: 'i-lucide-snowflake', symbol: 'snowflake', summary: t('nights_leave_season_value_1', { value_1: new Intl.ListFormat(locale).format(left) }) }] : []
  // A setting's screen saves the selection's nights and returns to its summary.
  const form = (title: string, fields: CatalogField[], rows: CatalogScreenDocument['rows'] = [], extra: Partial<CatalogScreenDocument> = {}) => finishCatalogDocument(event, {
    ...page, title, fields: [...fields, { key: 'weekdays', label: t('apply_to_weekdays'), kind: 'tags', value: '', values: weekdays?.map(String) ?? [], optional: true, empty_as_null: true as const,
      choices: WEEKDAYS.map((name, index) => ({ value: String(index), label: platformText(locale, `cms.${name}`) })) }],
    rows, back_to: summary, ...extra, ...(leaving.length ? { intro: { rows: [...leaving, ...extra.intro?.rows ?? []] } } : {}), commit: { kind: 'submit_request', path: write, method: 'POST', return_to: summary, base },
  } satisfies CatalogScreenDocument)

  // The dates of the selection as separate ranges, each a start and an end night; saving opens the selection those ranges name.
  if (concern === 'dates') return finishCatalogDocument(event, {
    ...page, lead: homes, title: t('select_nights_by_dates'), rows: [], back_to: summary, require_valid_save: true, save_label: t('edit_selected_nights'),
    fields: [{ key: 'ranges', label: t('dates'), hide_label: true, kind: 'records', today,
      value: JSON.stringify(ranges.map(([start, end]) => ({ start, end: end === addLocalDays(start, 1) ? '' : addLocalDays(end, -1) }))),
      records: { columns: [{ key: 'start', label: t('start_night'), kind: 'date' }, { key: 'end', label: t('end_night_optional'), kind: 'date', optional: true, not_before: 'start' }],
        as_arrays: true, min_rows: 1, item_label: t('dates_value_1'), remove_label: t('remove_value_1'), add_label: t('add_dates') } }],
    commit: { kind: 'submit_request', path: `${NIGHTS_PATH}/dates?${new URLSearchParams({ org: slug })}`, method: 'POST', return_key: 'to',
      base: { product_ids: ids, calendar: route, ...(weekdays ? { weekdays } : {}) } },
  } satisfies CatalogScreenDocument)

  const priceForm = (mode: 'set' | 'percent') => {
    // Disjoint dates, booked nights and other homes start a separate price calculation.
    const priceRanges: Array<{ home: (typeof free)[number]['home']; nights: Array<(typeof free)[number]['night']> }> = []
    for (const { home, night } of free) {
      const previous = priceRanges.at(-1)
      if (previous?.home === home && addLocalDays(previous.nights.at(-1)!.date, 1) === night.date) previous.nights.push(night)
      else priceRanges.push({ home, nights: [night] })
    }
    const totals = priceRanges.map(({ home, nights }) => stayNightPriceTotal(home, nights))
    const guestTotal = totals.length && totals.every(total => total !== null) ? totals.reduce<number>((sum, total) => sum + total!, 0) : null
    const guestTotalLabel = guestTotal === null ? undefined : t('current_guest_total_before_taxes', { amount: formatMinorAmount(guestTotal, currency, locale, 'omit_whole_fraction') })
    return form(t('nightly_price_for_selected_dates'), mode === 'set'
      ? [{ key: 'price_minor', label: t('nightly_price'), kind: 'money', suffix: currency, minor_digits: digits, min: 0,
        figure: { money: { currency, locale }, ...(editor && { help: { label: t('pricing'), to: `${editor}/price` } }) },
        value: typeof price === 'number' ? minorAmountToMajor(price, currency) : '', placeholder: price === undefined ? t('mixed_prices') : t('use_listing_price'), note: basePrice, hint: guestTotalLabel }]
      : [{ key: 'price_change_percent', label: t('adjust_by_percentage'), kind: 'number', value: '', min: -NIGHT_PRICE_CHANGE_PERCENT, max: NIGHT_PRICE_CHANGE_PERCENT, placeholder: '0',
        suffix: '%', hint: guestTotalLabel, figure: { range: { min: -NIGHT_PRICE_CHANGE_PERCENT, max: NIGHT_PRICE_CHANGE_PERCENT, step: 1, initial: 0 } } }],
    [{ id: 'restore', label: t('restore_listing_price'), action: request(t('restore_listing_price'), { price_minor: null }) }],
    { filters: [{ value: 'set', label: t('set_price'), to: screen('price') }, { value: 'percent', label: t('adjust_by_percentage'), to: screen('price', { mode: 'percent' }) }],
      filter_label: t('price_change'), active_filter: mode, filter_style: 'segmented' })
  }
  const minimumForm = () => form(t('minimum_nights'), [{ key: 'min_stay_arrival', label: t('minimum_nights_on_arrival'), kind: 'number', value: nightMinimum === undefined ? '' : String(nightMinimum), optional: true, min: 1, max: MAX_STAY_NIGHTS,
    placeholder: nightMinimum === undefined ? t('mixed_settings') : t('use_home_default'), hint: minimumLabel, suffix: nouns, figure: { step: 1 },
    presets: [{ label: t('1_night'), value: '1' }, { label: t('3_nights'), value: '3' }, { label: t('1_week'), value: '7' },
      { label: minimum === undefined ? t('home_default') : t('home_default_value_1', { value_1: minimum }), value: '' }] }])

  if (concern === 'price') return priceForm(mode)
  if (concern === 'minimum') return minimumForm()

  const selectedPolicy = () => same((night, home) => bookedPolicyFor(1, home, night.cancellation_policy))
  if (concern === 'cancellation') {
    if (!prices) throw new HTTPError({ statusCode: 403, message: t('only_owners_and_admins_can_change_these_value_1', { value_1: nouns }) })
    const policy = selectedPolicy()
    const policyTitle = t('cancellation_policy')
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

  if (concern === 'maximum') {
    const maximum = same(night => night.max_stay)
    return form(t('maximum_nights'), [{ key: 'max_stay', label: t('maximum_nights'), kind: 'number', value: maximum == null ? '' : String(maximum), optional: true, min: 1, max: MAX_STAY_NIGHTS,
      placeholder: maximum === undefined ? t('mixed_settings') : t('use_default'), suffix: nouns, figure: { step: 1 } }])
  }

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

  const season = same(night => night.seasonal_rule_id ?? null, chosen)
  // Every chosen night takes the season, booked ones too: one a guest cancels goes back on sale at the season's price.
  if (concern === 'seasonal') {
    const { booked: _booked, ...every } = base
    const add = { id: 'add', label: t('add_seasonal_rule'), icon: 'i-lucide-plus', ...calendarSettingsLink(slug, {}, '/seasonal-rules/new') }
    return finishCatalogDocument(event, {
      ...page, title: t('seasonal_rule'), lead: t(rules.length ? 'seasonal_rule_replaces' : 'seasonal_rules_lead'), back_to: screen('custom'), rows: opensSeasonalRules(event) ? [add] : [], require_valid_save: true, allow_unchanged: false,
      fields: rules.length ? [{ key: 'seasonal_rule_id', label: t('seasonal_rule'), hide_label: true, kind: 'radio', choice_layout: 'cards', value: season === undefined ? '' : season ?? 'none',
        choices: [...rules.map(rule => ({ value: rule.id, label: rule.name, description: seasonalRuleSummary(rule, locale), body: { seasonal_rule_id: rule.id } })),
          { value: 'none', label: t('no_seasonal_rule'), body: { seasonal_rule_id: null } }] }] : [],
      ...rules.length ? { commit: { kind: 'submit_request' as const, path: write, method: 'POST' as const, return_to: screen('custom'), base: { ...every, ...(weekdays ? { weekdays } : {}) } } } : {},
    } satisfies CatalogScreenDocument)
  }

  if (concern === 'custom') {
    const maximum = same(night => night.max_stay)
    const policy = selectedPolicy()
    const policyLabel = policy === undefined ? t('mixed') : policy === null ? t('not_set') : bookedPolicyTerms(policy, 'host', locale).label
    return finishCatalogDocument(event, { ...page, title: t('custom_settings'), lead: undefined, fields: [], back_to: summary, compact_sheet: true, done_label: t('done'), rows: [
      ...(prices && (rules.length || opensSeasonalRules(event)) ? [{ id: 'seasonal', label: t('seasonal_rule'), value: season === undefined ? t('mixed') : rules.find(rule => rule.id === season)?.name ?? t('not_set'), to: screen('seasonal') }] : []),
      ...(free.length ? [{ id: 'minimum', label: t('minimum_nights'), value: minimumLabel, to: screen('minimum') }] : []),
      { id: 'maximum', label: t('maximum_nights'), value: maximum === undefined ? t('mixed') : maximum === null ? t('not_set') : count(maximum), to: screen('maximum') },
      { id: 'arrival', label: t('check_in_and_checkout'), to: screen('arrival') },
      { id: 'cancellation', label: t('cancellation_policy'), value: policyLabel, ...(prices ? { to: screen('cancellation') } : {}) },
      ...(prices ? [{ id: 'reset', label: t('reset_all_night_settings'), action: request(t('reset_all_night_settings'), { reset: true }, { title: t('reset_all_night_settings'),
        detail: t('reset_value_1_remove_the_selected_nights_custom_prices_closures_and_stay', { value_1: nouns }), confirm_label: t('reset_all_night_settings'), cancel_label: t('cancel') }) }] : []),
    ] } satisfies CatalogScreenDocument)
  }

  // The summary holds only what acts on the selected nights: whether they are open, their price, their custom settings and a stay on them.
  // The home's default price and name are the listing's (Calendar settings · Pricing, the listing editor), and its calendar is the one beside this sheet.
  const closed = same(night => night.closed)
  // Free nights are open (✓) or unavailable (✕), or some of each; booked nights alone, and nights outside the booking window, have nothing to choose.
  const open = same(night => night.available)
  const outsideWindow = free.some(({ night }) => !night.closed && !night.available)
  const setClosed = (next: boolean) => {
    const label = t(next ? 'block_all_value_1' : 'open_all_value_1', { value_1: nouns })
    return closed !== undefined ? request(t(next ? 'block_value_1' : 'open_selected_value_1', { value_1: nouns }), { closed: next })
      : request(label, { closed: next }, { title: t('mixed_availability'), detail: platformText(locale, `cms_semantics.${next ? 'block' : 'open'}_selected_dates`, { count: free.length }),
        confirm_label: label, cancel_label: t(next ? 'keep_dates_open' : 'keep_dates_blocked') })
  }
  const availability: CatalogScreenDocument['rows'][number] = free.length ? { id: 'availability', label: t(open === undefined ? 'mixed_availability' : open ? 'available' : 'unavailable'), ...(open && { status: 'success' as const }),
    ...(access.manage && !outsideWindow ? { segments: [{ id: 'off', label: t('unavailable'), ...(closed === true && { selected: true as const }), action: setClosed(true) }, { id: 'on', label: t('available'), ...(closed === false && { selected: true as const }), action: setClosed(false) }] } : {}) }
    : { id: 'availability', label: chosen.length ? t('unavailable') : t('no_selected_value_1_falls_on_the_chosen_weekdays', { value_1: t('night') }) }
  const reasons = new Set(chosen.flatMap(({ night }) => night.sibling_closure?.reason ?? []))
  const windowDays = one?.calendar_rules?.max_days_notice
  if (prices && one && outsideWindow && typeof windowDays === 'number') {
    reasons.add(t('value_1_dot_value_2', { value_1: t('stay_availability_window'), value_2: stayAvailabilityWindowLabel(windowDays, locale) }))
    Object.assign(availability, {
      icon: 'i-lucide-chevron-right',
      ...calendarSettingsLink(slug, { ...Object.fromEntries(new URLSearchParams(route.split('?')[1])), date: from, product_id: one.product_id, category: 'availability' }, '/stay/availability-window'),
    })
  }
  if (reasons.size) availability.summary = [...reasons].join(' · ')
  // What a guest booking today gets off these nights whatever the length of their stay: the home's early-bird or last-minute discount.
  const todayByTimezone = new Map([[timezone, Date.parse(today)]])
  const guestPrice = same((night, home) => {
    const rules = home.calendar_rules?.pricing_rules
    if (!night.price_minor || !rules?.length) return night.price_minor
    let localToday = todayByTimezone.get(home.timezone)
    if (localToday === undefined) {
      localToday = Date.parse(localDateAt(now, home.timezone))
      todayByTimezone.set(home.timezone, localToday)
    }
    const discount = stayPricingDiscount(rules, 1, (Date.parse(night.date) - localToday) / 86_400_000)
    return discount ? changeNightPrice(night.price_minor, -discount) : night.price_minor
  })
  return finishCatalogDocument(event, {
    ...page, title: dates, title_to: screen('dates'), lead: undefined, fields: [], back_to: route, compact_sheet: true, row_style: 'tiles',
    // A stay on the nights selected, at their home, when they are all free and follow one another: Add stay opens with both filled in.
    ...(one && editable && free.length === chosen.length && chosen.every(({ night }, index) => night.date === addLocalDays(chosen[0]!.night.date, index)) ? { header_actions: [{ id: 'add-stay', label: t('add_stay'), icon: 'i-lucide-plus', to: `/dashboard/${encodeURIComponent(slug)}/calendar/stays/new?${new URLSearchParams({ product_id: one.product_id, check_in_date: chosen[0]!.night.date, check_out_date: addLocalDays(chosen[0]!.night.date, chosen.length) })}` }] } : {}),
    // A mixed selection must read which booked nights to exclude when the editor opens.
    ...(editable && free.length === chosen.length && { documents: {
      ...(prices && { [resolveDashboardRoute(screen('price'))!.documentPath]: priceForm('set') }),
      [resolveDashboardRoute(screen('minimum'))!.documentPath]: minimumForm(),
    } }),
    rows: [
      availability,
      // A price describes free nights: a selection of booked nights alone has none.
      ...(free.length ? [{ id: 'night-price', label: t('price_per_night'), value: priceText(guestPrice), ...(guestPrice !== undefined && price !== undefined && guestPrice !== price ? { struck_value: priceText(price) } : {}), ...(prices && editable ? { to: screen('price') } : {}) }] : []),
      ...(editable ? [{ id: 'custom', label: t('custom_settings'), icon: 'i-lucide-plus', to: screen('custom') }] : []),
      ...[...new Set(chosen.flatMap(({ night }) => night.booking_id ?? night.sibling_closure?.booking_id ?? []))].map(id => ({ id: `stay:${id}`, label: t('view_stay'), to: calendarReservationPath(slug, id) })),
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
  const results = await setStayNightsAtHomes(db, env, access, inputs, { requireUnbooked: patch.seasonal_rule_id === undefined, requireCurrentOrFuture: true, respectWeeklyRules: true })
  return jsonResponse({ airbnb_unsynced: results.flatMap(result => result.airbnb_unsynced), homes: results.map(({ product_id, channel_push }) => ({ product_id, channel_push })) })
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

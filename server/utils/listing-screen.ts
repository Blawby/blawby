import { stayAvailabilityWindowLabel, stayRequestExceptionField, type LodgingConfirmationMode } from '~/shared/lodging-booking'
import { airbnbCalendarMappingsQuery, type AirbnbCalendarMapping } from '~/server/integrations/channex/ari'
import { HTTPError, type H3Event } from 'nitro'
import type { MemberResources } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { MAP_STYLE, mapPin } from '~/utils/location-map'
import { formatPostalAddress } from '~/utils/postal-address'
import { isStayAmenity, type StayAmenity, parseStayMapSharing, stayAdditionalCancellationOptions, stayCancellationPolicies, stayListingTypes, stayLongTermCancellationPolicies, stayPropertySizeUnits, stayPropertyTypeGroups, stayPropertyTypes, stayAmenities, stayAmenityGroups, STAY_ALARM_AMENITIES, STAY_ALARM_DETAIL_KEYS, stayAmenityAvailability } from '~/shared/stay-listing'
import { formatTime, timezoneLabel } from '~/utils/timezone'
import { productDetailFields, STAY_DESCRIPTION_DETAIL_KEYS, STAY_LOCATION_DETAIL_KEYS, STAY_QUIET_HOUR_TIMES, stayHouseRuleToggles } from '~/shared/product-details'
import type { DashboardProductRead, ProductReadLeaf } from '~/server/utils/dashboard-editor-resources'
import { stayArrivalSummary } from '~/shared/stay-arrival'
import { AIRBNB_AVAILABILITY_WINDOWS, MAX_STAY_NIGHTS, STAY_GAP_NIGHTS, STAY_LAST_MINUTE, STAY_TURNOVER_DAYS, type StayCalendarRules } from '~/shared/bookings'
import { STAY_SAFETY_DETAILS_LIMIT, stayAlarmLines, staySafetyDetailFields, staySafetyFields, staySafetyLines, staySafetySections, type StaySafetySection } from '~/shared/stay-safety'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { stayHomeAccessibilityDefinitions, isStayHomeAccessibilityFeature, stayRoomAccessibilityDefinitions, isStayRoomAccessibilityFeature } from '~/shared/stay-accessibility'
import { MAX_STAY_BEDS_PER_TYPE, stayBedTypes, stayPhotoRoomName, stayPhotoRoomTypes } from '~/shared/stay-photos'
import { uniqueMediaAssets, mediaStillUrl } from '~/shared/media-placement-contract'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { listingScreenEndpoint, locationsScreenEndpoint } from '~/shared/catalog-routes'

import { homesAtLocationQuery, stayPriceHelp, type CalendarSettingsContext } from '~/server/utils/stay-home-screen'
import { sharedLocationLine } from '~/server/utils/locations-screen'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { businessCalendarLink } from '~/shared/business-calendar'

const PRODUCT_SCREENS = new Set(['description', 'accessibility', 'location', 'internal-name', 'amenities', 'amenities/unavailable', 'property-type', 'custom-link', 'security-deposit', 'arrival-time', 'house-rules', 'house-rules/arrival-time', 'guests', 'availability', 'rooms', 'additional-rules', 'cancellation', 'cancellation/standard', 'cancellation/long-term', 'cancellation/additional'])

/** The home's cancellation policies, each opening its editor under the listing, or under the calendar's settings when `calendar` places them there. */
export function stayCancellationRows(slug: string, productId: string, locale: string, stay: Pick<NonNullable<DashboardProductRead['product']['stay']>, 'cancellation_policy' | 'long_term_cancellation_policy'>, calendar?: CalendarSettingsContext): CatalogRow[] {
  const t = (key: string) => platformText(locale, `cms.${key}`)
  // Airbnb's policy cards: the stays each covers under its name, then the policy in force in large type.
  const row = (id: string, label: string, summary: string): CatalogRow => ({
    id, label, summary, outlined: true,
    ...calendar?.link(`cancellation-${id}`) ?? {
      to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}/cancellation/${id}`,
      document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, `cancellation/${id}`) },
    },
  })
  const policy = (value: string | undefined) => value === undefined ? { lines: [t('add')] } : { value }
  return [
    { ...row('standard', t('short_term_stays'), t('for_less_than_28_nights')), ...policy(stay.cancellation_policy ? stayCancellationPolicies(locale)[stay.cancellation_policy].label : undefined) },
    { ...row('long-term', t('long_term_stays'), t('for_28_nights_or_more')), ...policy(stay.long_term_cancellation_policy ? stayLongTermCancellationPolicies(locale)[stay.long_term_cancellation_policy].label : undefined) },
    row('additional', t('additional_policy_options'), t('let_guests_choose_a_non_refundable_rate')),
  ]
}

function numberField(key: string, label: string, value: number | null, min: number, max: number | undefined, locale: string, extra: Partial<CatalogField> = {}): CatalogField {
  return { key, label, kind: 'number', value: value === null ? '' : String(value), min, max, ...(value === null ? { placeholder: platformText(locale, 'cms.not_set') } : {}), ...extra }
}

/** Airbnb's advance notice of a day or more, in hours; less than a day is the same day, with the hours it still needs before check-in. */
const NOTICE_DAYS = [24, 48, 72, 168]

/**
 * A home's availability rules, as its listing's Availability and the calendar's settings show and edit them: each its field, the value it reads as,
 * the fields that follow it on its editor and the field its request exception belongs to.
 */
/** A home's map as guests see it: with the general location, the public area around its pin and no pin; with the specific location, the pin. No pin, no map. */
export function stayLocationMap(place: Parameters<typeof mapPin>[0] & { stay_map_sharing: unknown }, locale: string): CatalogRow['map'] {
  const pin = mapPin(place)
  if (!pin) return undefined
  const t = (key: string) => platformText(locale, `cms.${key}`)
  return { pin, approximate: parseStayMapSharing(place.stay_map_sharing) === 'general',
    style_url: MAP_STYLE, adjust_label: t('adjust'), loading_label: t('loading_map'), failed_label: t('the_map_could_not_load') }
}

export function stayAvailabilitySettings(stay: { min_nights: number; calendar_rules: StayCalendarRules | null; confirmation_mode: LodgingConfirmationMode }, locale: string, mapped: boolean) {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const rules = stay.calendar_rules
  const numberFormat = new Intl.NumberFormat(locale)
  const units = (value: number, unit: 'hour' | 'day' | 'month') => new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(value)
  const inNights = (value: number) => value === 1 ? t('1_night') : t('stay_preparation_nights', { value_1: numberFormat.format(value) })
  const number = (key: string, label: string, value: number | null, min: number, max: number, extra: Partial<CatalogField> = {}) => numberField(key, label, value, min, max, locale, extra)
  type Entry = { id: string; field: CatalogField; summary: string; more?: CatalogField[]; exception?: CatalogField; exception_when?: CatalogField['visible_when'] }
  const nightRule = (id: string, key: string, label: string, value: number | undefined, max: number, extra: Partial<CatalogField> = {}): Entry => ({
    id, field: number(key, t(label), value ?? null, 1, max, { figure: { step: 1 }, optional: true, placeholder: t('not_set'), ...extra }),
    summary: value === undefined ? extra.placeholder ?? t('not_set') : inNights(value),
  })
  const window: Entry = { id: 'last-minute-window', field: number('stay.calendar_rules.last_minute_days', t('stay_last_minute_window'), rules?.last_minute_days ?? null, 0, STAY_LAST_MINUTE.max_days,
    { figure: { step: 1 }, suffix: t('stay_days_unit'), placeholder: t('not_set'), hint: t('stay_last_minute_window_detail') }),
    summary: rules?.last_minute_days === undefined ? t('not_set') : units(rules.last_minute_days, 'day') }
  const lastMinimum = nightRule('last-minute-minimum', 'stay.calendar_rules.last_minute_min_nights', 'stay_last_minute_minimum', rules?.last_minute_min_nights, MAX_STAY_NIGHTS, { optional: false })
  const weekdays = rules?.day_of_week_min_nights ?? Array<number>(7).fill(-1)
  const settings = [
    { id: 'availability-window', key: 'max_days_notice', offered: mapped ? AIRBNB_AVAILABILITY_WINDOWS.filter(days => days !== 0) : AIRBNB_AVAILABILITY_WINDOWS, label: 'stay_availability_window', hint: t('stay_availability_window_detail'),
      choice: (days: number) => stayAvailabilityWindowLabel(days, locale) },
    { id: 'preparation-time', key: 'turnover_days', offered: STAY_TURNOVER_DAYS, label: 'stay_preparation_time', hint: undefined,
      choice: (nights: number) => nights === 0 ? t('stay_no_nights_blocked') : t('stay_blocked_nights_before_and_after', { value_1: inNights(nights) }) },
  ] as const
  // Airbnb's advance notice: the same day or a few days, and for the same day how long before check-in a guest can still book. Every stored value stays chosen.
  const lead = rules?.booking_lead_time
  const sameDay = lead !== undefined && lead < 24
  // A stored notice that is not whole days, as an import may carry, reads in its own hours.
  const dayNotice = (hours: number) => t('at_least_value_1', { value_1: hours % 24 ? units(hours, 'hour') : units(hours / 24, 'day') })
  const beforeCheckIn = (hours: number) => hours === 0 ? t('up_until_check_in') : t('value_1_before_check_in', { value_1: units(hours, 'hour') })
  const notice: CatalogField = { key: 'stay.calendar_rules.advance_notice', label: t('advance_notice'), hint: t('calendar_settings_notice_help'), hide_label: true, kind: 'select', choice_layout: 'cards', optional: true,
    value: lead === undefined ? '' : sameDay ? 'same_day' : String(lead),
    choices: [{ value: 'same_day', label: t('stay_same_day'), body: {} },
      ...[...new Set([...NOTICE_DAYS, ...lead !== undefined && !sameDay ? [lead] : []])].map(hours => ({ value: String(hours), label: dayNotice(hours), body: { booking_lead_time: hours } }))] }
  const sameDayNotice: CatalogField = { key: 'stay.calendar_rules.booking_lead_time', label: t('same_day_advance_notice'), kind: 'select', value: sameDay ? String(lead) : '0',
    visible_when: [{ field: notice.key, values: ['same_day'] }],
    choices: Array.from({ length: 24 }, (_, hours) => ({ value: String(hours), label: beforeCheckIn(hours), body: { booking_lead_time: hours } })) }
  // A check-in day's own minimum, kept under the minimum it departs from, as Airbnb's Customize by check-in day: a day without one shows the
  // minimum it inherits, quietly, as its placeholder.
  const days = weekdays.map((saved, day) => {
    const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1 + day)))
    const field = number(`stay.calendar_rules.day_of_week_min_nights.${day}`, weekday, saved > 0 ? saved : null, 1, MAX_STAY_NIGHTS,
      { optional: true, whole_number: true, placeholder: numberFormat.format(stay.min_nights) })
    return { weekday, field, summary: saved > 0 ? inNights(saved) : '' }
  })
  const entries: Entry[] = [
    nightRule('minimum-nights', 'stay.min_nights', 'minimum_nights', stay.min_nights, MAX_STAY_NIGHTS, { optional: false }),
    nightRule('maximum-nights', 'stay.calendar_rules.default_max_nights', 'maximum_nights', rules?.default_max_nights, MAX_STAY_NIGHTS),
    { id: 'advance-notice', field: notice, more: [sameDayNotice], exception: sameDayNotice,
      // Requests inside the notice need a notice: some days, or a same-day cutoff before check-in.
      exception_when: [{ field: notice.key, values: notice.choices!.map(choice => choice.value) },
        { field: notice.key, values: notice.choices!.flatMap(choice => choice.value === 'same_day' ? [] : [choice.value]),
          or: { field: sameDayNotice.key, values: sameDayNotice.choices!.flatMap(choice => choice.value === '0' ? [] : [choice.value]) } }],
      summary: lead === undefined ? t('not_set') : sameDay ? lead === 0 ? t('stay_same_day') : `${t('stay_same_day')} · ${beforeCheckIn(lead)}` : dayNotice(lead) },
    ...settings.map(({ id, key, offered, label, hint, choice }): Entry => {
      const saved = rules?.[key] ?? (key === 'max_days_notice' ? -1 : undefined)
      const values = new Set<number>(offered)
      if (saved !== undefined) values.add(saved)
      const field: CatalogField = { key: `stay.calendar_rules.${key}`, label: t(label), hint, hide_label: true, kind: 'select', choice_layout: 'cards', optional: true,
        value: saved === undefined ? '' : String(saved),
        choices: [...values].map(value => ({ value: String(value), label: choice(value), body: { [key]: value } })) }
      return { id, field, summary: saved === undefined ? t('not_set') : choice(saved) }
    }),
    nightRule('gap-nights', 'stay.calendar_rules.gap_nights', 'stay_gap_nights', rules?.gap_nights, STAY_GAP_NIGHTS.max, { hint: t('stay_gap_nights_detail') }),
    window, lastMinimum,
  ]
  return { entries, days, window, lastMinimum, weekdays }
}

/**
 * A home's availability and cancellation editors: the listing's, and, with `calendar`, the same editors opened from the calendar's settings, which
 * read only the home's own row. Each saves through the one product operation.
 */
export function stayRulesLeaf({ slug, productId, organizationId, updatedAt, stay, mapped, syncs, locale, screen, calendar }: {
  slug: string; productId: string; organizationId: string; updatedAt: string; mapped: boolean; locale: string; screen: string; calendar?: CalendarSettingsContext
  /** Whether an Airbnb listing of the home syncs now. */
  syncs: boolean
  stay: Pick<NonNullable<DashboardProductRead['product']['stay']>, 'min_nights' | 'calendar_rules' | 'confirmation_mode' | 'cancellation_policy' | 'long_term_cancellation_policy' | 'non_refundable_option'>
}): CatalogScreenDocument {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const product = { organization_id: organizationId, updated_at: updatedAt }
  const form = (title: string, to: string, fields: CatalogField[], write: Record<string, unknown> = {}, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...extra,
    commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(organizationId)}/products/${encodeURIComponent(productId)}`, method: 'PATCH',
      base: { updated_at: updatedAt, ...write }, return_to: to },
  })
  const link = (id: string, label: string, summary: string, to: string): CatalogRow =>
    ({ id, label, summary, to, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to.slice(base.length + 1)) } })
  // Opened from the calendar's settings, an editor returns there and closes with its X, as Airbnb's, its Save the only button below it.
  const inCalendar: Partial<CatalogScreenDocument> = calendar ? { back_to: calendar.back, cancel_label: undefined, save_full_width: true } : {}
  const policyChoices = (policies: Record<string, { label: string; terms: readonly string[] }>) => Object.entries(policies).map(([value, policy]) => ({ value, label: policy.label, description: policy.terms.join('\n') }))
if (screen === 'availability' || screen.startsWith('availability/')) {
    const rules = stay.calendar_rules
    const index = `${base}/availability`
    const { entries, days, window, lastMinimum, weekdays } = stayAvailabilitySettings(stay, locale, mapped)
    const open = (id: string, label: string, summary: string, path: string): CatalogRow => calendar ? { id, label, summary, ...calendar.link(path) } : link(id, label, summary, `${index}/${path}`)
    const card = ({ id, field, summary }: typeof entries[number]) => ({ ...open(id, field.label, summary, id), summary_style: 'title' as const })
    // Airbnb's three settings lead, with the calendar that customizes them by date; the home's further rules follow.
    const leading = ['minimum-nights', 'maximum-nights', 'advance-notice']
    if (screen === 'availability') return {
      title: t('availability'), lead: t('these_settings_apply_to_all_nights_unless_you_customize_them_by_date'), presentation: dashboardPresentation, fields: [], back_to: base, row_style: 'cards',
      groups: [{ id: 'main', label: '' }, { id: 'more', label: t('more_availability_settings') }],
      rows: [...entries.filter(entry => leading.includes(entry.id)).map(entry => ({ ...card(entry), group: 'main' })),
        { id: 'open-nightly-calendar', label: t('find_more_availability_settings_like_these_in_the_calendar'), summary: '', icon: 'i-lucide-calendar-days', group: 'main',
          ...businessCalendarLink(slug, { view: 'homes', product_id: productId }) },
        ...entries.filter(entry => !leading.includes(entry.id)).map(entry => ({ ...card(entry), group: 'more' }))],
    }
    const minimumTo = calendar?.link('minimum-nights').to ?? `${index}/minimum-nights`
    // Airbnb's Customize by check-in day: the seven check-in days in one sheet, saved together.
    if (screen === 'availability/check-in-day') return form(t('customize_by_check_in_day'), minimumTo, days.map(day => day.field),
      { stay: { calendar_rules: { ...rules, day_of_week_min_nights: weekdays } } },
      { allow_unchanged: false, lead: t('minimum_nights_by_check_in_day_lead'), ...inCalendar, back_to: minimumTo })
    const entry = entries.find(({ id }) => screen === `availability/${id}`)
    if (!entry) throw new HTTPError({ statusCode: 404, message: 'Availability setting not found' })
    const { id, field } = entry
    const settings = calendar?.back ?? index
    const lastMinute = entry === window || entry === lastMinimum
    // The window and shorter minimum become one rule. A host adding it must name both.
    const companion = entry === window ? lastMinimum.field : window.field
    const fields = lastMinute && companion.value === '' ? [field, { ...companion, figure: undefined }]
      // Until a sync has read Airbnb's own switch for requests inside the notice, a syncing home has no answer to show for it.
      : [field, ...entry.more ?? [], ...(id === 'advance-notice' && syncs && rules?.allow_rtb_below_booking_lead_time === undefined ? [] : stayRequestExceptionField(stay, entry.exception ?? field, locale))
        .map(exception => ({ ...exception, ...entry.exception_when && { visible_when: entry.exception_when } }))]
    const rows: CatalogRow[] = lastMinute && fields.length === 1 ? [{
      id: 'clear', label: t('clear'), action: { kind: 'request', label: t('clear'), return_to: settings, requests: [{
        path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}`, method: 'PATCH',
        body: { updated_at: product.updated_at, stay: { calendar_rules: { ...rules, last_minute_days: null, last_minute_min_nights: null } } },
      }] },
    }] : []
    // The minimum is per stay, and opens the check-in days that depart from it.
    const minimum = id === 'minimum-nights'
    return form(field.label, settings, fields, field.key.startsWith('stay.calendar_rules.') ? { stay: { calendar_rules: { ...rules } } } : {}, {
      allow_unchanged: false, ...(!field.figure && field.hint ? { lead: field.hint } : minimum && !calendar ? { lead: t('per_stay') } : {}),
      rows: minimum ? [{ ...open('check-in-day', t('customize_by_check_in_day'), days.filter(day => day.summary).map(day => t('value_1_dot_value_2', { value_1: day.weekday, value_2: day.summary })).join('\n'), 'check-in-day'), outlined: true }] : rows,
      ...inCalendar, back_to: settings,
    })
}

  if (screen === 'cancellation/standard' || screen === 'cancellation/long-term') {
    const short = screen === 'cancellation/standard'
    const policies = short ? stayCancellationPolicies(locale) : stayLongTermCancellationPolicies(locale)
    return form(short ? t('short_term_stays') : t('long_term_stays'), calendar?.back ?? `${base}/cancellation`, [{ key: short ? 'stay.cancellation_policy' : 'stay.long_term_cancellation_policy', label: short ? t('short_term_cancellation_policy') : t('long_term_cancellation_policy'),
      kind: 'radio', value: (short ? stay.cancellation_policy : stay.long_term_cancellation_policy) ?? '', choices: policyChoices(policies) }], {}, { lead: short ? t('for_less_than_28_nights') : t('for_28_nights_or_more'), rows: [stayPriceHelp(t, t('cancellation_policy'), 'cancellation')], ...inCalendar })
  }
  if (screen === 'cancellation/additional') {
    const options = stayAdditionalCancellationOptions(locale)
    return form(t('additional_policy_options'), calendar?.back ?? `${base}/cancellation`, [{ key: 'stay.non_refundable_option', label: t('additional_policy_options'), kind: 'radio',
      value: stay.non_refundable_option ? 'non_refundable' : 'none', choices: (['none', 'non_refundable'] as const).map(value => ({
        value, label: options[value].label, description: options[value].description, body: { non_refundable_option: value === 'non_refundable' } })),
      ...(mapped ? { note: t('non_refundable_rate_airbnb_sync') } : {}) }], {}, { lead: t('for_less_than_28_nights'), rows: [stayPriceHelp(t, t('cancellation_policy'), 'cancellation')], ...inCalendar })
  }
  throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
}

/** The leaves that save the stay's own fields or details through the one product operation, drawn from the product's editor read. */
export function productLeafScreen(event: H3Event, slug: string, productId: string, screen: string): ProductReadLeaf | null {
  const detail = screen.startsWith('location/') ? screen.slice('location/'.length) : null
  const accessibility = screen.startsWith('accessibility/') || screen.startsWith('photo/rooms/')
  const section = screen.startsWith('description/') ? screen.slice('description/'.length) : detail === 'address' || detail === 'sharing' || detail === 'pin' ? null : detail
  const safety = screen === 'guest-safety' || screen.startsWith('guest-safety/')
  if (!PRODUCT_SCREENS.has(screen) && !section && !safety && !accessibility && !screen.startsWith('amenities/') && !screen.startsWith('availability/')) return null
  const availability = screen === 'availability' || screen.startsWith('availability/')
  // The non-refundable option also changes on Airbnb while the listing is connected there.
  const mappings = screen === 'cancellation/additional' ? airbnbCalendarMappingsQuery('', [productId]) : null
  return { statements: screen === 'location' ? [homesAtLocationQuery(productId)] : mappings ? [{ query: mappings.query.replace('l.organization_id = ?', `l.organization_id = ${BATCH_VIEWER.organization}`), params: mappings.params!.slice(1) }]
    : availability ? [{ query: `SELECT enabled FROM product_airbnb_listings WHERE organization_id = ${BATCH_VIEWER.organization} AND product_id = ? ORDER BY enabled DESC LIMIT 1`, params: [productId] }] : [],
    read: ({ product, locations, custom_link_url }, { organization, rows }) => {
      const mapped = mappings ? (rows.at(-1)!.results as AirbnbCalendarMapping[]).some(mapping => mapping.active === 1) : availability && rows.at(-1)!.results.length > 0
      const atLocation = screen === 'location' ? rows.at(-1)!.results[0] as { homes: number; opens: number } : { homes: 0, opens: 0 }
      return productLeaf(event, slug, productId, screen, section, safety, product, locations, organization, mapped, availability && (rows.at(-1)!.results as Array<{ enabled: number }>)[0]?.enabled === 1, custom_link_url, { homes: Number(atLocation.homes), opens: atLocation.opens === 1 })
    } }
}

function productLeaf(event: H3Event, slug: string, productId: string, screen: string, section: string | null, safety: boolean, product: DashboardProductRead['product'], locations: DashboardProductRead['locations'], organization: MemberResources['organization'], mapped: boolean, syncs: boolean, publicUrl: string | null, atLocation: { homes: number; opens: boolean }): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const stay = product.stay
  if (product.kind !== 'stay' || !stay) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const form = (title: string, to: string, fields: CatalogField[], write: Record<string, unknown> = {}, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...extra,
    commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}`, method: 'PATCH',
      base: { updated_at: product.updated_at, ...write }, return_to: to },
  })
  const number = (key: string, label: string, value: number | null, min: number, max: number | undefined, extra: Partial<CatalogField> = {}): CatalogField => numberField(key, label, value, min, max, locale, extra)
  const link = (id: string, label: string, summary: string, to: string, group?: keyof ReturnType<typeof stayAmenityGroups>): CatalogRow =>
    ({ id, label, summary, to: group ? `${to}?${new URLSearchParams({ amenity_group: group })}` : to,
      document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to.slice(base.length + 1) + (group ? `/${group}` : '')) } })
  const photos = uniqueMediaAssets([...(product.image ? [product.image] : []), ...product.gallery]).filter(photo => photo.kind === 'image')
  const wholeHours = STAY_QUIET_HOUR_TIMES.map(value => ({ value, label: formatTime(value, locale) }))
  // A feature is yes with its photos or no; one not answered yet has neither chosen. Its definition says what it means and how to photograph it.
  // Its photos are chosen from the room's (or the listing's); beside them, the photo picker that adds more.
  const accessibilityFields = (answer: { available: boolean | null; photo_ids: string[] }, definition: { label: string; guidelines: readonly string[] }, addPhotos: string, among?: string[]): CatalogField[] => [
    { key: 'accessibility.available', label: definition.label, kind: 'radio', value: answer.available === null ? '' : answer.available ? 'yes' : 'no', optional: true, choices: [
      { value: 'yes', label: t('yes'), body: { available: true } }, { value: 'no', label: t('no'), body: { available: false, photo_ids: [] } }] },
    { key: 'accessibility.photo_ids', label: t('photos_5e3147'), kind: 'tags', value: '', values: answer.photo_ids, visible_when: [{ field: 'accessibility.available', values: ['yes'] }],
      hint: definition.guidelines.join('\n'), manage_link: { label: t('add_photos'), to: addPhotos },
      choices: photos.filter(photo => !among || among.includes(photo.asset_id)).map((photo, index) => ({ value: photo.asset_id, label: photo.alt_text || `${t('photo_55c64d')} ${index + 1}`, image: mediaStillUrl(photo) })) }]
  const addingAmenities = screen === 'amenities/add' || screen.startsWith('amenities/add/')
  if (screen.startsWith('amenities/') && screen !== 'amenities/unavailable' && !addingAmenities) {
    const code = screen.slice('amenities/'.length)
    if (!isStayAmenity(code)) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
    const amenity = stayAmenities(locale)[code], answer = stayAmenityAvailability(stay.amenity_answers, code)
    return form(amenity.label, `${base}/amenities/unavailable`, [{ key: 'stay.amenity_answers.0.available', label: amenity.label, ...'description' in amenity ? { hint: amenity.description } : {}, kind: 'radio', value: answer === null ? 'unset' : answer ? 'yes' : 'no', pair: { none: 'unset' }, choices: [
      { value: 'no', label: t('not_available'), icon: 'i-lucide-x', body: { code, available: false } }, { value: 'yes', label: t('yes'), icon: 'i-lucide-check', body: { code, available: true } }, { value: 'unset', label: t('not_set'), body: { code, available: null } }] }])
  }
  if (screen.startsWith('photo/rooms/')) {
    // A room's own facts (beds, bathroom, amenities, accessibility), saved through the home's room operation at the version read.
    const [, , roomId, leaf, feature] = screen.split('/')
    const room = stay.photo_rooms.find(entry => entry.id === roomId)
    if (!room || !leaf) throw new HTTPError({ statusCode: 404, message: 'Room not found' })
    const roomBase = `${base}/photo/rooms/${encodeURIComponent(room.id)}`
    const roomForm = (title: string, fields: CatalogField[], write: Record<string, unknown> = {}, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument => ({
      title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...extra,
      commit: { kind: 'submit_request', path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/rooms/${encodeURIComponent(room.id)}?org=${encodeURIComponent(slug)}`, method: 'PATCH',
        base: { expected_details_version: room.details_version, ...write }, return_to: roomBase },
    })
    if (leaf === 'beds') {
      // The allocation guard counts beds in the other rooms against the saved listing total.
      const elsewhere = stay.photo_rooms.filter(entry => entry.id !== room.id)
        .flatMap(entry => entry.sleeping_arrangements ?? []).reduce((sum, bed) => sum + bed.count, 0)
      const total = stay.beds
      const amount = new Intl.NumberFormat(locale)
      const types = Object.entries(stayBedTypes(locale))
      return roomForm(t('sleeping_arrangements'), types.map(([type, bed], index) => number(`sleeping_arrangements.${index}.count`, bed.label, room.sleeping_arrangements?.find(entry => entry.type === type)?.count ?? 0, 0, MAX_STAY_BEDS_PER_TYPE, { optional: true, whole_number: true, icon: bed.icon })),
        { sleeping_arrangements: types.map(([type]) => ({ type })) }, {
          lead: total === null ? t('choose_the_type_of_beds_in_this_room_set_the_listing_s_total_bed_count_before_adding_beds')
            : t('choose_the_type_of_beds_in_this_room_value_1_of_the_listing_s_value_2_beds_are_available_to_assign_here', { value_1: amount.format(Math.max(0, total - elsewhere)), value_2: amount.format(total) }),
          rows: [
            { ...link('rooms', t('edit_listing_bed_count'), total === null ? t('not_set') : amount.format(total), `${base}/rooms`), icon: 'i-lucide-bed-double' },
            ...room.sleeping_arrangements === null ? [{ id: 'none', label: t('no_beds_in_this_room'), action: { kind: 'request' as const, label: t('no_beds_in_this_room'),
              requests: [{ path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/rooms/${encodeURIComponent(room.id)}?org=${encodeURIComponent(slug)}`, method: 'PATCH' as const, body: { expected_details_version: room.details_version, sleeping_arrangements: [] } }],
              return_to: roomBase } }] : [{ id: 'clear', label: t('clear_details'), value: t('clear_details'), action: { kind: 'request' as const, label: t('clear_details'),
            requests: [{ path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/rooms/${encodeURIComponent(room.id)}?org=${encodeURIComponent(slug)}`, method: 'PATCH' as const, body: { expected_details_version: room.details_version, sleeping_arrangements: null } }],
            return_to: roomBase } }]],
          allow_unchanged: false })
    }
    if (leaf === 'privacy') {
      if (room.type !== 'bedroom') throw new HTTPError({ statusCode: 404, message: 'Bedroom not found' })
      // An unanswered question has no answer chosen, as Airbnb's: the host picks Yes or No.
      return roomForm(t('bedroom_privacy'), [{ key: 'private_attached_bathroom', label: t('private_attached_bathroom'), kind: 'radio', value: room.private_attached_bathroom === null ? '' : room.private_attached_bathroom ? 'yes' : 'no', optional: true, choices: [
        { value: 'yes', label: t('yes'), body: { private_attached_bathroom: true } }, { value: 'no', label: t('no'), body: { private_attached_bathroom: false } }] }],
      {}, { lead: t('is_there_a_bathroom_attached_to_this_bedroom_that_s_just_for') })
    }
    if (leaf === 'amenities') {
      const amenities = stayAmenities(locale)
      return roomForm(t('add_amenities'), [{ key: 'amenities', label: t('amenities'), kind: 'tags', value: '', values: [...room.amenities], optional: true, placeholder: t('search_amenities'), all_label: t('all'), empty_label: t('no_amenities_found'),
        choices: Object.values(stayAmenityGroups(locale)).flatMap(group => group.amenities.map(code => ({ value: code, label: amenities[code].label, icon: amenities[code].icon, group: group.label }))) }],
        {}, { lead: t('let_guests_know_which_amenities_are_in_this_room_or_space') })
    }
    if (leaf === 'accessibility') {
      if (room.type !== 'bedroom') throw new HTTPError({ statusCode: 404, message: 'Bedroom not found' })
      const definitions = stayRoomAccessibilityDefinitions(locale)
      if (!feature) return { title: t('accessibility_features'), presentation: dashboardPresentation, fields: [], back_to: roomBase, rows: room.accessibility.map(answer => ({ id: answer.feature, label: definitions[answer.feature].label,
        summary: answer.available === null ? t('add_details') : answer.available === false ? t('not_available') : `${answer.photo_ids.length} ${answer.photo_ids.length === 1 ? t('photo_55c64d') : t('photos')}`,
        to: `${roomBase}/accessibility/${answer.feature}`, document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, `photo/rooms/${room.id}/accessibility/${answer.feature}`) } })) }
      const answer = isStayRoomAccessibilityFeature(feature) ? room.accessibility.find(entry => entry.feature === feature) : undefined
      if (!answer) throw new HTTPError({ statusCode: 404, message: 'Accessibility feature not found' })
      return { ...roomForm(definitions[answer.feature].label, accessibilityFields(answer, definitions[answer.feature], `${roomBase}/add`, room.photo_ids), { accessibility: { feature: answer.feature } },
        { lead: definitions[answer.feature].description }), commit: { kind: 'submit_request', path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/rooms/${encodeURIComponent(room.id)}?org=${encodeURIComponent(slug)}`, method: 'PATCH',
        base: { expected_details_version: room.details_version, accessibility: { feature: answer.feature } }, return_to: `${roomBase}/accessibility` } }
    }
    throw new HTTPError({ statusCode: 404, message: 'Room screen not found' })
  }
  if (screen === 'accessibility' || screen.startsWith('accessibility/')) {
    // What the home offers guests who need it: each feature is yes with its photos, or no, and saves through the home's accessibility operation.
    const definitions = stayHomeAccessibilityDefinitions(locale)
    const feature = screen.slice('accessibility/'.length)
    const answers = stay.accessibility
    if (!feature) return { title: t('accessibility_features'), presentation: dashboardPresentation, fields: [], back_to: base, rows: answers.map(answer => link(answer.feature, definitions[answer.feature].label,
      answer.available === null ? t('add_details') : answer.available === false ? t('not_available') : `${answer.photo_ids.length} ${answer.photo_ids.length === 1 ? t('photo_55c64d') : t('photos')}`, `${base}/accessibility/${answer.feature}`)) }
    const answer = isStayHomeAccessibilityFeature(feature) ? answers.find(entry => entry.feature === feature) : undefined
    if (!answer) throw new HTTPError({ statusCode: 404, message: 'Accessibility feature not found' })
    return { title: definitions[answer.feature].label, lead: definitions[answer.feature].description, presentation: dashboardPresentation, rows: [], save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
      fields: accessibilityFields(answer, definitions[answer.feature], `${base}/photo/add`),
      commit: { kind: 'submit_request', path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/accessibility?org=${encodeURIComponent(slug)}`, method: 'PATCH',
        base: { updated_at: product.updated_at, accessibility: { feature: answer.feature } }, return_to: `${base}/accessibility` } }
  }
  switch (screen.startsWith('availability/') ? 'availability' : addingAmenities ? 'amenities/add' : screen) {
    case 'custom-link':
      return form(t('custom_link'), base, [{ key: 'slug', label: t('custom_link'), kind: 'text', value: product.slug, trim: true, max_length: PRODUCT_LIMITS.slug, slug_preview: { prefix: publicUrl?.slice(0, publicUrl.lastIndexOf('/') + 1) ?? '', unchanged: t('nothing_changed') } }], {}, { error_messages: { PRODUCT_SLUG_IN_USE: t('custom_link_taken') } })
    case 'security-deposit': {
      const currency = organization.default_currency
      if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
      const digits = currencyFractionDigits(currency)
      const major = stay.deposit_minor === null || stay.deposit_minor === undefined ? '' : (stay.deposit_minor / 10 ** digits).toFixed(digits)
      return form(t('security_deposit'), base, [{ key: 'stay.deposit_minor', label: platformText(locale, 'cms.amount'), kind: 'money', suffix: currency, value: major, optional: true, minor_digits: digits, placeholder: t('not_set'), figure: { money: { locale, currency } }, hint: t('leave_empty_for_none') }], {},
        { lead: t('the_refundable_deposit_each_new_stay_asks_for_you_receive_keep_part') })
    }
    case 'arrival-time': case 'house-rules/arrival-time':
      // Airbnb takes check-in and checkout in whole hours, and an empty end of check-in is Flexible; a saved time between hours is still listed.
      return form(t('check_in_checkout'), screen === 'arrival-time' ? base : `${base}/house-rules`, [
        { key: 'stay.check_in_time', section_heading: t('check_in_window'), label: t('start_time'), accessible_label: `${t('check_in_window')} · ${t('start_time')}`, kind: 'time', value: stay.check_in_time ?? '', optional: true, empty_as_null: true, choices: wholeHours },
        { key: 'stay.check_in_end_time', label: t('end_time'), accessible_label: `${t('check_in_window')} · ${t('end_time')}`, kind: 'time', value: stay.check_in_end_time ?? '', optional: true, empty_as_null: true, placeholder: t('flexible'), choices: wholeHours },
        { key: 'stay.check_out_time', section_heading: t('checkout'), label: t('time'), accessible_label: `${t('checkout')} · ${t('time')}`, kind: 'time', value: stay.check_out_time ?? '', optional: true, empty_as_null: true, choices: wholeHours }])
    case 'house-rules': {
      const rules = Object.entries(stayHouseRuleToggles(locale))
      const state = (value: unknown) => value === true ? 'yes' : value === false ? 'no' : 'unset'
      const fields: CatalogField[] = rules.flatMap(([key, rule]): CatalogField[] => {
        const quiet: Record<string, null> = key === 'quiet_hours' ? { quiet_hours_start: null, quiet_hours_end: null } : {}
        return [{ key: `details.${key}`, label: rule.name, kind: 'radio', separated: true, hint: key === 'pets_allowed' ? `${rule.description} ${t('service_animals_stay_for_free')}` : rule.description,
          value: state(product.details[key as keyof typeof product.details]), pair: { none: 'unset' }, choices: [
          { value: 'no', label: t('no'), icon: 'i-lucide-x', body: { [key]: false, ...quiet } }, { value: 'yes', label: t('yes'), icon: 'i-lucide-check', body: { [key]: true } }, { value: 'unset', label: t('not_set'), body: { [key]: null, ...quiet } }] },
        ...key === 'quiet_hours' ? ['quiet_hours_start', 'quiet_hours_end'].map((time): CatalogField => ({ key: `details.${time}`, label: time === 'quiet_hours_start' ? t('start_time') : t('end_time'), kind: 'time',
          value: typeof product.details[time as 'quiet_hours_start'] === 'string' ? String(product.details[time as 'quiet_hours_start']) : '', visible_when: [{ field: 'details.quiet_hours', values: ['yes'] }],
          choices: wholeHours })) : []]
      })
      fields.push(number('stay.max_guests', t('number_of_guests'), stay.max_guests, 1, 99))
      return form(t('house_rules'), base, fields, { details_mode: 'merge' }, { allow_unchanged: false, lead: t('house_rules_choose_for_home'), rows: [
        link('arrival-time', t('check_in_checkout'), stayArrivalSummary(stay, value => formatTime(value, locale), { check_in: t('check_in'), checkout: t('checkout'), not_set: t('not_set') }), `${base}/house-rules/arrival-time`),
        link('additional-rules', t('additional_rules'), typeof product.details.house_rules === 'string' ? product.details.house_rules : t('add_details'), `${base}/house-rules/additional-rules`)] })
    }
    case 'property-type': {
      const groups = Object.entries(stayPropertyTypeGroups(locale))
      // A floor not given yet is an empty stepper at 0.
      const floor = (key: string, label: string, value: number | null, extra: Partial<CatalogField> = {}) => number(key, label, value, 1, undefined, { optional: true, whole_number: true, placeholder: '0', invalid_label: t('enter_a_whole_number_from_1'), ...extra })
      // Airbnb's sheet: the kind of place, the types that kind offers, what guests book, then the building. A home is saved with a kind and a type of it together, so another kind asks for its type again.
      return form(t('property_type'), base, [
        { key: 'stay.property_type_group', label: t('which_is_most_like_your_place'), kind: 'select', boxed: 'alone', value: stay.property_type_group ?? '', optional: true, empty_as_null: true, clears: ['stay.property_type'],
          choices: groups.map(([value, entry]) => ({ value, label: entry.label })) },
        { key: 'stay.property_type', label: t('property_type'), kind: 'select', boxed: 'alone', value: stay.property_type ?? '',
          visible_when: [{ field: 'stay.property_type_group', values: groups.map(([value]) => value) }],
          choices_by_field: { field: 'stay.property_type_group', values: Object.fromEntries(groups.map(([value, entry]) => [value, [...entry.types]])) },
          choices: Object.entries(stayPropertyTypes(locale)).map(([value, entry]) => ({ value, label: entry.label, description: entry.description })) },
        { key: 'stay.listing_type', label: t('listing_type'), kind: 'select', boxed: 'alone', value: stay.listing_type ?? '', optional: true, empty_as_null: true,
          choices: Object.entries(stayListingTypes(locale)).map(([value, entry]) => ({ value, label: entry.label, description: entry.description })) },
        floor('stay.total_floors', t('how_many_floors_in_the_building'), stay.total_floors),
        floor('stay.listing_floor', t('which_floor_is_the_listing_on'), stay.listing_floor, { at_most: { field: 'stay.total_floors', label: t('listing_floor_above_the_building') } }),
        number('stay.year_built', t('year_built'), stay.year_built, 1, undefined, { optional: true, whole_number: true, boxed: 'alone', invalid_label: t('enter_a_whole_year') }),
        number('stay.property_size', t('property_size'), stay.property_size, 0, undefined, { optional: true, boxed: 'start', excluded_numbers: { values: [0], label: t('enter_a_size_above_0') }, invalid_label: t('enter_a_size_above_0'),
          required_with: { field: 'stay.property_size_unit', label: t('enter_a_size_or_clear_the_unit') }, hint: t('the_amount_of_indoor_space_that_s_available_to_guests') }),
        { key: 'stay.property_size_unit', label: t('unit'), kind: 'select', boxed: 'end', value: stay.property_size_unit ?? '', optional: true, empty_as_null: true,
          required_with: { field: 'stay.property_size', label: t('choose_a_unit_for_this_size') },
          choices: [{ value: '', label: t('not_set') }, ...Object.entries(stayPropertySizeUnits(locale)).map(([value, entry]) => ({ value, label: entry.label }))] }],
      {}, { error_messages: { INVALID_STAY_FIELD: t('check_this_field_value') } })
    }
    case 'guest-safety': {
      const sections = staySafetySections(locale)
      return { title: t('guest_safety'), lead: t('these_safety_details_appear_on_your_listing'), presentation: dashboardPresentation, fields: [], back_to: base, rows: (Object.keys(sections) as StaySafetySection[]).map(id => {
        const lines = [...staySafetyLines(product.details, { section: id, includeNo: true }, locale), ...id === 'devices' ? stayAlarmLines(stay.amenity_answers, product.details, undefined, locale) : []]
        return link(id, sections[id].label, lines.join('\n') || t('not_provided'), `${base}/guest-safety/${id}`)
      }) }
    }
    case 'location': {
      const place = locations?.find(entry => entry.id === stay.location_id)
      if (!place) throw new Error(t('the_listing_s_saved_location_could_not_be_found'))
      const names = (group: keyof ReturnType<typeof stayAmenityGroups>) => stay.amenities.filter(code => (stayAmenityGroups(locale)[group].amenities as readonly string[]).includes(code)).map(code => stayAmenities(locale)[code].label).join(', ')
      const sharing = parseStayMapSharing(place.stay_map_sharing)
      const pin = mapPin(place)
      const map = stayLocationMap(place, locale)
      const shared = sharedLocationLine(atLocation.homes, place.title, locale)
      return { title: t('location'), presentation: dashboardPresentation, fields: [], back_to: base, ...shared ? { lead: shared } : {}, rows: [
        // The map leads, as Airbnb's: the pin or the area guests are shown, and Adjust to move the pin.
        // Without a pin there is no map, as Airbnb shows one only once there is a location: the row says so and opens the pin editor.
        { ...link('pin', t('saved_location_pin'), pin ? `${pin.latitude}, ${pin.longitude}` : t('no_map_pin_set'), `${base}/location/pin`),
          ...map ? { map } : {} },
        // The address is the location's, edited in the location's one address editor with every line it keeps, opened inside the listing as Airbnb's.
        // A viewer who cannot open the location reads it without a link, as the time zone below.
        { id: 'address', label: t('address'), summary: formatPostalAddress(place.address) || t('add_address'),
          ...atLocation.opens ? { to: `${base}/location/address/${encodeURIComponent(place.slug)}`,
            document: { kind: 'catalog_screen' as const, endpoint: locationsScreenEndpoint(slug, 'address', { location_slug: place.slug, product_id: productId }) } } : {} },
        link('sharing', t('location_sharing'), sharing === 'specific' ? t('show_specific_location') : t('show_general_location'), `${base}/location/sharing`),
        // The home's time zone is its location's, edited where the location keeps it.
        { id: 'timezone', label: t('timezone'), summary: place.timezone ? timezoneLabel(place.timezone) : t('select_time_zone'),
          ...atLocation.opens ? { to: `/dashboard/${encodeURIComponent(slug)}/locations/${encodeURIComponent(place.slug)}/hours/timezone`,
            document: { kind: 'catalog_screen' as const, endpoint: locationsScreenEndpoint(slug, 'hours/timezone', { location_slug: place.slug }) } } : {} },
        link('features', t('location_features'), names('location') || t('add_details'), `${base}/amenities/add`, 'location'),
        ...productDetailFields('stay', locale).filter(field => STAY_LOCATION_DETAIL_KEYS.some(key => key === field.key)).map(field => {
          const saved = product.details[field.key]
          return link(field.key, field.name, typeof saved === 'string' ? saved : t('add_details'), `${base}/location/${field.key}`)
        }),
        link('scenic-views', t('scenic_views'), names('scenic_views') || t('add_details'), `${base}/amenities/add`, 'scenic_views'),
      ] }
    }
    case 'amenities': {
      // As Airbnb's: Edit and + at the top, the amenities chosen so far beneath. Edit is where one is taken off or marked not available.
      const amenities = stayAmenities(locale)
      const chosen = stay.amenities.map(code => ({ code, ...amenities[code] })).sort((left, right) => left.label.localeCompare(right.label))
      return { title: t('amenities'), lead: t('you_ve_added_these_to_your_listing_so_far'), presentation: dashboardPresentation, fields: [], back_to: base,
        header_actions: [link('edit', t('edit'), '', `${base}/amenities/unavailable`), { ...link('add', t('add_amenity'), '', `${base}/amenities/add`), icon: 'i-lucide-plus' }],
        empty_title: t('no_amenities_added_yet'), empty_illustration: '/images/empty-states/homes.webp', empty_action: { label: t('add_amenity'), to: `${base}/amenities/add` },
        rows: chosen.map((amenity): CatalogRow => ({ id: amenity.code, label: amenity.label, icon: amenity.icon, symbol: amenity.symbol, ...'description' in amenity ? { summary: amenity.description } : {} })) }
    }
    case 'amenities/add': {
      const amenities = stayAmenities(locale)
      const groups = stayAmenityGroups(locale)
      const group = screen === 'amenities/add' ? null : screen.slice('amenities/add/'.length)
      if (group !== null && !Object.hasOwn(groups, group)) throw new HTTPError({ statusCode: 404, message: 'Amenity group not found' })
      const choices = Object.values(groups).flatMap(group => group.amenities.map(code => ({ value: code, label: amenities[code].label, icon: amenities[code].icon, group: group.label })))
      return form(t('add_amenities'), `${base}/amenities`, [{ key: 'stay.amenities', label: t('amenities'), kind: 'tags', value: '', values: [...stay.amenities], optional: true, choices,
        ...(group === null ? {} : { initial_group: groups[group as keyof typeof groups].label }), placeholder: t('search_amenities'), all_label: t('all'), empty_label: t('no_amenities_found') }], {}, { save_label: t('done') })
    }
    case 'amenities/unavailable': {
      const amenities = stayAmenities(locale)
      const state = (code: StayAmenity) => ({ true: t('yes'), false: t('not_available'), null: t('not_set') })[String(stayAmenityAvailability(stay.amenity_answers, code)) as 'true' | 'false' | 'null']
      return { title: t('edit_amenities'), presentation: dashboardPresentation, fields: [], back_to: `${base}/amenities`, rows: Object.entries(stayAmenityGroups(locale)).flatMap(([group, entry]) =>
        entry.amenities.map(code => ({ ...link(`${group}-${code}`, amenities[code].label, state(code), `${base}/amenities/${code}`), group: entry.label }))) }
    }
    case 'internal-name': return form(t('internal_name'), base, [{ key: 'stay.internal_name', label: t('internal_name'), kind: 'text', value: stay.internal_name ?? '', trim: true, max_length: 240, text_editor: {} }], {}, { allow_unchanged: false, lead: t('a_short_name_for_your_team_used_in_your_calendar_reservations_and') })
    case 'guests': return form(t('number_of_guests'), base, [number('stay.max_guests', t('guests'), stay.max_guests, 1, 99)], {}, { lead: t('how_many_guests_can_stay_comfortably') })
    case 'availability': case 'cancellation/standard': case 'cancellation/long-term': case 'cancellation/additional':
      return stayRulesLeaf({ slug, productId, organizationId: product.organization_id, updatedAt: product.updated_at, stay, mapped, syncs, locale, screen })
    case 'rooms': {
      const bedrooms = stay.photo_rooms.filter(room => room.type === 'bedroom')
      const bedTypes = stayBedTypes(locale)
      const roomTypes = stayPhotoRoomTypes(locale)
      return form(t('rooms_and_beds'), base, [number('stay.bedrooms', t('bedrooms'), stay.bedrooms, 0, 50, { optional: true }),
        number('stay.beds', t('beds'), stay.beds, 0, 1000, { optional: true }), number('stay.bathrooms', t('bathrooms'), stay.bathrooms, 0, 50, { optional: true })], {}, {
        allow_unchanged: false, lead: t('stay_bedroom_arrangements'),
        rows: [
          ...bedrooms.map(room => link(room.id, stayPhotoRoomName(room, stay.photo_rooms, roomTypes.bedroom.label),
            room.sleeping_arrangements === null ? t('add_details') : room.sleeping_arrangements.map(bed => `${bed.count} ${bedTypes[bed.type].label}`).join(', ') || t('no_beds_in_this_room'),
            `${base}/photo/rooms/${encodeURIComponent(room.id)}/beds`)),
          link('photo-rooms', t('add_a_room_or_space'), '', `${base}/photo/rooms/add`),
        ],
      })
    }
    case 'additional-rules':
      return form(t('additional_rules'), base, [{ key: 'details.house_rules', label: t('additional_rules'), kind: 'textarea', value: typeof product.details.house_rules === 'string' ? product.details.house_rules : '',
        optional: true, empty_as_null: true, max_length: PRODUCT_LIMITS.description, text_editor: {}, placeholder: t('additional_rules_placeholder') }], { details_mode: 'merge' }, { allow_unchanged: false })
    case 'cancellation':
      return { title: t('cancellation_policy'), presentation: dashboardPresentation, fields: [], back_to: base, row_style: 'cards', rows: stayCancellationRows(slug, productId, locale, stay) }
  }
  if (safety) {
    const id = screen.slice('guest-safety/'.length)
    const sections = staySafetySections(locale)
    if (!Object.hasOwn(sections, id)) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
    const group = sections[id as StaySafetySection]
    const flags = staySafetyFields(locale), details = staySafetyDetailFields(locale)
    const unset = (detail: string) => ({ [detail]: null })
    const text = (key: string, label: string, hint: string, showWhen?: string): CatalogField => ({ key: `details.${key}`, label, kind: 'textarea', value: typeof product.details[key as 'special_safety_considerations'] === 'string' ? String(product.details[key as 'special_safety_considerations']) : '',
      optional: true, empty_as_null: true, max_length: STAY_SAFETY_DETAILS_LIMIT, hint, ...showWhen ? { visible_when: [{ field: showWhen, values: ['yes'] }] } : {} })
    const state = (value: unknown) => value === true ? 'yes' : value === false ? 'no' : 'unset'
    const fields: CatalogField[] = group.fields.flatMap((flag): CatalogField[] => {
      const field = flags[flag]
      return [{ key: `details.${flag}`, label: field.name, hint: field.description, kind: 'radio', value: state(product.details[flag]), pair: { none: 'unset' }, choices: [
        { value: 'no', label: t('no'), icon: 'i-lucide-x', body: { [flag]: false, ...unset(field.detailsKey) } }, { value: 'yes', label: t('yes'), icon: 'i-lucide-check', body: { [flag]: true } }, { value: 'unset', label: t('not_set'), body: { [flag]: null, ...unset(field.detailsKey) } }] },
        text(field.detailsKey, details[field.detailsKey].name, details[field.detailsKey].description, `details.${flag}`)]
    })
    if ('textKey' in group) fields.push(text(group.textKey, details[group.textKey].name, details[group.textKey].description))
    if (id === 'devices') STAY_ALARM_AMENITIES.forEach((code, index) => {
      const alarm = stayAmenities(locale)[code], detail = STAY_ALARM_DETAIL_KEYS[code], answer = stayAmenityAvailability(stay.amenity_answers, code)
      const key = `stay.amenity_answers.${index}.available`
      fields.push({ key, label: alarm.label, hint: alarm.description, kind: 'radio', value: state(answer), pair: { none: 'unset' }, choices: [
        { value: 'no', label: t('no'), icon: 'i-lucide-x', body: { code, available: false } }, { value: 'yes', label: t('yes'), icon: 'i-lucide-check', body: { code, available: true } },
        { value: 'unset', label: t('not_set'), body: { code, available: null } }] })
      fields.push(text(detail, details[detail].name, details[detail].description, key))
    })
    return form(group.label, `${base}/guest-safety`, fields, { details_mode: 'merge' })
  }
  const keys: readonly string[] = screen.startsWith('location/') ? STAY_LOCATION_DETAIL_KEYS : STAY_DESCRIPTION_DETAIL_KEYS
  const fields = productDetailFields('stay', locale).filter(field => keys.includes(field.key))
  if (screen === 'description') {
    const preview = (id: string, label: string, value: unknown): CatalogRow => ({
      ...link(id, label, typeof value === 'string' && value.trim() ? value : t('nothing_written_yet'), `${base}/description/${id}`), summary_lines: 2,
    })
    return { title: t('description'), presentation: dashboardPresentation, fields: [], back_to: base, rows: [
      preview('listing-description', t('listing_description'), product.description),
      preview('tagline', t('short_introduction'), product.details.tagline),
      ...fields.map(field => preview(field.key, field.name, product.details[field.key]))] }
  }
  if (section === 'listing-description' && screen.startsWith('description/')) {
    return form(t('listing_description'), `${base}/description`, [{ key: 'description', label: t('listing_description'), kind: 'textarea', value: product.description ?? '', max_length: PRODUCT_LIMITS.description, text_editor: { counted: true }, placeholder: t('listing_description_placeholder') }], {}, { allow_unchanged: false })
  }
  if (section === 'tagline' && screen.startsWith('description/')) return form(t('short_introduction'), `${base}/description`, [{ key: 'details.tagline', label: t('short_introduction'), kind: 'text', value: typeof product.details.tagline === 'string' ? product.details.tagline : '', optional: true, empty_as_null: true, text_editor: {} }], { details_mode: 'merge' })
  const field = fields.find(entry => entry.key === section)
  if (!field) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
  const value = product.details[field.key]
  return form(field.name, base, [{ key: `details.${field.key}`, label: field.name, kind: 'textarea', value: typeof value === 'string' ? value : '', optional: true, empty_as_null: true, max_length: PRODUCT_LIMITS.description, text_editor: {},
    placeholder: field.key === 'neighborhood_description' ? t('neighborhood_description_placeholder') : field.key === 'getting_around' ? t('getting_around_placeholder') : field.description }], { details_mode: 'merge' }, { allow_unchanged: false })
}


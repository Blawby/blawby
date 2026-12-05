import { HTTPError, type H3Event } from 'nitro'
import { getDashboardMemberContext, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { prepareStayHomeDocument, stayAccessFor } from '~/server/domain/stays'
import { readBookingScreen } from '~/server/utils/booking-screen'
import { loadDashboardProduct } from '~/server/utils/dashboard-editor-resources'
import { STAY_ARRIVAL_TEXT_LIMITS } from '~/shared/stay-arrival'
import { stayCancellationPolicies, stayCheckInMethods, stayListingTypes, stayLongTermCancellationPolicies, stayPropertySizeUnits, stayPropertyTypeGroups, stayPropertyTypes } from '~/shared/stay-listing'
import { MAX_STAY_NIGHTS, STAY_DIRECT_DISCOUNTS } from '~/shared/bookings'
import { productDetailFields, STAY_DESCRIPTION_DETAIL_KEYS, STAY_LOCATION_DETAIL_KEYS, STAY_QUIET_HOUR_TIMES, stayHouseRuleToggles } from '~/shared/product-details'
import { stayCheckInWindow } from '~/shared/stay-arrival'
import { STAY_SAFETY_DETAILS_LIMIT, stayAlarmLines, staySafetyDetailFields, staySafetyFields, staySafetyLines, staySafetySections, type StaySafetySection } from '~/shared/stay-safety'
import { stayAmenities, stayAmenityGroups, STAY_ALARM_AMENITIES, STAY_ALARM_DETAIL_KEYS, stayAmenityAvailability } from '~/shared/stay-listing'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { listingScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

/** The screens under a stay listing's editor, composed from the one stay home read and saved through the stay home operation. */
export async function readListingScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument> {
  const document = await readBookingScreen(event, slug, productId, screen) ?? await readProductScreen(event, slug, productId, screen)
  if (document) return document
  const plan = prepareStayHomeDocument(productId)
  const { env, organization, rows } = await readDashboardMemberResources(event, { slug }, plan.queries)
  const access = await stayAccessFor(memberAccessPrincipal(organization, { env, event }))
  const home = plan.read(rows)
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const commit = (to: string, base?: Record<string, unknown>) => access.manage
    ? { kind: 'submit_request' as const, path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH' as const, return_to: to, ...(base ? { base } : {}) } : undefined
  const form = (title: string, to: string, fields: CatalogField[], extra: Partial<CatalogScreenDocument> = {}, base?: Record<string, unknown>): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields: fields.map(field => ({ ...field, disabled: !access.manage || field.disabled })), save_label: t('save'), cancel_label: t('cancel'),
    desktop_cancel: true, commit: commit(to, base), ...extra,
  })
  const text = (key: keyof typeof STAY_ARRIVAL_TEXT_LIMITS, label: string, kind: 'text' | 'textarea') =>
    ({ key, label, kind, value: home[key] ?? '', optional: true, empty_as_null: true, max_length: STAY_ARRIVAL_TEXT_LIMITS[key] } satisfies CatalogField)
  const methods = stayCheckInMethods(locale)
  const checkIn = `${base}/check-in-method`
  switch (screen) {
    case 'price': {
      if (!isCurrencyCode(home.currency)) throw new Error('Unsupported organization currency')
      const digits = currencyFractionDigits(home.currency)
      const major = (minor: number | null | undefined) => minor === null || minor === undefined ? '' : (minor / 10 ** digits).toFixed(digits)
      const rules = home.calendar_rules
      return form(t('nightly_price'), base, [
        { key: 'base_price_minor', label: platformText(locale, 'cms.per_night_value_1', { value_1: home.currency }), kind: 'money', value: major(home.base_price_minor), optional: true, minor_digits: digits },
        { key: 'calendar_rules.weekend_price_minor', label: platformText(locale, 'cms.weekend_price_value_1', { value_1: home.currency }), kind: 'money', value: major(rules?.weekend_price_minor), optional: true, minor_digits: digits,
          hint: t('friday_and_saturday_nights'), placeholder: t('same_as_base_price') },
        ...(Object.entries(STAY_DIRECT_DISCOUNTS) as Array<[keyof typeof STAY_DIRECT_DISCOUNTS, (typeof STAY_DIRECT_DISCOUNTS)[keyof typeof STAY_DIRECT_DISCOUNTS]]>).map(([key, discount]): CatalogField =>
          ({ key: `calendar_rules.direct_discounts.${key}`, label: discount.label, kind: 'number', value: String(rules?.direct_discounts?.[key] ?? ''), optional: true, min: 1, max: 99, hint: discount.detail })),
      ], { rows: [{ id: 'open-nightly-calendar', label: t('open_nightly_calendar'), summary: '', to: `/dashboard/${encodeURIComponent(slug)}/calendar?product_id=${encodeURIComponent(productId)}` }] },
      rules?.day_of_week_min_nights ? { calendar_rules: { day_of_week_min_nights: rules.day_of_week_min_nights } } : undefined)
    }
    case 'wifi':
      return form(t('wifi_details'), base, [text('wifi_network', t('wifi_network'), 'text'), text('wifi_password', t('wifi_password'), 'text')])
    case 'house-manual': return form(t('house_manual'), base, [text('house_manual', t('house_manual'), 'textarea')])
    case 'directions': return form(t('directions'), base, [text('directions', t('directions'), 'textarea')])
    case 'check-in-method/instructions': return form(t('check_in_instructions'), checkIn, [text('check_in_instructions', t('check_in_instructions'), 'textarea')])
    case 'check-in-method/method':
      return form(t('check_in_method'), checkIn, [{ key: 'check_in_method', label: t('check_in_method'), kind: 'radio', value: home.check_in_method ?? '',
        choices: Object.entries(methods).map(([value, method]) => ({ value, label: method.label, description: method.description, icon: method.icon })) }])
    case 'check-in-method': {
      const method = home.check_in_method ? methods[home.check_in_method] : null
      const row = (id: string, label: string, summary: string, empty: boolean, to: string): CatalogRow =>
        ({ id, label, summary, to, ...(access.manage ? { value: empty ? t('add') : t('edit') } : {}), document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to.slice(base.length + 1)) } })
      return { title: t('check_in_method'), presentation: dashboardPresentation, fields: [], back_to: base, rows: [
        row('check-in-method-choice', method?.label ?? t('how_will_guests_get_inside'), method?.description ?? '', !method, `${checkIn}/method`),
        row('check-in-instructions', t('check_in_instructions'), home.check_in_instructions ?? t('add_the_details_guests_need_to_get_inside'), !home.check_in_instructions, `${checkIn}/instructions`),
      ] }
    }
  }
  throw new HTTPError({ statusCode: 404, message: 'Listing screen not found' })
}

const PRODUCT_SCREENS = new Set(['internal-name', 'amenities', 'property-type', 'security-deposit', 'arrival-time', 'house-rules', 'house-rules/arrival-time', 'guests', 'availability', 'rooms', 'additional-rules', 'cancellation', 'cancellation/standard', 'cancellation/long-term'])

/** The leaves that save the stay's own fields or details through the one product operation. */
async function readProductScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument | null> {
  const section = screen.startsWith('description/') ? screen.slice('description/'.length) : screen.startsWith('location/') ? screen.slice('location/'.length) : null
  const safety = screen === 'guest-safety' || screen.startsWith('guest-safety/')
  if (!PRODUCT_SCREENS.has(screen) && !section && !safety) return null
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const { product } = await loadDashboardProduct(event, { slug }, null, productId, { editor: true })
  const stay = product.stay
  if (product.kind !== 'stay' || !stay) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found' })
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const form = (title: string, to: string, fields: CatalogField[], write: Record<string, unknown> = {}, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields, save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...extra,
    commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}`, method: 'PATCH',
      base: { updated_at: product.updated_at, ...write }, return_to: to },
  })
  const number = (key: string, label: string, value: number | null, min: number, max: number, extra: Partial<CatalogField> = {}): CatalogField =>
    ({ key, label, kind: 'number', value: value === null ? '' : String(value), min, max, ...extra })
  const policyChoices = (policies: Record<string, { label: string; terms: readonly string[] }>) => Object.entries(policies).map(([value, policy]) => ({ value, label: policy.label, description: policy.terms.join('\n') }))
  const policyLabel = (policies: Record<string, { label: string }>, value: string | null) => value ? policies[value]?.label ?? '' : t('not_set')
  const link = (id: string, label: string, summary: string, to: string): CatalogRow =>
    ({ id, label, summary, to, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to.slice(base.length + 1)) } })
  switch (screen) {
    case 'security-deposit': {
      const currency = (await getDashboardMemberContext(event, { organizationSlug: slug })).organization.default_currency
      if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
      const digits = currencyFractionDigits(currency)
      const major = stay.deposit_minor === null || stay.deposit_minor === undefined ? '' : (stay.deposit_minor / 10 ** digits).toFixed(digits)
      return form(t('security_deposit'), base, [{ key: 'stay.deposit_minor', label: platformText(locale, 'cms.amount_value_1', { value_1: currency }), kind: 'money', value: major, optional: true, minor_digits: digits, hint: t('leave_empty_for_none') }], {},
        { lead: t('the_refundable_deposit_each_new_stay_asks_for_you_receive_keep_part') })
    }
    case 'arrival-time': case 'house-rules/arrival-time':
      return form(t('check_in_checkout'), screen === 'arrival-time' ? base : `${base}/house-rules`, [
        { key: 'stay.check_in_time', label: `${t('check_in_window')} · ${t('start_time')}`, kind: 'time', value: stay.check_in_time ?? '', optional: true, empty_as_null: true, placeholder: 'HH:MM' },
        { key: 'stay.check_in_end_time', label: `${t('check_in_window')} · ${t('end_time')}`, kind: 'time', value: stay.check_in_end_time ?? '', optional: true, empty_as_null: true, placeholder: 'HH:MM' },
        { key: 'stay.check_out_time', label: `${t('checkout')} · ${t('time')}`, kind: 'time', value: stay.check_out_time ?? '', optional: true, empty_as_null: true, placeholder: 'HH:MM' }])
    case 'house-rules': {
      const rules = Object.entries(stayHouseRuleToggles(locale))
      const state = (value: unknown) => value === true ? 'yes' : value === false ? 'no' : 'unset'
      const fields: CatalogField[] = rules.flatMap(([key, rule]): CatalogField[] => {
        const quiet: Record<string, null> = key === 'quiet_hours' ? { quiet_hours_start: null, quiet_hours_end: null } : {}
        return [{ key: `details.${key}`, label: rule.name, kind: 'radio', value: state(product.details[key as keyof typeof product.details]), choices: [
          { value: 'yes', label: t('yes'), body: { [key]: true } }, { value: 'no', label: t('no'), body: { [key]: false, ...quiet } }, { value: 'unset', label: t('not_set'), body: { [key]: null, ...quiet } }] },
        ...key === 'quiet_hours' ? ['quiet_hours_start', 'quiet_hours_end'].map((time): CatalogField => ({ key: `details.${time}`, label: time === 'quiet_hours_start' ? t('start_time') : t('end_time'), kind: 'select',
          value: typeof product.details[time as 'quiet_hours_start'] === 'string' ? String(product.details[time as 'quiet_hours_start']) : '', visible_when: [{ field: 'details.quiet_hours', values: ['yes'] }],
          choices: STAY_QUIET_HOUR_TIMES.map(value => ({ value, label: value })) })) : []]
      })
      fields.push(number('stay.max_guests', t('number_of_guests'), stay.max_guests, 1, 99))
      return form(t('house_rules'), base, fields, { details_mode: 'merge' }, { rows: [
        link('arrival-time', t('check_in_checkout'), `${stayCheckInWindow(stay.check_in_time, stay.check_in_end_time)} · ${stay.check_out_time ?? t('checkout_time_not_set')}`, `${base}/house-rules/arrival-time`),
        link('additional-rules', t('additional_rules'), typeof product.details.house_rules === 'string' ? product.details.house_rules : t('add_details'), `${base}/house-rules/additional-rules`)] })
    }
    case 'property-type': {
      const groups = Object.entries(stayPropertyTypeGroups(locale)), types = stayPropertyTypes(locale)
      const unset = { value: '', label: t('not_set') }
      return form(t('property_type'), base, [
        { key: 'stay.property_type', label: t('property_type'), kind: 'select', value: stay.property_type ?? '', choices: [{ ...unset, body: { property_type: null, property_type_group: null } },
          ...groups.flatMap(([group, entry]) => entry.types.map(type => ({ value: type, label: `${entry.label} · ${types[type].label}`, description: types[type].description, body: { property_type: type, property_type_group: group } })))] },
        { key: 'stay.listing_type', label: t('listing_type'), kind: 'select', value: stay.listing_type ?? '', optional: true, empty_as_null: true,
          choices: [unset, ...Object.entries(stayListingTypes(locale)).map(([value, entry]) => ({ value, label: entry.label, description: entry.description }))] },
        number('stay.total_floors', t('how_many_floors_in_the_building'), stay.total_floors, 1, 999, { optional: true }),
        number('stay.listing_floor', t('which_floor_is_the_listing_on'), stay.listing_floor, 1, 999, { optional: true }),
        number('stay.year_built', t('year_built'), stay.year_built, 1, 9999, { optional: true }),
        number('stay.property_size', t('property_size'), stay.property_size, 0, 1_000_000, { optional: true, hint: t('the_amount_of_indoor_space_that_s_available_to_guests') }),
        { key: 'stay.property_size_unit', label: t('size_unit'), kind: 'select', value: stay.property_size_unit ?? '', optional: true, empty_as_null: true,
          choices: [unset, ...Object.entries(stayPropertySizeUnits(locale)).map(([value, entry]) => ({ value, label: entry.label }))] }])
    }
    case 'guest-safety': {
      const sections = staySafetySections(locale)
      return { title: t('guest_safety'), lead: t('these_safety_details_appear_on_your_listing'), presentation: dashboardPresentation, fields: [], back_to: base, rows: (Object.keys(sections) as StaySafetySection[]).map(id => {
        const lines = [...staySafetyLines(product.details, { section: id, includeNo: true }, locale), ...id === 'devices' ? stayAlarmLines(stay.amenity_answers, product.details, undefined, locale) : []]
        return link(id, sections[id].label, lines.join('\n') || t('not_provided'), `${base}/guest-safety/${id}`)
      }) }
    }
    case 'amenities': {
      const amenities = stayAmenities(locale)
      const choices = Object.values(stayAmenityGroups(locale)).flatMap(group => group.amenities.map(code => ({ value: code, label: amenities[code].label, group: group.label })))
      return form(t('amenities'), base, [{ key: 'stay.amenities', label: t('amenities'), kind: 'tags', value: '', values: [...stay.amenities], choices, placeholder: t('search_amenities') }], {},
        { lead: t('you_ve_added_these_to_your_listing_so_far') })
    }
    case 'internal-name': return form(t('internal_name'), base, [{ key: 'stay.internal_name', label: t('internal_name'), kind: 'text', value: stay.internal_name ?? '', trim: true, max_length: 240 }], {}, { lead: t('a_short_name_for_your_team_used_in_your_calendar_reservations_and') })
    case 'guests': return form(t('number_of_guests'), base, [number('stay.max_guests', t('guests'), stay.max_guests, 1, 99)], {}, { lead: t('how_many_guests_can_stay_comfortably') })
    case 'availability':
      return form(t('availability'), base, [number('stay.min_nights', t('default_minimum_nights'), stay.min_nights, 1, MAX_STAY_NIGHTS, { hint: t('date_specific_minimums_take_precedence_over_this_default') })], {},
        { lead: t('set_the_listing_s_default_minimum_stay'), rows: [{ id: 'open-nightly-calendar', label: t('open_nightly_calendar'), icon: 'i-lucide-calendar-days', to: `/dashboard/${encodeURIComponent(slug)}/calendar?product_id=${encodeURIComponent(productId)}` }] })
    case 'rooms':
      return form(t('rooms_and_beds'), base, [number('stay.bedrooms', t('bedrooms'), stay.bedrooms, 0, 50, { optional: true }), number('stay.beds', t('beds'), stay.beds, 0, 1000, { optional: true }),
        number('stay.bathrooms', t('bathrooms'), stay.bathrooms, 0, 50, { optional: true })], {}, { lead: t('set_the_number_of_bedrooms_beds_and_bathrooms_available_to_guests') })
    case 'additional-rules':
      return form(t('additional_rules'), base, [{ key: 'details.house_rules', label: t('additional_rules'), kind: 'textarea', value: typeof product.details.house_rules === 'string' ? product.details.house_rules : '',
        optional: true, empty_as_null: true, max_length: PRODUCT_LIMITS.description }], { details_mode: 'merge' })
    case 'cancellation/standard': case 'cancellation/long-term': {
      const short = screen === 'cancellation/standard'
      const policies = short ? stayCancellationPolicies(locale) : stayLongTermCancellationPolicies(locale)
      return form(short ? t('short_term_stays') : t('long_term_stays'), `${base}/cancellation`, [{ key: short ? 'stay.cancellation_policy' : 'stay.long_term_cancellation_policy', label: short ? t('short_term_cancellation_policy') : t('long_term_cancellation_policy'),
        kind: 'radio', value: (short ? stay.cancellation_policy : stay.long_term_cancellation_policy) ?? '', choices: policyChoices(policies) }], {}, { lead: short ? t('for_less_than_28_nights') : t('for_28_nights_or_more') })
    }
    case 'cancellation': {
      const row = (id: string, label: string, detail: string, selected: string, to: string): CatalogRow =>
        ({ id, label, summary: detail, value: selected, to, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to.slice(base.length + 1)) } })
      return { title: t('cancellation_policy'), presentation: dashboardPresentation, fields: [], back_to: base, rows: [
        row('standard', t('short_term_stays'), t('for_less_than_28_nights'), policyLabel(stayCancellationPolicies(locale), stay.cancellation_policy), `${base}/cancellation/standard`),
        row('long-term', t('long_term_stays'), t('for_28_nights_or_more'), policyLabel(stayLongTermCancellationPolicies(locale), stay.long_term_cancellation_policy), `${base}/cancellation/long-term`),
      ] }
    }
  }
  if (safety) {
    const id = screen.slice('guest-safety/'.length)
    const sections = staySafetySections(locale)
    if (!Object.hasOwn(sections, id)) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found' })
    const group = sections[id as StaySafetySection]
    const flags = staySafetyFields(locale), details = staySafetyDetailFields(locale)
    const unset = (detail: string) => ({ [detail]: null })
    const text = (key: string, label: string, hint: string, showWhen?: string): CatalogField => ({ key: `details.${key}`, label, kind: 'textarea', value: typeof product.details[key as 'special_safety_considerations'] === 'string' ? String(product.details[key as 'special_safety_considerations']) : '',
      optional: true, empty_as_null: true, max_length: STAY_SAFETY_DETAILS_LIMIT, hint, ...showWhen ? { visible_when: [{ field: showWhen, values: ['yes'] }] } : {} })
    const state = (value: unknown) => value === true ? 'yes' : value === false ? 'no' : 'unset'
    const fields: CatalogField[] = group.fields.flatMap((flag): CatalogField[] => {
      const field = flags[flag]
      return [{ key: `details.${flag}`, label: field.name, hint: field.description, kind: 'radio', value: state(product.details[flag]), choices: [
        { value: 'yes', label: t('yes'), body: { [flag]: true } }, { value: 'no', label: t('no'), body: { [flag]: false, ...unset(field.detailsKey) } }, { value: 'unset', label: t('not_set'), body: { [flag]: null, ...unset(field.detailsKey) } }] },
        text(field.detailsKey, details[field.detailsKey].name, details[field.detailsKey].description, `details.${flag}`)]
    })
    if ('textKey' in group) fields.push(text(group.textKey, details[group.textKey].name, details[group.textKey].description))
    if (id === 'devices') STAY_ALARM_AMENITIES.forEach((code, index) => {
      const alarm = stayAmenities(locale)[code], detail = STAY_ALARM_DETAIL_KEYS[code], answer = stayAmenityAvailability(stay.amenity_answers, code)
      const key = `stay.amenity_answers.${index}.available`
      fields.push({ key, label: alarm.label, hint: alarm.description, kind: 'radio', value: state(answer), choices: [
        { value: 'yes', label: t('yes'), body: { code, available: true } }, { value: 'no', label: t('no'), body: { code, available: false } },
        { value: 'unset', label: t('not_set'), body: { code, available: null } }] })
      fields.push(text(detail, details[detail].name, details[detail].description, key))
    })
    return form(group.label, `${base}/guest-safety`, fields, { details_mode: 'merge' })
  }
  const keys: readonly string[] = screen.startsWith('location/') ? STAY_LOCATION_DETAIL_KEYS : STAY_DESCRIPTION_DETAIL_KEYS
  const fields = productDetailFields('stay', locale).filter(field => keys.includes(field.key))
  if (section === 'listing-description' && screen.startsWith('description/')) {
    const tagline = productDetailFields('stay', locale).find(field => field.key === 'tagline')
    return form(t('listing_description'), base, [{ key: 'description', label: t('listing_description'), kind: 'textarea', value: product.description ?? '', max_length: PRODUCT_LIMITS.description, remaining_label: t('available') },
      ...tagline ? [{ key: 'details.tagline', label: t('short_introduction'), kind: 'text' as const, value: typeof product.details.tagline === 'string' ? product.details.tagline : '', optional: true, empty_as_null: true as const, hint: t('optional') }] : []],
      { details_mode: 'merge' })
  }
  const field = fields.find(entry => entry.key === section)
  if (!field) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found' })
  const value = product.details[field.key]
  return form(field.name, base, [{ key: `details.${field.key}`, label: field.name, kind: 'textarea', value: typeof value === 'string' ? value : '', optional: true, empty_as_null: true, max_length: PRODUCT_LIMITS.description }], { details_mode: 'merge' })
}

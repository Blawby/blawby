import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { prepareDashboardProductRead } from '~/server/utils/dashboard-editor-resources'
import { MAP_STYLE } from '~/server/utils/stay-setup-screen'
import { prepareStayHomeCore, stayAccessFor, type StayAccess } from '~/server/domain/stays'
import { stayCheckoutTasks, stayCheckInMethods, type StayCheckoutTask } from '~/shared/stay-listing'
import { STAY_CHECKOUT_DETAILS_LIMIT, isStayCheckoutTask, STAY_ARRIVAL_TEXT_LIMITS } from '~/shared/stay-arrival'
import { STAY_EXTRA_PERSON_PRICE, STAY_PRICING_RULE_TYPES, STAY_STANDARD_FEE_TYPES, type StayStandardFeeType } from '~/shared/bookings'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { projectPublicLocation } from '~/shared/location-sharing'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { listingScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

type StayHomeRead = ReturnType<ReturnType<typeof prepareStayHomeCore>['read']>
type ListingRead = Awaited<ReturnType<ReturnType<typeof prepareDashboardProductRead>['read']>>

const STAY_HOME_LEAVES = new Set(['location/pin', 'location/sharing', 'wifi', 'house-manual', 'directions', 'check-in-method', 'check-in-method/instructions', 'check-in-method/method'])

/** A home's arrival and location leaves, read from the home's settings statement and saved through the stay home operation. */
export function stayHomeScreenPane(event: H3Event, slug: string, productId: string, screen: string): MemberPane<CatalogScreenDocument> | null {
  if (!STAY_HOME_LEAVES.has(screen) && screen !== 'checkout-instructions' && !screen.startsWith('checkout-instructions/')) return null
  const plan = prepareStayHomeCore(productId)
  // Location sharing previews the listing's saved location as guests would see it.
  const listing = screen === 'location/sharing' ? prepareDashboardProductRead(productId) : null
  return { slug, statements: [...plan.queries, ...listing?.queries ?? []], read: async resources => {
    const access = await stayAccessFor(memberAccessPrincipal(resources.organization, { env: resources.env, event }))
    const home = plan.read(resources.rows)
    const sharing = listing ? await listing.read(resources.rows.slice(plan.queries.length), { ...resources, locale: applicationLocale(event) }, null) : undefined
    return stayHomeScreen(event, slug, productId, screen, home, access, sharing)
  } }
}

/** The leaf `screen` of a home, from its stay home read. */
function stayHomeScreen(event: H3Event, slug: string, productId: string, screen: string, home: StayHomeRead, access: StayAccess, sharing?: ListingRead): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const form = stayHomeForm(slug, productId, access, t)
  const text = (key: keyof typeof STAY_ARRIVAL_TEXT_LIMITS, label: string, kind: 'text' | 'textarea') =>
    ({ key, label, kind, value: home[key] ?? '', optional: true, empty_as_null: true, max_length: STAY_ARRIVAL_TEXT_LIMITS[key] } satisfies CatalogField)
  const methods = stayCheckInMethods(locale)
  const checkIn = `${base}/check-in-method`
  const tasks = stayCheckoutTasks(locale)
  const checkout = `${base}/checkout-instructions`
  const instructions = home.checkout_instructions
  const taskRow = (task: StayCheckoutTask, summary: string, to: string): CatalogRow =>
    ({ id: task, label: tasks[task].label, summary, icon: tasks[task].icon, to, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to.slice(base.length + 1)) } })
  if (screen === 'checkout-instructions') {
    const room = access.manage && instructions.length < Object.keys(tasks).length
    return { title: t('checkout_instructions'), presentation: dashboardPresentation, fields: [], back_to: base, lead: t('explain_what_s_essential_for_guests_to_do_before_they_leave'),
      ...(instructions.length ? {} : { empty_title: t('no_checkout_instructions_added_yet_6ad9f6'), empty_illustration: '/images/empty-states/tasks.webp' }),
      rows: [...instructions.map(entry => taskRow(entry.task, entry.details ?? '', `${checkout}/${entry.task}`)),
        ...(room ? [{ id: 'add', label: t('add_instructions'), summary: '', icon: 'i-lucide-plus', to: `${checkout}/add`, document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, 'checkout-instructions/add') } }] : [])] }
  }
  if (screen === 'checkout-instructions/add') {
    const open = (Object.keys(tasks) as StayCheckoutTask[]).filter(task => !instructions.some(entry => entry.task === task))
    return { title: t('choose_an_instruction'), presentation: dashboardPresentation, fields: [], back_to: checkout, rows: open.map(task => taskRow(task, '', `${checkout}/${task}`)),
      ...(open.length ? {} : { empty_title: t('all_checkout_instructions_have_been_added'), empty_illustration: '/images/empty-states/tasks.webp' }) }
  }
  if (screen.startsWith('checkout-instructions/')) {
    const task = screen.slice('checkout-instructions/'.length)
    if (!isStayCheckoutTask(task)) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found' })
    const existing = instructions.findIndex(entry => entry.task === task)
    const index = existing === -1 ? instructions.length : existing
    const others = instructions.filter(entry => entry.task !== task)
    return form(tasks[task].label, checkout, [{ key: `checkout_instructions.${index}.details`, label: tasks[task].label, kind: 'textarea', value: instructions[existing]?.details ?? '', max_length: STAY_CHECKOUT_DETAILS_LIMIT,
      placeholder: t(task === 'additional' ? 'describe_your_request' : 'add_details_optional'), ...(task === 'additional' ? {} : { optional: true, empty_as_null: true }) }],
    { rows: existing === -1 || !access.manage ? [] : [{ id: 'remove', label: t('remove_instruction'), summary: '', icon: 'i-lucide-trash-2', action: { kind: 'request', label: t('remove_instruction'),
      requests: [{ path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH', body: { checkout_instructions: others } }],
      confirm: { title: t('remove_instruction'), detail: tasks[task].label, confirm_label: t('remove_instruction'), cancel_label: t('cancel') } } }] },
    { checkout_instructions: existing === -1 ? [...instructions, { task }] : instructions })
  }
  switch (screen) {
    case 'location/pin': {
      const saved = home.latitude !== null && home.longitude !== null ? JSON.stringify({ latitude: home.latitude, longitude: home.longitude }) : ''
      return form(t('saved_location_pin'), `${base}/location`, [{ key: 'pin', label: t('saved_location_pin'), kind: 'pin', value: saved, pin: { target: '', interactive: true, style_url: MAP_STYLE,
        move_label: t('map_move_it_to_place_the_pin'), loading_label: t('loading_map'), failed_label: t('the_map_could_not_load'), lookup_failed_label: t('could_not_locate_the_town') } }])
    }
    case 'location/sharing': {
      const { product: listing, locations } = sharing!
      const place = locations?.find(entry => entry.id === listing.stay?.location_id)
      if (!place) throw new Error(t('the_listing_s_saved_location_could_not_be_found'))
      // What each choice would show guests, projected the way the public page projects it.
      const preview = (mode: 'general' | 'specific') => {
        const shown = projectPublicLocation(place, { is_stay_location: 1, stay_map_sharing: mode })
        return { embed_url: shown.map_embed_url ?? null, title: t(shown.public_area?.approximate ? 'general_location_preview' : 'specific_location_preview'),
          caption: mode === 'specific' && !shown.public_area?.center ? t('add_a_map_pin_to_show_your_home_s_specific_location_until') : t(shown.public_area?.approximate ? 'your_listing_shows_the_approximate_area_your_exact_pin_and_street_address' : 'your_listing_shows_a_precise_pin_your_street_address_stays_private') }
      }
      return form(t('location_sharing'), `${base}/location`, [{ key: 'stay_map_sharing', label: t('location_sharing'), kind: 'radio', value: home.stay_map_sharing,
        map_preview: { previews: { general: preview('general'), specific: preview('specific') }, empty: t('add_an_address_or_map_pin_to_preview_the_location_guests_will') }, choices: [
        { value: 'general', label: t('show_general_location') },
        { value: 'specific', label: t('show_specific_location'), description: t('show_a_precise_pin_on_your_public_map_your_street_address_stays') }] }],
        { lead: platformText(locale, 'cms.every_place_to_stay_at_value_1_uses_this_setting', { value_1: place.title }) })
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

/** A form saved through the stay home operation, disabled for a member who can't manage the home. */
function stayHomeForm(slug: string, productId: string, access: StayAccess, t: (key: string) => string) {
  const commit = (to: string, base?: Record<string, unknown>) => access.manage
    ? { kind: 'submit_request' as const, path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH' as const, return_to: to, ...(base ? { base } : {}) } : undefined
  return (title: string, to: string, fields: CatalogField[], extra: Partial<CatalogScreenDocument> = {}, base?: Record<string, unknown>): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields: fields.map(field => ({ ...field, disabled: !access.manage || field.disabled })), save_label: t('save'), cancel_label: t('cancel'),
    desktop_cancel: true, commit: commit(to, base), ...extra,
  })
}

/** A home's nightly price: its base price, weekend price and pricing rules, saved through the stay home operation. */
export function stayPriceScreen(event: H3Event, slug: string, productId: string, price: { currency: string; base_price_minor: number | null; calendar_rules: StayHomeRead['calendar_rules'] }, access: StayAccess): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const form = stayHomeForm(slug, productId, access, t)
  if (!isCurrencyCode(price.currency)) throw new Error('Unsupported organization currency')
  const digits = currencyFractionDigits(price.currency)
  const major = (minor: number | null | undefined) => minor === null || minor === undefined ? '' : (minor / 10 ** digits).toFixed(digits)
  const rules = price.calendar_rules
  const wholeAmount = (key: string, label: string, value: number | undefined, currency?: string): CatalogField => ({
    key: `calendar_rules.${key}`, label, kind: 'number', value: value == null ? '' : String(value), optional: true, placeholder: t('not_set'),
    ...(key === 'price_per_extra_person' ? { suffix: currency, figure: { step: 1 }, min: STAY_EXTRA_PERSON_PRICE.min, max: STAY_EXTRA_PERSON_PRICE.max, zero_allowed: true }
      : currency ? { suffix: currency, figure: { step: 1 }, min: 0, max: 100_000 } : { min: 1, max: 99 }),
  })
  return form(t('price_and_fees'), base, [
    { key: 'base_price_minor', label: platformText(locale, 'cms.per_night'), kind: 'money', figure: {}, suffix: price.currency, value: major(price.base_price_minor), optional: true, minor_digits: digits },
    { key: 'calendar_rules.weekend_price_minor', label: platformText(locale, 'cms.weekend_price'), kind: 'money', suffix: price.currency, value: major(rules?.weekend_price_minor), optional: true, minor_digits: digits,
      figure: {}, hint: t('friday_and_saturday_nights'), placeholder: t('same_as_base_price') },
    ...(Object.keys(STAY_STANDARD_FEE_TYPES) as StayStandardFeeType[]).map(type =>
      wholeAmount(`standard_fees.${type}`, t(type.toLowerCase()), rules?.standard_fees?.[type], price.currency)),
    wholeAmount('guests_included', t('guests_included'), rules?.guests_included),
    wholeAmount('price_per_extra_person', t('price_per_extra_person'), rules?.price_per_extra_person, price.currency),
    { key: 'calendar_rules.pricing_rules', label: t('discount_rules'), kind: 'records', optional: true,
      value: JSON.stringify((rules?.pricing_rules ?? []).map(rule => ({ rule_type: rule.rule_type, threshold_one: String(rule.threshold_one), price_change: String(rule.price_change) }))),
      records: { item_label: platformText(locale, 'cms.discount_rule_number', { value_1: '{value_1}' }), remove_label: platformText(locale, 'cms.remove_value_1', { value_1: '{value_1}' }), add_label: t('add_discount_rule'), columns: [
        { key: 'rule_type', label: t('discount_rule_type'), kind: 'choice', choices: Object.entries(STAY_PRICING_RULE_TYPES).map(([value, rule]) => ({ value, label: platformText(locale, rule.message), description: platformText(locale, rule.detail) })) },
        { key: 'threshold_one', label: t('discount_rule_threshold'), kind: 'integer' },
        { key: 'price_change', label: t('discount_rule_percent'), kind: 'integer', suffix: '%', figure: {
          range: { min: 1, max: 99, step: 1 },
          consequence: { label: platformText(locale, 'cms.value_1_per_night', { value_1: '{amount}' }), locale, currency: price.currency, base_field: 'base_price_minor', nights: 1, discount: true },
        } },
      ] } },
  ], { allow_unchanged: false, rows: [{ id: 'open-nightly-calendar', label: t('open_nightly_calendar'), summary: '', to: `/dashboard/${encodeURIComponent(slug)}/calendar?product_id=${encodeURIComponent(productId)}` }] },
  // The rules this form does not edit ride in its write, so saving prices keeps them.
  (() => { const { weekend_price_minor: _weekend, pricing_rules: _discounts, standard_fees: _fees, guests_included: _guests, price_per_extra_person: _extra, ...kept } = rules ?? {}; return Object.keys(kept).length ? { calendar_rules: kept } : undefined })())
}

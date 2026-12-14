import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, memberAccessPrincipal } from '~/server/utils/member-access'
import { mediaLinks, type LinkedMediaAsset } from '~/server/utils/private-media'
import { photoUpload } from '~/server/utils/media-mime'
import { MAX_ORDERED_MEDIA_ASSETS } from '~/shared/media-placement-contract'
import { applicationLocale } from '~/server/utils/localization'
import { prepareDashboardProductRead } from '~/server/utils/dashboard-editor-resources'
import { MAP_STYLE } from '~/server/utils/stay-setup-screen'
import { prepareStayHomeCore, stayAccessFor, type StayAccess } from '~/server/domain/stays'
import { stayCheckoutTasks, stayCheckInMethods, type StayCheckoutTask } from '~/shared/stay-listing'
import { STAY_CHECKOUT_DETAILS_LIMIT, isStayCheckoutTask, STAY_ARRIVAL_TEXT_LIMITS } from '~/shared/stay-arrival'
import { MAX_STAY_NIGHTS, STAY_EXTRA_PERSON_PRICE, STAY_PRICING_RULE_TYPES, STAY_STANDARD_FEE_TYPES, type StayPricingRule, type StayStandardFeeType } from '~/shared/bookings'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { formatMinorAmount, minorAmountToMajor } from '~/shared/prices'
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
  // The check-in instructions show the home's check-in photos; they are private, so their links are signed for this read.
  const photos = screen === 'check-in-method/instructions' ? checkInPhotosQuery(productId) : null
  return { slug, statements: [...plan.queries, ...listing?.queries ?? [], ...photos ? [photos] : []], read: async resources => {
    const access = await stayAccessFor(memberAccessPrincipal(resources.organization, { env: resources.env, event }))
    const home = plan.read(resources.rows)
    const sharing = listing ? await listing.read(resources.rows.slice(plan.queries.length), { ...resources, locale: applicationLocale(event) }, null) : undefined
    const checkInPhotos = photos ? await Promise.all((resources.rows[plan.queries.length]!.results as unknown as LinkedMediaAsset[])
      .map(async asset => ({ id: asset.id, url: (await mediaLinks(resources.env, asset, { owner_type: 'product', slot: 'check_in' })).url }))) : []
    return stayHomeScreen(event, slug, productId, screen, home, access, sharing, { organizationId: resources.organization.id, photos: checkInPhotos })
  } }
}

/** A home's check-in photos in order, as what their links are made from. */
function checkInPhotosQuery(productId: string) {
  return { query: `SELECT ma.id, ma.kind, ma.provider, ma.cloudflare_image_id, ma.public_url, ma.thumbnail_url
    FROM media_placements mp JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.status = 'active'
    WHERE mp.organization_id = ${BATCH_VIEWER.organization} AND mp.owner_type = 'product' AND mp.owner_id = ? AND mp.slot = 'check_in' AND mp.status = 'active'
    ORDER BY mp.sort_order`, params: [productId] }
}

/** The leaf `screen` of a home, from its stay home read. */
function stayHomeScreen(event: H3Event, slug: string, productId: string, screen: string, home: StayHomeRead, access: StayAccess, sharing: ListingRead | undefined,
  privatePhotos: { organizationId: string; photos: Array<{ id: string; url: string }> }): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const form = stayHomeForm(slug, productId, access, t)
  const text = (key: keyof typeof STAY_ARRIVAL_TEXT_LIMITS, label: string, kind: 'text' | 'textarea', extra: Partial<CatalogField> = {}) =>
    ({ key, label, kind, value: home[key] ?? '', optional: true, empty_as_null: true, max_length: STAY_ARRIVAL_TEXT_LIMITS[key], ...extra } satisfies CatalogField)
  // When a guest is given each part of the guide: their reservation shows it once the booking is confirmed (stays.ts showArrival),
  // and check-in instructions are also messaged the day before arrival (scheduled-guest-messages.ts planCheckInMessage).
  const shared = { hint: t('shared_with_guests_who_book_directly_once_their_booking_is_confirmed') }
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
      return form(t('wifi_details'), base, [text('wifi_network', t('wifi_network'), 'text'), text('wifi_password', t('wifi_password'), 'text', shared)])
    case 'house-manual': return form(t('house_manual'), base, [text('house_manual', t('house_manual'), 'textarea', shared)])
    case 'directions': return form(t('directions'), base, [text('directions', t('directions'), 'textarea',
      { placeholder: t('let_guests_know_how_to_get_to_your_place_include_any_tips_for_parking'), ...shared })])
    case 'check-in-method/instructions': return form(t('check_in_instructions'), checkIn, [text('check_in_instructions', t('check_in_instructions'), 'textarea',
      { hint: t('shared_with_guests_who_book_directly_once_confirmed_and_messaged_to_every_confirmed_guest') }),
      // Airbnb's Add photo beside the words: a picture of a hard-to-find door or lockbox, private to the guests who can read the instructions.
      { key: 'check_in_photo_ids', label: t('photos_5e3147'), kind: 'photos', value: '', optional: true, values: privatePhotos.photos.map(photo => photo.id), max_items: MAX_ORDERED_MEDIA_ASSETS,
        display_urls: Object.fromEntries(privatePhotos.photos.map(photo => [photo.id, photo.url])), hint: t('shared_with_guests_who_book_directly_once_their_booking_is_confirmed'),
        upload: { ...photoUpload(locale, privatePhotos.organizationId), path: `/api/editor/organizations/${encodeURIComponent(privatePhotos.organizationId)}/media/upload?check_in_product_id=${encodeURIComponent(productId)}`,
          choose_label: t('add_photo') } }])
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
export function stayHomeForm(slug: string, productId: string, access: StayAccess, t: (key: string) => string) {
  const commit = (to: string, base?: Record<string, unknown>) => access.manage
    ? { kind: 'submit_request' as const, path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH' as const, return_to: to, ...(base ? { base } : {}) } : undefined
  return (title: string, to: string, fields: CatalogField[], extra: Partial<CatalogScreenDocument> = {}, base?: Record<string, unknown>): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields: fields.map(field => ({ ...field, disabled: !access.manage || field.disabled })), save_label: t('save'), cancel_label: t('cancel'),
    desktop_cancel: true, commit: commit(to, base), ...extra,
  })
}

/** The price index and its individual editors share the home's one price and rules. */
export function stayPriceScreen(event: H3Event, slug: string, productId: string, screen: string, price: {
  currency: string; base_price_minor: number | null; calendar_rules: StayHomeRead['calendar_rules']; updated_at: string
}, access: StayAccess): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const index = `${base}/price`
  const form = stayHomeForm(slug, productId, access, t)
  const { currency } = price
  if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
  const digits = currencyFractionDigits(currency)
  const minorPerMajor = 10 ** digits
  const rules = price.calendar_rules
  const format = (amount: number) => formatMinorAmount(amount, currency, locale, 'omit_whole_fraction')
  const night = (key: string, label: string, amount: number | null, placeholder: string, hint?: string): CatalogField => ({
    key, label, kind: 'money', suffix: currency, optional: true, minor_digits: digits, placeholder, hint,
    value: amount === null ? '' : minorAmountToMajor(amount, currency),
    figure: { money: { currency, locale, caption: t('nightly_price_before_taxes', { amount: '{amount}' }) } },
  })
  const fee = (key: string, label: string, amount: number | undefined, extraGuest = false): CatalogField => ({
    key: `calendar_rules.${key}`, label, kind: 'number', value: amount === undefined ? '' : String(amount), optional: true,
    placeholder: t('not_set'), suffix: currency, figure: { step: 1, money: { currency, locale } },
    min: extraGuest ? STAY_EXTRA_PERSON_PRICE.min : 0, max: extraGuest ? STAY_EXTRA_PERSON_PRICE.max : 100_000, ...(extraGuest && { zero_allowed: true }),
  })
  const amountSummary = (amount: number | undefined) => amount === undefined ? t('not_set') : format(amount * minorPerMajor)
  const fees = Object.keys(STAY_STANDARD_FEE_TYPES) as StayStandardFeeType[]
  const fields = [
    { id: 'nightly', field: night('base_price_minor', t('per_night'), price.base_price_minor, t('not_set')),
      summary: price.base_price_minor === null ? t('not_set') : t('value_1_per_night', { value_1: format(price.base_price_minor) }) },
    { id: 'weekend', field: night('calendar_rules.weekend_price_minor', t('weekend_price'), rules?.weekend_price_minor ?? null, t('same_as_base_price'), t('friday_and_saturday_nights')),
      summary: rules?.weekend_price_minor === undefined ? t('same_as_base_price') : format(rules.weekend_price_minor) },
    ...fees.map(type => ({ id: type.toLowerCase().replace(/_/g, '-'), field: fee(`standard_fees.${type}`, t(type.toLowerCase()), rules?.standard_fees?.[type]), summary: amountSummary(rules?.standard_fees?.[type]) })),
    { id: 'guests-included', field: { key: 'calendar_rules.guests_included', label: t('guests_included'), kind: 'number' as const, optional: true,
      value: rules?.guests_included === undefined ? '' : String(rules.guests_included), min: 1, max: 99, figure: { step: 1 }, placeholder: t('not_set') },
      summary: rules?.guests_included === undefined ? t('not_set') : new Intl.NumberFormat(locale).format(rules.guests_included) },
    { id: 'extra-guest', field: fee('price_per_extra_person', t('price_per_extra_person'), rules?.price_per_extra_person, true), summary: amountSummary(rules?.price_per_extra_person) },
  ]
  const discounts = rules?.pricing_rules ?? []
  const percent = new Intl.NumberFormat(locale, { style: 'percent' })
  const discountTitle = (rule: StayPricingRule) => rule.rule_type === 'STAYED_AT_LEAST_X_DAYS' && rule.threshold_one === 7 ? t('stay_setup_weekly_discount')
    : rule.rule_type === 'STAYED_AT_LEAST_X_DAYS' && rule.threshold_one === 28 ? t('stay_setup_monthly_discount') : platformText(locale, STAY_PRICING_RULE_TYPES[rule.rule_type].message)
  const row = (id: string, label: string, summary: string, unset: boolean, path = id): CatalogRow => ({
    id, label, summary, summary_style: 'title', to: `${index}/${path}`, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, `price/${path}`) },
    ...(unset && access.manage ? { badge: { tone: 'neutral', label: t('add') } } : {}),
  })
  if (screen === 'price') return {
    title: t('price_and_fees'), presentation: dashboardPresentation, back_to: base, fields: [], row_style: 'cards',
    rows: [...fields.map(({ id, field, summary }) => row(id, field.label, summary, field.value === '')),
      ...discounts.map((rule, at) => row(`discount-${at}`, discountTitle(rule), percent.format(rule.price_change / 100), false)),
      ...(access.manage ? [row('add-discount', t('add_discount_rule'), '', false, 'discount-new')] : []),
      { id: 'open-nightly-calendar', label: t('open_nightly_calendar'), summary: '', to: `/dashboard/${encodeURIComponent(slug)}/calendar?product_id=${encodeURIComponent(productId)}` }],
  }
  const discount = /^price\/discount-(new|0|[1-9]\d*)(\/eligibility)?$/.exec(screen)
  if (discount) {
    const adding = discount[1] === 'new'
    const at = adding ? discounts.length : Number(discount[1])
    const existing = discounts[at]
    if (!existing && !adding || adding && discount[2]) throw new HTTPError({ statusCode: 404, message: 'Discount not found' })
    const rulePath = `calendar_rules.pricing_rules.${at}`
    const path = `${index}/discount-${at}`
    const title = existing ? discountTitle(existing) : t('add_discount_rule')
    const eligibility: CatalogField[] = [
      { key: `${rulePath}.rule_type`, label: t('discount_rule_type'), kind: 'select', value: existing?.rule_type ?? '',
        choices: Object.entries(STAY_PRICING_RULE_TYPES).map(([value, rule]) => ({ value, label: platformText(locale, rule.message), description: platformText(locale, rule.detail) })) },
      { key: `${rulePath}.threshold_one`, label: t('discount_rule_threshold'), kind: 'number', value: existing ? String(existing.threshold_one) : '', whole_number: true, min: 0, max: MAX_STAY_NIGHTS },
    ]
    const body = { updated_at: price.updated_at, calendar_rules: { ...rules, pricing_rules: discounts } }
    if (discount[2]) return form(t('discount_rule_type'), path, eligibility, { allow_unchanged: false }, body)
    const nights = existing?.rule_type === 'STAYED_AT_LEAST_X_DAYS' ? existing.threshold_one : 1
    const consequence = nights === 1 ? t('value_1_per_night', { value_1: '{amount}' }) : t('stay_setup_discount_estimate', { value_1: '{amount}', value_2: nights })
    const amount: CatalogField = { key: `${rulePath}.price_change`, label: title, kind: 'number', suffix: '%', whole_number: true, min: 1, max: 99,
      value: existing ? String(existing.price_change) : '', placeholder: t('not_set'), figure: {
        range: { min: 1, max: 99, step: 1 },
        consequence: { label: consequence, locale, currency, base_price_minor: price.base_price_minor, nights, discount: true },
      } }
    const rows = existing ? [
      row('eligibility', t('discount_rule_type'), platformText(locale, STAY_PRICING_RULE_TYPES[existing.rule_type].message), false, `discount-${at}/eligibility`),
      ...(access.manage ? [{ id: 'remove', label: t('remove'), action: { kind: 'request' as const, label: t('remove'), requests: [{
        path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH' as const,
        body: { ...body, calendar_rules: { ...rules, pricing_rules: discounts.filter((_, index) => index !== at) } },
      }], return_to: index } }] : []),
    ] : []
    return form(title, index, adding ? [...eligibility, amount] : [amount], { allow_unchanged: false, rows }, body)
  }
  const field = fields.find(({ id }) => screen === `price/${id}`)?.field
  if (!field) throw new HTTPError({ statusCode: 404, message: 'Price not found' })
  return form(field.label, index, [field], { allow_unchanged: false }, {
    updated_at: price.updated_at, ...(field.key.startsWith('calendar_rules.') && { calendar_rules: rules ?? {} }),
  })
}

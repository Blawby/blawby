import { CalendarDate, getDayOfWeek } from '@internationalized/date'
import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, locationAccessSql, memberAccessPrincipal } from '~/server/utils/member-access'
import { presentProductSql, type BatchQuery } from '~/server/db'
import { mediaLinks, type LinkedMediaAsset } from '~/server/utils/private-media'
import { photoUpload } from '~/server/utils/media-mime'
import { MAX_ORDERED_MEDIA_ASSETS } from '~/shared/media-placement-contract'
import { applicationLocale } from '~/server/utils/localization'
import { prepareDashboardProductRead } from '~/server/utils/dashboard-editor-resources'
import { addressSearch } from '~/server/utils/address-fields'
import { sharedLocationLine } from '~/server/utils/locations-screen'
import { AIRBNB_DISCOUNT_WINDOWS, prepareStayHomeCore, prepareStayHomeCores, stayAccessFor, type StayAccess } from '~/server/domain/stays'
import { stayCheckoutTasks, stayCheckInMethods, type StayCheckoutTask } from '~/shared/stay-listing'
import { STAY_CHECKOUT_DETAILS_LIMIT, isStayCheckoutTask, STAY_ARRIVAL_TEXT_LIMITS } from '~/shared/stay-arrival'
import { STAY_PRICING_RULE_TYPES, STAY_RESTRICTED_WEEKDAY_FIELDS, STAY_WEEKEND_ADJUSTMENT_MAX, STAY_WEEKEND_ADJUSTMENT_MIN, type StayPricingRule, type StayPricingRuleType, type StayRestrictedWeekdays } from '~/shared/bookings'
import { calendarSettingsLink } from '~/shared/calendar-settings'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { changeNightPrice, formatMinorAmount, minorAmountToMajor, stayWeekendPrice } from '~/shared/prices'
import { MAP_STYLE, mapPin } from '~/utils/location-map'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { listingScreenEndpoint } from '~/shared/catalog-routes'
import { addLocalDays, formatCalendarDate } from '~/utils/timezone'

type StayHomeRead = ReturnType<ReturnType<typeof prepareStayHomeCore>['read']>
type ListingRead = Awaited<ReturnType<ReturnType<typeof prepareDashboardProductRead>['read']>>

const STAY_HOME_LEAVES = new Set(['unit', 'location/pin', 'location/sharing', 'wifi', 'house-manual', 'directions', 'check-in-method', 'check-in-method/method', 'check-in-method/instructions'])

/** A home's arrival and location leaves, read from the home's settings statement and saved through the stay home operation. */
export function stayHomeScreenPane(event: H3Event, slug: string, productId: string, screen: string): MemberPane<CatalogScreenDocument> | null {
  if (!STAY_HOME_LEAVES.has(screen) && screen !== 'checkout-instructions' && !screen.startsWith('checkout-instructions/')) return null
  const plan = prepareStayHomeCore(productId)
  const units = screen === 'unit' ? prepareStayHomeCores(null, true) : null
  // Location sharing previews the listing's saved location as guests would see it.
  const listing = screen === 'location/sharing' ? prepareDashboardProductRead(productId) : null
  // The check-in instructions show the home's check-in photos; they are private, so their links are signed for this read. The method's cards only count them.
  const photos = screen === 'check-in-method/instructions' ? checkInPhotosQuery(productId) : screen === 'check-in-method' ? checkInPhotosQuery(productId, true) : null
  // Location sharing is the location's, so the sheet says when other homes share it.
  const homes = listing ? homesAtLocationQuery(productId) : null
  return { slug, statements: [...plan.queries, ...units?.queries ?? [], ...listing?.queries ?? [], ...photos ? [photos] : [], ...homes ? [homes] : []], read: async resources => {
    const access = await stayAccessFor(memberAccessPrincipal(resources.organization, { env: resources.env, event }))
    const home = plan.read(resources.rows)
    if (units) {
      const homes = units.read(resources.rows.slice(plan.queries.length))
      const t = (key: string) => platformText(applicationLocale(event), `cms.${key}`)
      const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
      const peers = homes.filter(other => other.product_id !== productId && home.unit_id && other.unit_id === home.unit_id)
      const patch = (unit_with_product_id: string | null) => ({ kind: 'request' as const, label: t(unit_with_product_id === null ? 'remove' : 'add'), requests: [{ path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH' as const, body: { unit_with_product_id } }], return_to: base })
      const canManage = Boolean(homes.find(other => other.product_id === productId)?.can_manage_unit)
      const rows: CatalogRow[] = [
          ...peers.map(other => ({ id: `peer-${other.product_id}`, label: other.internal_name, summary: t('same_unit_as'),
            to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(other.product_id)}`, document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, other.product_id, 'index') } })),
          ...(canManage ? [
            ...homes.filter(other => !other.removed_at && other.can_manage_unit && other.timezone === home.timezone && other.product_id !== productId && !peers.some(peer => peer.product_id === other.product_id)).map(other => ({ id: other.product_id, label: other.internal_name, action: patch(other.product_id) })),
            ...(home.unit_id ? [{ id: 'remove', label: t('remove'), action: patch(null) }] : []),
          ] : []),
        ]
      // The host's own choice of homes that share availability with this one; with none to choose, the host is told why and can add one.
      return { title: t('same_unit_as'), presentation: dashboardPresentation, back_to: base, fields: [], lead: t('same_unit_explanation'), rows,
        ...(!rows.length ? canManage
          ? { empty_title: t('same_unit_no_homes_in_timezone'), empty_illustration: '/images/empty-states/homes.webp',
              ...(access.manage && !access.operationalOnly ? { empty_action: { label: t('add_home'), to: `/dashboard/${encodeURIComponent(slug)}/products/new?kind=stay&setup=guided` } } : {}) }
          : { empty_title: platformText(applicationLocale(event), 'cms.only_owners_and_admins_can_change_these_value_1', { value_1: t('settings') }) } : {}) } satisfies CatalogScreenDocument
    }
    const sharing = listing ? await listing.read(resources.rows.slice(plan.queries.length), { ...resources, locale: applicationLocale(event) }, null) : undefined
    const photoRows = photos ? resources.rows[plan.queries.length]!.results : []
    const counted = screen === 'check-in-method'
    const checkInPhotos = photos && !counted ? await Promise.all((photoRows as unknown as LinkedMediaAsset[])
      .map(async asset => ({ id: asset.id, url: (await mediaLinks(resources.env, asset, { owner_type: 'product', slot: 'check_in' })).url }))) : []
    const sharedHomes = homes ? Number((resources.rows.at(-1)!.results[0] as { homes: number }).homes) : 0
    return stayHomeScreen(event, slug, productId, screen, home, access, sharing, { organizationId: resources.organization.id, photos: checkInPhotos,
      count: counted ? Number((photoRows[0] as { photos: number }).photos) : checkInPhotos.length }, sharedHomes)
  } }
}

/** How many homes share this home's location, and so its address and location sharing, read in the screen's batch. */
export function homesAtLocationQuery(productId: string): BatchQuery {
  const location = `(SELECT location_id FROM product_stay_configs WHERE organization_id = ${BATCH_VIEWER.organization} AND product_id = ?)`
  // `opens`: whether the viewer can open the location itself, where its address and time zone are edited.
  return { query: `SELECT (SELECT COUNT(*) FROM product_stay_configs c JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
      WHERE c.organization_id = ${BATCH_VIEWER.organization} AND ${presentProductSql('p')} AND c.location_id = ${location}) AS homes,
    EXISTS (SELECT 1 FROM business_locations bl WHERE bl.organization_id = ${BATCH_VIEWER.organization} AND bl.id = ${location} AND ${locationAccessSql(BATCH_VIEWER, 'bl')}) AS opens`,
  params: [productId, productId] }
}

/** A home's check-in photos in order, as what their links are made from. */
function checkInPhotosQuery(productId: string, count = false) {
  return { query: `SELECT ${count ? 'COUNT(*) AS photos' : 'ma.id, ma.kind, ma.provider, ma.cloudflare_image_id, ma.public_url, ma.thumbnail_url'}
    FROM media_placements mp JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.status = 'active'
    WHERE mp.organization_id = ${BATCH_VIEWER.organization} AND mp.owner_type = 'product' AND mp.owner_id = ? AND mp.slot = 'check_in' AND mp.status = 'active'
    ${count ? '' : 'ORDER BY mp.sort_order'}`, params: [productId] }
}

/** The leaf `screen` of a home, from its stay home read. */
function stayHomeScreen(event: H3Event, slug: string, productId: string, screen: string, home: StayHomeRead, access: StayAccess, sharing: ListingRead | undefined,
  privatePhotos: { organizationId: string; photos: Array<{ id: string; url: string }>; count: number }, sharedHomes: number): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const form = stayHomeForm(slug, productId, access, t)
  const text = (key: keyof typeof STAY_ARRIVAL_TEXT_LIMITS, label: string, kind: 'text' | 'textarea', extra: Partial<CatalogField> = {}) =>
    ({ key, label, kind, value: home[key] ?? '', optional: true, empty_as_null: true, max_length: STAY_ARRIVAL_TEXT_LIMITS[key], ...(kind === 'textarea' ? { text_editor: {} } : {}), ...extra } satisfies CatalogField)
  // When a guest is given each part of the guide: their reservation shows it once the booking is confirmed (stays.ts showArrival),
  // and check-in instructions are also messaged the day before arrival (scheduled-guest-messages.ts planCheckInMessage).
  const shared = { sharing_note: t('shared_with_guests_who_book_directly_once_their_booking_is_confirmed') }
  const methods = stayCheckInMethods(locale)
  const checkIn = `${base}/check-in-method`
  const tasks = stayCheckoutTasks(locale)
  const checkout = `${base}/checkout-instructions`
  const instructions = home.checkout_instructions
  const taskRow = (task: StayCheckoutTask, summary: string, to: string): CatalogRow =>
    ({ id: task, label: tasks[task].label, summary, icon: tasks[task].icon, to, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to.slice(base.length + 1)) } })
  if (screen === 'checkout-instructions') {
    const room = access.manage && instructions.length < Object.keys(tasks).length
    return { title: t('checkout_instructions'), presentation: dashboardPresentation, fields: [], back_to: base,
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
    return form(tasks[task].label, checkout, [{ key: `checkout_instructions.${index}.details`, label: tasks[task].label, kind: 'textarea', value: instructions[existing]?.details ?? '', max_length: STAY_CHECKOUT_DETAILS_LIMIT, text_editor: {},
      placeholder: t(task === 'additional' ? 'describe_your_request' : 'add_details_optional'), ...(task === 'additional' ? {} : { optional: true, empty_as_null: true }) }],
    { allow_unchanged: existing === -1 && task !== 'additional', rows: existing === -1 || !access.manage ? [] : [{ id: 'remove', label: t('remove_instruction'), summary: '', icon: 'i-lucide-trash-2', action: { kind: 'request', label: t('remove_instruction'),
      requests: [{ path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH', body: { checkout_instructions: others } }],
      confirm: { title: t('remove_instruction'), detail: tasks[task].label, confirm_label: t('remove_instruction'), cancel_label: t('cancel') } } }] },
    { checkout_instructions: existing === -1 ? [...instructions, { task }] : instructions })
  }
  switch (screen) {
    case 'location/pin': {
      const saved = mapPin(home)
      return form(t('saved_location_pin'), `${base}/location`, [...saved ? [] : [addressSearch(locale, { pin: 'address_pin' })], { key: 'pin', label: t('saved_location_pin'), kind: 'pin', value: saved ? JSON.stringify(saved) : '', pin: { target: '', interactive: true, style_url: MAP_STYLE,
        town: { city: home.address?.city ?? '', region: home.address?.state ?? '', country: home.address?.country ?? '' },
        center_key: 'address_pin', confirm_label: t('stay_confirm_pin'),
        move_label: t('map_move_it_to_place_the_pin'), loading_label: t('loading_map'), failed_label: t('the_map_could_not_load'), lookup_failed_label: t('could_not_locate_the_town') } }], { allow_unchanged: false, require_valid_save: true })
    }
    case 'location/sharing': {
      const { product: listing, locations } = sharing!
      const place = locations?.find(entry => entry.id === listing.stay?.location_id)
      if (!place) throw new Error(t('the_listing_s_saved_location_could_not_be_found'))
      // The map guests see, as Airbnb's: the general choice draws the public listing's own approximate area (its center and radius, projected
      // the way the public page projects it) and no pin; the specific choice draws the pin.
      const pin = mapPin(place)
      return form(t('location_sharing'), `${base}/location`, [
        ...pin ? [{ key: 'preview', label: t('location'), hide_label: true as const, kind: 'pin' as const, value: JSON.stringify(pin), display_only: true as const, pin: { target: '', interactive: false, style_url: MAP_STYLE,
          approximate_when: { field: 'stay_map_sharing', value: 'general' },
          move_label: t('location'), loading_label: t('loading_map'), failed_label: t('the_map_could_not_load'), lookup_failed_label: t('the_map_could_not_load') } }] : [],
        { key: 'stay_map_sharing', label: t('location_sharing'), hide_label: true, kind: 'radio', value: home.stay_map_sharing,
          ...pin ? {} : { note: t('add_an_address_or_map_pin_to_preview_the_location_guests_will') }, choices: [
          { value: 'general', label: t('show_general_location'), description: t('your_listing_shows_the_approximate_area_your_exact_pin_and_street_address') },
          { value: 'specific', label: t('show_specific_location'), description: t(pin ? 'show_a_precise_pin_on_your_public_map_your_street_address_stays' : 'add_a_map_pin_to_show_your_home_s_specific_location_until') }] }],
        { lead: [sharedLocationLine(sharedHomes, place.title, locale), t('location_sharing_lead')].filter(Boolean).join(' ') })
    }
    case 'wifi':
      return form(t('wifi_details'), base, [text('wifi_network', t('wifi_network'), 'text', { boxed: 'alone' }), text('wifi_password', t('wifi_password'), 'text', { boxed: 'alone' })], shared)
    case 'house-manual': return form(t('house_manual'), base, [text('house_manual', t('house_manual'), 'textarea')], shared)
    case 'directions': return form(t('directions'), base, [text('directions', t('directions'), 'textarea')], shared)
    // Airbnb's method sheet: how guests get inside.
    case 'check-in-method/method':
      // An imported home may have no method yet: its instructions and photos still save, and the method stays empty until one is chosen.
      return form(t('check_in_method'), checkIn, [{ key: 'check_in_method', label: t('check_in_method'), hide_label: true, kind: 'radio', value: home.check_in_method ?? '', optional: true, empty_as_null: true,
        choices: Object.entries(methods).map(([value, method]) => ({ value, label: method.label, description: method.description, icon: method.icon })) }], { allow_unchanged: false })
    // Airbnb 135: the instructions are their own sheet, the words and the photos that go with them.
    case 'check-in-method/instructions':
      return form(t('check_in_instructions'), checkIn, [text('check_in_instructions', t('check_in_instructions'), 'textarea',
        { hide_label: true }),
      // Airbnb's Add a photo beside the words: a picture of a hard-to-find door or lockbox, private to the guests who can read the instructions.
      { key: 'check_in_photo_ids', label: t('photos_5e3147'), kind: 'photos', value: '', optional: true, values: privatePhotos.photos.map(photo => photo.id), max_items: MAX_ORDERED_MEDIA_ASSETS,
        display_urls: Object.fromEntries(privatePhotos.photos.map(photo => [photo.id, photo.url])),
        upload: { ...photoUpload(locale, privatePhotos.organizationId), path: `/api/editor/organizations/${encodeURIComponent(privatePhotos.organizationId)}/media/upload?check_in_product_id=${encodeURIComponent(productId)}`,
          choose_label: t('add_photo') } }], { allow_unchanged: false, sharing_note: t('shared_with_guests_who_book_directly_once_confirmed_and_messaged_to_every_confirmed_guest') })
    case 'check-in-method': {
      const method = home.check_in_method ? methods[home.check_in_method] : null
      const instructions = home.check_in_instructions
      const count = privatePhotos.count
      const open = (leaf: string) => ({ to: `${checkIn}/${leaf}`, document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, `check-in-method/${leaf}`) } })
      // Airbnb 167: how guests get inside is its own card with its picture; the check-in instructions are a separate card, their words in full.
      return { title: t('check_in_method'), presentation: dashboardPresentation, fields: [], back_to: base, row_style: 'cards', rows: [
        { id: 'check-in-method-choice', label: method?.label ?? t('how_will_guests_get_inside'), outlined: true, image: null, image_size: 56, icon: method?.icon ?? 'i-lucide-key-round',
          ...method ? { summary: method.description } : access.manage ? { summary: t('add') } : {}, ...open('method') },
        { id: 'check-in-instructions', label: t('check_in_instructions'), outlined: true, summary: instructions ?? undefined,
          ...count ? { lines: [t(count === 1 ? 'value_1_photo' : 'value_1_photos', { value_1: count })] } : {},
          ...open('instructions') },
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

/** The weekdays guests cannot check in or out on, as chips in the locale's own week order. */
export function restrictedWeekdayFields(saved: StayRestrictedWeekdays, locale: string, t: (key: string) => string): CatalogField[] {
  const sunday = new CalendarDate(2024, 1, 7)
  const weekdays = Array.from({ length: 7 }, (_, index) => (index + 7 - getDayOfWeek(sunday, locale)) % 7)
  return ([
    { key: STAY_RESTRICTED_WEEKDAY_FIELDS[0], label: 'restricted_checkin', help: 'restricted_checkin_help' },
    { key: STAY_RESTRICTED_WEEKDAY_FIELDS[1], label: 'restricted_checkout', help: 'restricted_checkout_help' },
  ] as const).map(({ key, label, help }) => ({
    key, label: t(label), section_heading: t(label), hide_label: true, hint: t(help),
    kind: 'tags', choice_style: 'chips', optional: true, value: '',
    values: weekdays.filter(day => saved[key].includes(day)).map(String),
    choices: weekdays.map(day => ({ value: String(day), label: formatCalendarDate(addLocalDays(sunday.toString(), day), locale, { weekday: 'long' }) })),
    submit: { key, format: 'integer_list' },
  }))
}

const DISCOUNT_WINDOWS = {
  BOOKED_WITHIN_AT_MOST_X_DAYS: 'stay_setup_discount_days',
  BOOKED_BEYOND_AT_LEAST_X_DAYS: 'early_bird_arrival_window',
  STAYED_AT_LEAST_X_DAYS: 'stay_setup_discount_nights',
} satisfies Record<StayPricingRuleType, string>

/** Airbnb's weekly and monthly discounts: a length-of-stay rule at exactly 7 or 28 nights. */
export const DURATION_DISCOUNTS = [
  { id: 'weekly', nights: 7, title: 'stay_setup_weekly_discount' },
  { id: 'monthly', nights: 28, title: 'stay_setup_monthly_discount' },
] as const

/** The calendar's settings, where a home's editor opened from them returns: `back`, and the path of each of its screens under them. */
export type CalendarSettingsContext = { back: string; link(path: string): Pick<CatalogRow, 'to' | 'document'> }
const DURATION_DISCOUNT_NIGHTS: readonly number[] = DURATION_DISCOUNTS.map(({ nights }) => nights)

type PriceText = (key: string, values?: Record<string, string | number>) => string

export function stayPriceHelp(t: PriceText, title: string, topic: 'nightly' | 'weekend' | 'duration' | 'early-bird' | 'last-minute' | 'trip-length' | 'cancellation'): CatalogRow {
  return {
    id: 'learn-more', label: t('learn_more'),
    explanation: { title, detail: t(`stay_price_help_${topic.replaceAll('-', '_')}`), close_label: t('close') },
  }
}

export function stayDiscountRows(type: StayPricingRuleType, rules: StayPricingRule[], locale: string, text: PriceText, customLengthOnly = false) {
  const window = DISCOUNT_WINDOWS[type]
  const number = new Intl.NumberFormat(locale)
  const percent = new Intl.NumberFormat(locale, { style: 'percent' })
  return rules.flatMap((rule, index) => rule.rule_type === type && (!customLengthOnly || !DURATION_DISCOUNT_NIGHTS.includes(rule.threshold_one)) ? [{
    index,
    percent: percent.format(rule.price_change / 100),
    window: text(window, { value_1: number.format(rule.threshold_one / STAY_PRICING_RULE_TYPES[type].step) }),
  }] : [])
}

export function stayWeekendSummary(price: { base_price_minor: number | null; calendar_rules: StayHomeRead['calendar_rules']; currency: StayHomeRead['currency'] }, locale: string, text: PriceText) {
  const adjustment = price.calendar_rules?.weekend_adjustment_percent
  if (adjustment === undefined) return text('same_as_base_price')
  const percent = new Intl.NumberFormat(locale, { style: 'percent', signDisplay: 'exceptZero' }).format(adjustment / 100)
  const amount = stayWeekendPrice(price.base_price_minor, adjustment, price.currency)
  return amount === null ? percent : `${percent} · ${formatMinorAmount(amount, price.currency, locale, 'omit_whole_fraction')}`
}

/** The price index and its individual editors share the home's one price and rules. */
export function stayPriceScreen(event: H3Event, slug: string, productId: string, screen: string, price: {
  currency: string; base_price_minor: number | null; calendar_rules: StayHomeRead['calendar_rules']; updated_at: string
}, access: StayAccess, calendar?: CalendarSettingsContext): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const index = `${base}/price`
  const form = stayHomeForm(slug, productId, access, t)
  const { currency } = price
  if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
  const digits = currencyFractionDigits(currency)
  const rules = price.calendar_rules
  const format = (amount: number) => formatMinorAmount(amount, currency, locale, 'omit_whole_fraction')
  const night = (key: string, label: string, amount: number | null, placeholder: string, hint?: string): CatalogField => ({
    key, label, kind: 'money', suffix: currency, optional: true, minor_digits: digits, placeholder, hint,
    value: amount === null ? '' : minorAmountToMajor(amount, currency),
    figure: { money: { currency, locale, caption: t('nightly_price_before_taxes', { amount: '{amount}' }) } },
  })
  const adjustment = rules?.weekend_adjustment_percent
  const weekend: CatalogField = {
    key: 'calendar_rules.weekend_adjustment_percent', label: t('stay_setup_weekend_adjustment'), kind: 'number',
    value: adjustment === undefined ? '' : String(Math.sign(adjustment) * Math.round(Math.abs(adjustment))), optional: true, whole_number: true, signed: true, suffix: '%',
    presets: [{ label: t('same_as_base_price'), value: '' }],
    min: STAY_WEEKEND_ADJUSTMENT_MIN, max: STAY_WEEKEND_ADJUSTMENT_MAX, placeholder: t('same_as_base_price'),
    figure: { signed_percent: true, range: { min: STAY_WEEKEND_ADJUSTMENT_MIN, max: STAY_WEEKEND_ADJUSTMENT_MAX, step: 1, initial: 0 },
      consequence: { label: t('weekend_price_for_friday_and_saturday', { amount: '{amount}' }), locale, currency, base_price_minor: price.base_price_minor, nights: 1, saved_percent: adjustment } },
  }
  const fields = [
    { id: 'nightly', field: night('base_price_minor', t('per_night'), price.base_price_minor, t('not_set')),
      summary: price.base_price_minor === null ? t('not_set') : t('value_1_per_night', { value_1: format(price.base_price_minor) }) },
    { id: 'weekend', field: weekend, summary: stayWeekendSummary({ ...price, currency }, locale, t) },
  ]
  const discounts = rules?.pricing_rules ?? []
  const percent = new Intl.NumberFormat(locale, { style: 'percent' })
  const length = 'STAYED_AT_LEAST_X_DAYS'
  const sections = [
    { id: 'early-bird', type: 'BOOKED_BEYOND_AT_LEAST_X_DAYS', title: t('stay_price_early_bird') },
    { id: 'last-minute', type: 'BOOKED_WITHIN_AT_MOST_X_DAYS', title: t('stay_price_last_minute') },
    { id: 'trip-length', type: length, title: t('stay_price_trip_length') },
  ] as const
  const row = (id: string, label: string, summary: string, path = id): CatalogRow => ({
    id, label, summary, summary_style: 'title',
    ...(calendar?.link(path) ?? { to: `${index}/${path}`, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, `price/${path}`) } }),
  })
  const durationRule = (nights: number) => discounts.findIndex(rule => rule.rule_type === length && rule.threshold_one === nights)
  if (screen === 'price') return {
    title: t('pricing'), presentation: dashboardPresentation, back_to: base, fields: [], row_style: 'cards',
    read_ahead: ['nightly', 'monthly'].flatMap(id => row(id, '', '').to ?? []),
    rows: [
      ...fields.map(({ id, field, summary }) => row(id, field.label, summary)),
      { id: 'discounts', label: t('stay_price_discounts'), heading: true },
      ...DURATION_DISCOUNTS.map(({ id, nights, title }) => {
        const rule = discounts[durationRule(nights)]
        return row(id, t(title), rule ? percent.format(rule.price_change / 100) : t('not_set'))
      }),
      { id: 'more-discounts', label: t('stay_price_more_discounts'), heading: true },
      ...sections.map(({ id, type, title }) => {
        const [first, ...more] = stayDiscountRows(type, discounts, locale, t, type === length)
        const number = new Intl.NumberFormat(locale)
        const summary = first ? `${first.percent} · ${t(`stay_price_summary_${id.replaceAll('-', '_')}`, {
          value_1: number.format(discounts[first.index]!.threshold_one / STAY_PRICING_RULE_TYPES[type].step),
        })}` : t('not_set')
        return { ...row(id, title, summary), summary_style: undefined, summary_lines: 1,
          ...(more.length ? { value_detail: t('value_1_more', { value_1: number.format(more.length) }) } : {}) }
      }),
      ...(access.manage && !access.operationalOnly ? [{ id: 'calendar-settings', label: t('find_more_discounts_and_fees_in_the_calendar'), icon: 'i-lucide-external-link', ...calendarSettingsLink(slug, { product_id: productId }, '/stay') }] : []),
    ],
  }
  const duration = DURATION_DISCOUNTS.find(({ id }) => screen === `price/${id}`)
  const path = /^price\/(early-bird|last-minute|trip-length)(?:\/(new|0|[1-9]\d*))?$/.exec(screen)
  const section = sections.find(({ id }) => id === path?.[1])
  if (section || duration) {
    const type = section?.type ?? length
    const config = STAY_PRICING_RULE_TYPES[type]
    const title = section
      ? calendar ? platformText(locale, config.message) : section.title
      : t(duration!.title)
    const list = section ? row(section.id, title, '').to! : calendar?.back ?? index
    const help = stayPriceHelp(t, title, section?.id ?? 'duration')
    const write = { updated_at: price.updated_at, calendar_rules: { ...rules, pricing_rules: discounts } }
    const remove = (at: number): NonNullable<CatalogRow['action']> => ({ kind: 'request', label: t('remove'), requests: [{
      path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}?org=${encodeURIComponent(slug)}`, method: 'PATCH',
      body: { ...write, calendar_rules: { ...rules, pricing_rules: discounts.filter((_, position) => position !== at) } },
    }], return_to: list })
    const nightly = t('stay_price_discount_preview', { amount: '{amount}' })
    if (section && !path?.[2]) {
      const entries = stayDiscountRows(type, discounts, locale, t, type === length)
      return {
        title, fields: [], presentation: dashboardPresentation, back_to: calendar?.back ?? index,
        rows: [...entries.map(({ index: at, percent, window }) => ({
          ...row(`rule-${at}`, t('discount_percentage_off', { value_1: percent }), window, `${section.id}/${at}`),
          ...(price.base_price_minor !== null && !calendar ? { lines: [nightly.replace('{amount}', format(changeNightPrice(price.base_price_minor, -discounts[at]!.price_change)))] } : {}),
          outlined: true as const, ...(access.manage ? { inline_action: remove(at) } : {}),
        })), ...(access.manage ? [{ ...row('add-discount', t(calendar ? entries.length ? 'add_another' : 'add_discount_rule' : 'add'), '', `${section.id}/new`), outlined: true as const }] : []),
        ...(!calendar ? [help] : [])],
      }
    }
    const selected = duration ? durationRule(duration.nights) : Number(path?.[2])
    const adding = duration ? selected === -1 : path?.[2] === 'new'
    const at = adding ? discounts.length : selected
    const existing = discounts[at]
    if (!adding && (existing?.rule_type !== type || (section?.id === 'trip-length' && DURATION_DISCOUNT_NIGHTS.includes(existing.threshold_one)))) throw new HTTPError({ statusCode: 404, message: 'Discount not found' })
    const rulePath = `calendar_rules.pricing_rules.${at}`
    const threshold = `${rulePath}.threshold_one`
    const number = new Intl.NumberFormat(locale)
    const window = type === length ? { min: existing?.threshold_one === 0 ? 0 : 1, max: config.max } : AIRBNB_DISCOUNT_WINDOWS[type]
    const thresholdField: CatalogField = type === 'BOOKED_BEYOND_AT_LEAST_X_DAYS'
      ? { key: threshold, label: t('months_before_arrival'), kind: 'select',
          value: existing && existing.threshold_one >= window.min && existing.threshold_one <= window.max ? String(existing.threshold_one) : '',
          choices: Array.from({ length: (window.max - window.min) / config.step + 1 }, (_, i) => {
            const days = window.min + i * config.step
            return { value: String(days), label: number.format(days / config.step), body: { threshold_one: days } }
          }) }
      : { key: threshold, label: t(type === length ? 'stay_discount_threshold_nights' : 'days_before_arrival'), kind: 'number',
          value: existing ? String(existing.threshold_one) : '', whole_number: true, min: window.min, max: window.max,
          ...(type === length ? { excluded_numbers: { values: [...DURATION_DISCOUNT_NIGHTS], label: t('stay_price_rule_weekly_monthly') } } : {}) }
    const amount: CatalogField = { key: `${rulePath}.price_change`, label: t('discount'), kind: 'number', suffix: '%', whole_number: true, min: 1, max: 99,
      value: existing ? String(existing.price_change) : '', placeholder: t('not_set'), figure: {
        ...(duration ? { result_hero: true as const } : {}),
        range: { min: 1, max: 99, step: 1 },
        consequence: { label: duration ? t('stay_setup_discount_estimate', { value_1: '{amount}', value_2: duration.nights }) : nightly, ...(duration ? { unit_label: nightly } : {}), locale, currency, base_price_minor: price.base_price_minor, nights: duration?.nights ?? 1, discount: true },
      } }
    return form(title, list, duration ? [amount] : [thresholdField, amount], {
      back_to: list, allow_unchanged: false, require_valid_save: true, ...(calendar && { cancel_label: undefined, save_full_width: true }),
      rows: [help, ...(existing && access.manage ? [{ id: 'remove', label: t('remove'), action: remove(at) }] : [])],
    }, { ...write, calendar_rules: { ...rules, pricing_rules: adding
      ? [...discounts, { rule_type: type, ...(duration ? { threshold_one: duration.nights } : {}) }] : discounts } })
  }
  const field = fields.find(({ id }) => screen === `price/${id}`)?.field
  if (!field) throw new HTTPError({ statusCode: 404, message: 'Price not found' })
  return form(field.label, index, [field], { allow_unchanged: false, rows: [stayPriceHelp(t, field.label, field === weekend ? 'weekend' : 'nightly')], ...(field === weekend && { require_valid_save: true }) }, {
    updated_at: price.updated_at, ...(field.key.startsWith('calendar_rules.') && { calendar_rules: rules ?? {} }),
  })
}

import { HTTPError, type H3Event } from 'nitro'
import { getDashboardMemberContext, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { formatPostalAddress } from '~/utils/postal-address'
import { stayCheckoutTasks, type StayCheckoutTask, isStayAmenity, type StayAmenity, parseStayMapSharing, stayCancellationPolicies, stayCheckInMethods, stayListingTypes, stayLongTermCancellationPolicies, stayPropertySizeUnits, stayPropertyTypeGroups, stayPropertyTypes , stayAmenities, stayAmenityGroups, STAY_ALARM_AMENITIES, STAY_ALARM_DETAIL_KEYS, stayAmenityAvailability  } from '~/shared/stay-listing'
import { authorizePayments } from '~/server/domain/payments'
import { organizationMemberships } from '~/server/domain/memberships'
import { membershipStateLabels, offeredPrice, MEMBERSHIP_KINDS, billingCadence  } from '~/shared/memberships'
import { formatCalendarDate, formatTime, timezoneLabel } from '~/utils/timezone'
import { MAP_STYLE } from '~/server/utils/stay-setup-screen'
import { prepareStayHomeDocument, stayAccessFor } from '~/server/domain/stays'
import { readBookingScreen } from '~/server/utils/booking-screen'
import { readAgreementScreen } from '~/server/utils/agreement-screen'
import { readPhotoScreen } from '~/server/utils/photo-screen'
import { readOptionsScreen } from '~/server/utils/options-screen'
import { readTeamScreen } from '~/server/utils/team-screen'
import { readTurnoverScreen } from '~/server/utils/turnover-screen'
import { readStayIndexScreen } from '~/server/utils/stay-index-screen'
import { readStayPublicationScreen } from '~/server/utils/stay-publication-screen'
import { formatMinorAmount, type PriceBilling } from '~/shared/prices'
import { PRICING_NOTE_HANDLE, productDetailFields, STAY_DESCRIPTION_DETAIL_KEYS, STAY_LOCATION_DETAIL_KEYS, STAY_QUIET_HOUR_TIMES, stayHouseRuleToggles  } from '~/shared/product-details'
import { loadDashboardProduct } from '~/server/utils/dashboard-editor-resources'
import { STAY_CHECKOUT_DETAILS_LIMIT, isStayCheckoutTask, STAY_ARRIVAL_TEXT_LIMITS, stayArrivalSummary } from '~/shared/stay-arrival'
import { MAX_STAY_NIGHTS, STAY_GAP_NIGHTS, STAY_LAST_MINUTE, STAY_LISTING_SETTING_LABELS, STAY_PRICING_RULE_LABELS, STAY_PRICING_RULE_TYPES, STAY_TURNOVER_DAYS } from '~/shared/bookings'
import { STAY_SAFETY_DETAILS_LIMIT, stayAlarmLines, staySafetyDetailFields, staySafetyFields, staySafetyLines, staySafetySections, type StaySafetySection } from '~/shared/stay-safety'
import { currencyFractionDigits, isCurrencyCode } from '~/shared/currencies'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { stayHomeAccessibilityDefinitions, isStayHomeAccessibilityFeature, stayRoomAccessibilityDefinitions, isStayRoomAccessibilityFeature } from '~/shared/stay-accessibility'
import { MAX_STAY_BEDS_PER_TYPE, stayBedTypes } from '~/shared/stay-photos'
import { uniqueMediaAssets, mediaStillUrl } from '~/shared/media-placement-contract'
import { projectPublicLocation } from '~/shared/location-sharing'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { listingScreenEndpoint, locationsScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

/** The screens under a stay listing's editor, composed from the one stay home read and saved through the stay home operation. */
export async function readListingScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  return { ...await composeListingScreen(event, slug, productId, screen), airbnb_notice: { title: t('airbnb_didn_t_get_this_change'), locked: t('airbnb_has_this_locked_unlock_it_in_the_listing_s_preferences_then_make_the_same_change'),
    unlocked: t('airbnb_doesn_t_let_blawby_change_this_make_the_same_change_on_airbnb'), open_label: t('open_on_airbnb'), done_label: t('done') } }
}

async function composeListingScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument> {
  const document = await readBookingScreen(event, slug, productId, screen) ?? await readTeamScreen(event, slug, productId, screen) ?? await readAgreementScreen(event, slug, productId, screen) ?? await readPhotoScreen(event, slug, productId, screen) ?? await readOptionsScreen(event, slug, productId, screen) ?? await readTurnoverScreen(event, slug, productId, screen) ?? await readStayIndexScreen(event, slug, productId, screen) ?? await readStayPublicationScreen(event, slug, productId, screen) ?? await readPriceScreen(event, slug, productId, screen) ?? await readOfferingScreen(event, slug, productId, screen) ?? await readProductScreen(event, slug, productId, screen)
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
    case 'location/address': {
      const address = home.address
      const field = (key: 'address' | 'city' | 'state' | 'zip_code', label: string, required: boolean): CatalogField =>
        ({ key: `address.${key}`, label, kind: 'text', value: address?.[key] ?? '', ...(required ? {} : { optional: true, empty_as_null: true }) })
      return form(t('address'), `${base}/location`, [field('address', t('street_address'), true), field('city', t('city_or_town'), true), field('state', t('state_or_territory'), false), field('zip_code', t('postal_code'), false),
        { key: 'address.country', label: t('country'), kind: 'text', value: address?.country ?? '', max_length: 2, trim: true, placeholder: 'US' }])
    }
    case 'location/pin': {
      const saved = home.latitude !== null && home.longitude !== null ? JSON.stringify({ latitude: home.latitude, longitude: home.longitude }) : ''
      return form(t('saved_location_pin'), `${base}/location`, [{ key: 'pin', label: t('saved_location_pin'), kind: 'pin', value: saved, pin: { target: '', interactive: true, style_url: MAP_STYLE,
        move_label: t('map_move_it_to_place_the_pin'), loading_label: t('loading_map'), failed_label: t('the_map_could_not_load'), lookup_failed_label: t('could_not_locate_the_town') } }])
    }
    case 'location/sharing': {
      const { product: listing, locations } = await loadDashboardProduct(event, { slug }, null, productId, { editor: true })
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
        { value: 'specific', label: t('show_specific_location'), description: t('show_a_precise_pin_on_your_public_map_your_street_address_stays') }] }])
    }
    case 'price': {
      if (!isCurrencyCode(home.currency)) throw new Error('Unsupported organization currency')
      const digits = currencyFractionDigits(home.currency)
      const major = (minor: number | null | undefined) => minor === null || minor === undefined ? '' : (minor / 10 ** digits).toFixed(digits)
      const rules = home.calendar_rules
      return form(t('nightly_price'), base, [
        { key: 'base_price_minor', label: platformText(locale, 'cms.per_night_value_1', { value_1: home.currency }), kind: 'money', value: major(home.base_price_minor), optional: true, minor_digits: digits },
        { key: 'calendar_rules.weekend_price_minor', label: platformText(locale, 'cms.weekend_price_value_1', { value_1: home.currency }), kind: 'money', value: major(rules?.weekend_price_minor), optional: true, minor_digits: digits,
          hint: t('friday_and_saturday_nights'), placeholder: t('same_as_base_price') },
        { key: 'calendar_rules.pricing_rules', label: STAY_PRICING_RULE_LABELS.list, kind: 'records', optional: true,
          hint: Object.values(STAY_PRICING_RULE_TYPES).map(rule => `${rule.label}: ${rule.detail}.`).join(' '),
          value: JSON.stringify((rules?.pricing_rules ?? []).map(rule => ({ rule_type: rule.rule_type, threshold_one: String(rule.threshold_one), price_change: String(rule.price_change) }))),
          records: { item_label: STAY_PRICING_RULE_LABELS.item, remove_label: platformText(locale, 'cms.remove_value_1', { value_1: '{value_1}' }), add_label: STAY_PRICING_RULE_LABELS.add, columns: [
            { key: 'rule_type', label: STAY_PRICING_RULE_LABELS.type, kind: 'choice', choices: Object.entries(STAY_PRICING_RULE_TYPES).map(([value, rule]) => ({ value, label: rule.label })) },
            { key: 'threshold_one', label: STAY_PRICING_RULE_LABELS.threshold, kind: 'integer' },
            { key: 'price_change', label: STAY_PRICING_RULE_LABELS.percent, kind: 'integer', suffix: '%' },
          ] } },
      ], { rows: [{ id: 'open-nightly-calendar', label: t('open_nightly_calendar'), summary: '', to: `/dashboard/${encodeURIComponent(slug)}/calendar?product_id=${encodeURIComponent(productId)}` }] },
      // The rules this form does not edit ride in its write, so saving prices keeps them.
      (() => { const { weekend_price_minor: _weekend, pricing_rules: _discounts, ...kept } = rules ?? {}; return Object.keys(kept).length ? { calendar_rules: kept } : undefined })())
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

const PRODUCT_SCREENS = new Set(['description', 'accessibility', 'location', 'internal-name', 'amenities', 'amenities/unavailable', 'property-type', 'security-deposit', 'arrival-time', 'house-rules', 'house-rules/arrival-time', 'guests', 'availability', 'rooms', 'additional-rules', 'cancellation', 'cancellation/standard', 'cancellation/long-term'])

/** The leaves that save the stay's own fields or details through the one product operation. */
async function readProductScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument | null> {
  const detail = screen.startsWith('location/') ? screen.slice('location/'.length) : null
  const accessibility = screen.startsWith('accessibility/') || screen.startsWith('photo/rooms/')
  const section = screen.startsWith('description/') ? screen.slice('description/'.length) : detail === 'address' || detail === 'sharing' || detail === 'pin' ? null : detail
  const safety = screen === 'guest-safety' || screen.startsWith('guest-safety/')
  if (!PRODUCT_SCREENS.has(screen) && !section && !safety && !accessibility && !screen.startsWith('amenities/')) return null
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const { product, locations } = await loadDashboardProduct(event, { slug }, null, productId, { editor: true })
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
  const photos = uniqueMediaAssets([...(product.image ? [product.image] : []), ...product.gallery]).filter(photo => photo.kind === 'image')
  const accessibilityFields = (answer: { available: boolean | null; photo_ids: string[] }, label: string, among?: string[]): CatalogField[] => [
    { key: 'accessibility.available', label, kind: 'radio', value: answer.available === null ? '' : answer.available ? 'yes' : 'no', choices: [
      { value: 'yes', label: t('yes'), body: { available: true } }, { value: 'no', label: t('no'), body: { available: false, photo_ids: [] } }] },
    { key: 'accessibility.photo_ids', label: t('photos'), kind: 'tags', value: '', values: answer.photo_ids, visible_when: [{ field: 'accessibility.available', values: ['yes'] }],
      choices: photos.filter(photo => !among || among.includes(photo.asset_id)).map((photo, index) => ({ value: photo.asset_id, label: photo.alt_text || `${t('photo_55c64d')} ${index + 1}`, image: mediaStillUrl(photo) })) }]
  if (screen.startsWith('amenities/') && screen !== 'amenities/unavailable') {
    const code = screen.slice('amenities/'.length)
    if (!isStayAmenity(code)) throw new HTTPError({ statusCode: 404, message: 'Listing screen not found' })
    const amenity = stayAmenities(locale)[code], answer = stayAmenityAvailability(stay.amenity_answers, code)
    return form(amenity.label, `${base}/amenities/unavailable`, [{ key: 'stay.amenity_answers.0.available', label: amenity.label, ...'description' in amenity ? { hint: amenity.description } : {}, kind: 'radio', value: answer === null ? 'unset' : answer ? 'yes' : 'no', choices: [
      { value: 'yes', label: t('yes'), body: { code, available: true } }, { value: 'no', label: t('not_available'), body: { code, available: false } }, { value: 'unset', label: t('not_set'), body: { code, available: null } }] }])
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
      // A bed type left at none is not sent: the room operation drops it.
      const elsewhere = stay.photo_rooms.filter(entry => entry.id !== room.id).reduce((sum, entry) => sum + (entry.sleeping_arrangements ?? []).reduce((count, bed) => count + bed.count, 0), 0)
      const available = stay.beds === null ? 0 : Math.max(0, stay.beds - elsewhere)
      const types = Object.entries(stayBedTypes(locale))
      return roomForm(t('sleeping_arrangements'), types.map(([type, bed], index) => number(`sleeping_arrangements.${index}.count`, bed.label, room.sleeping_arrangements?.find(entry => entry.type === type)?.count ?? 0, 0, MAX_STAY_BEDS_PER_TYPE)),
        { sleeping_arrangements: types.map(([type]) => ({ type })) }, {
          // Clearing returns the room to unanswered, which the form's zero counts cannot say.
          ...(room.sleeping_arrangements !== null ? { rows: [{ id: 'clear', label: t('clear_details'), value: t('clear_details'), action: { kind: 'request' as const, label: t('clear_details'),
            requests: [{ path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/rooms/${encodeURIComponent(room.id)}?org=${encodeURIComponent(slug)}`, method: 'PATCH' as const, body: { expected_details_version: room.details_version, sleeping_arrangements: null } }],
            return_to: roomBase } }] } : {}),
          lead: stay.beds === null ? t('choose_the_type_of_beds_in_this_room_set_the_listing_s_total_bed_count_before_adding_beds')
          : t('choose_the_type_of_beds_in_this_room_value_1_of_the_listing_s_value_2_beds_are_available_to_assign_here', { value_1: available, value_2: stay.beds }) })
    }
    if (leaf === 'privacy') {
      if (room.type !== 'bedroom') throw new HTTPError({ statusCode: 404, message: 'Bedroom not found' })
      return roomForm(t('bedroom_privacy'), [{ key: 'private_attached_bathroom', label: t('private_attached_bathroom'), kind: 'radio', value: room.private_attached_bathroom === null ? 'unset' : room.private_attached_bathroom ? 'yes' : 'no', choices: [
        { value: 'unset', label: t('privacy_details_aren_t_specified'), body: { private_attached_bathroom: null } }, { value: 'yes', label: t('yes'), body: { private_attached_bathroom: true } }, { value: 'no', label: t('no'), body: { private_attached_bathroom: false } }] }],
      {}, { lead: t('is_there_a_bathroom_attached_to_this_bedroom_that_s_just_for') })
    }
    if (leaf === 'amenities') {
      const amenities = stayAmenities(locale)
      return roomForm(t('add_amenities'), [{ key: 'amenities', label: t('amenities'), kind: 'tags', value: '', values: [...room.amenities], optional: true, placeholder: t('search_amenities'),
        choices: stay.amenities.map(code => ({ value: code, label: amenities[code].label })) }], {}, { lead: t('let_guests_know_which_amenities_are_in_this_room_or_space') })
    }
    if (leaf === 'accessibility') {
      if (room.type !== 'bedroom') throw new HTTPError({ statusCode: 404, message: 'Bedroom not found' })
      const definitions = stayRoomAccessibilityDefinitions(locale)
      if (!feature) return { title: t('accessibility_features'), presentation: dashboardPresentation, fields: [], back_to: roomBase, rows: room.accessibility.map(answer => ({ id: answer.feature, label: definitions[answer.feature].label,
        summary: answer.available === null ? t('add_details') : answer.available === false ? t('not_available') : `${answer.photo_ids.length} ${answer.photo_ids.length === 1 ? t('photo_55c64d') : t('photos')}`,
        to: `${roomBase}/accessibility/${answer.feature}`, document: { kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, `photo/rooms/${room.id}/accessibility/${answer.feature}`) } })) }
      const answer = isStayRoomAccessibilityFeature(feature) ? room.accessibility.find(entry => entry.feature === feature) : undefined
      if (!answer) throw new HTTPError({ statusCode: 404, message: 'Accessibility feature not found' })
      return { ...roomForm(definitions[answer.feature].label, accessibilityFields(answer, definitions[answer.feature].label, room.photo_ids), { accessibility: { feature: answer.feature } }), commit: { kind: 'submit_request', path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/rooms/${encodeURIComponent(room.id)}?org=${encodeURIComponent(slug)}`, method: 'PATCH',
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
    return { title: definitions[answer.feature].label, presentation: dashboardPresentation, rows: [], save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
      fields: accessibilityFields(answer, definitions[answer.feature].label),
      commit: { kind: 'submit_request', path: `/api/dashboard/stay-homes/${encodeURIComponent(productId)}/accessibility?org=${encodeURIComponent(slug)}`, method: 'PATCH',
        base: { updated_at: product.updated_at, accessibility: { feature: answer.feature } }, return_to: `${base}/accessibility` } }
  }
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
        link('arrival-time', t('check_in_checkout'), stayArrivalSummary(stay, value => formatTime(value, locale), { check_in: t('check_in'), checkout: t('checkout'), not_set: t('not_set') }), `${base}/house-rules/arrival-time`),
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
    case 'location': {
      const place = locations?.find(entry => entry.id === stay.location_id)
      if (!place) throw new Error(t('the_listing_s_saved_location_could_not_be_found'))
      const names = (group: keyof ReturnType<typeof stayAmenityGroups>) => stay.amenities.filter(code => (stayAmenityGroups(locale)[group].amenities as readonly string[]).includes(code)).map(code => stayAmenities(locale)[code].label).join(', ')
      return { title: t('location'), presentation: dashboardPresentation, fields: [], back_to: base, lead: platformText(locale, 'cms.every_place_to_stay_at_value_1_uses_this_address', { value_1: place.title }), rows: [
        link('address', t('address'), formatPostalAddress(place.address) || t('add_address'), `${base}/location/address`),
        link('sharing', t('location_sharing'), parseStayMapSharing(place.stay_map_sharing) === 'specific' ? t('show_specific_location') : t('show_general_location'), `${base}/location/sharing`),
        link('pin', t('saved_location_pin'), place.latitude !== null && place.longitude !== null ? `${place.latitude}, ${place.longitude}` : t('no_map_pin_set'), `${base}/location/pin`),
        // The home's time zone is its location's, edited where the location keeps it.
        { id: 'timezone', label: t('timezone'), summary: place.timezone ? timezoneLabel(place.timezone) : t('select_time_zone'),
          to: `/dashboard/${encodeURIComponent(slug)}/locations/${encodeURIComponent(place.slug)}/hours/timezone`,
          document: { kind: 'catalog_screen', endpoint: locationsScreenEndpoint(slug, 'hours/timezone', { location_slug: place.slug }) } },
        { id: 'features', label: t('location_features'), summary: names('location') || t('add_details'), to: `${base}/amenities`, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, 'amenities') } },
        ...productDetailFields('stay', locale).filter(field => STAY_LOCATION_DETAIL_KEYS.some(key => key === field.key)).map(field => {
          const saved = product.details[field.key]
          return link(field.key, field.name, typeof saved === 'string' ? saved : t('add_details'), `${base}/location/${field.key}`)
        }),
        { id: 'scenic-views', label: t('scenic_views'), summary: names('scenic_views') || t('add_details'), to: `${base}/amenities`, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, 'amenities') } },
      ] }
    }
    case 'amenities': {
      const amenities = stayAmenities(locale)
      const choices = Object.values(stayAmenityGroups(locale)).flatMap(group => group.amenities.map(code => ({ value: code, label: amenities[code].label, group: group.label })))
      const missing = stay.amenity_answers.filter(answer => !answer.available).map(answer => amenities[answer.code].label).join(', ')
      return form(t('amenities'), base, [{ key: 'stay.amenities', label: t('amenities'), kind: 'tags', value: '', values: [...stay.amenities], choices, placeholder: t('search_amenities') }], {},
        { lead: t('you_ve_added_these_to_your_listing_so_far'), rows: [link('unavailable', t('not_available'), missing || t('none'), `${base}/amenities/unavailable`)] })
    }
    case 'amenities/unavailable': {
      const amenities = stayAmenities(locale)
      const state = (code: StayAmenity) => ({ true: t('yes'), false: t('not_available'), null: t('not_set') })[String(stayAmenityAvailability(stay.amenity_answers, code)) as 'true' | 'false' | 'null']
      return { title: t('not_available'), presentation: dashboardPresentation, fields: [], back_to: `${base}/amenities`, rows: Object.entries(stayAmenityGroups(locale)).flatMap(([group, entry]) =>
        entry.amenities.map(code => ({ ...link(`${group}-${code}`, amenities[code].label, state(code), `${base}/amenities/${code}`), group: entry.label }))) }
    }
    case 'internal-name': return form(t('internal_name'), base, [{ key: 'stay.internal_name', label: t('internal_name'), kind: 'text', value: stay.internal_name ?? '', trim: true, max_length: 240 }], {}, { lead: t('a_short_name_for_your_team_used_in_your_calendar_reservations_and') })
    case 'guests': return form(t('number_of_guests'), base, [number('stay.max_guests', t('guests'), stay.max_guests, 1, 99)], {}, { lead: t('how_many_guests_can_stay_comfortably') })
    case 'availability':
      // The other calendar rules ride in the write, so saving gap nights keeps them.
      return form(t('availability'), base, [number('stay.min_nights', t('default_minimum_nights'), stay.min_nights, 1, MAX_STAY_NIGHTS, { hint: t('date_specific_minimums_take_precedence_over_this_default') }),
        number('stay.calendar_rules.gap_nights', STAY_GAP_NIGHTS.label, stay.calendar_rules?.gap_nights ?? null, 1, STAY_GAP_NIGHTS.max, { optional: true, hint: STAY_GAP_NIGHTS.detail }),
        number('stay.calendar_rules.last_minute_days', STAY_LAST_MINUTE.days_label, stay.calendar_rules?.last_minute_days ?? null, 0, STAY_LAST_MINUTE.max_days, { optional: true, hint: STAY_LAST_MINUTE.detail }),
        number('stay.calendar_rules.last_minute_min_nights', STAY_LAST_MINUTE.label, stay.calendar_rules?.last_minute_min_nights ?? null, 1, MAX_STAY_NIGHTS, { optional: true }),
        // Monday first, as the rules store them; an empty day keeps the default minimum.
        ...Array.from({ length: 7 }, (_, day): CatalogField => {
          const saved = stay.calendar_rules?.day_of_week_min_nights?.[day] ?? -1
          const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 1 + day)))
          return number(`stay.calendar_rules.day_of_week_min_nights.${day}`, t('minimum_nights_when_checking_in_on_value_1', { value_1: weekday }), saved > 0 ? saved : null, 1, MAX_STAY_NIGHTS,
            { optional: true, placeholder: t('use_default') })
        }),
        // The choices Airbnb's own listing editor offers, and the home's value when it holds another one Airbnb takes.
        ...(([['booking_lead_time', [0, 24, 48, 72, 168]], ['max_days_notice', [-1, 90, 180, 270, 365, 0]], ['turnover_days', STAY_TURNOVER_DAYS]] as const).map(([field, offered]): CatalogField => ({
          // A choice's body carries the number Airbnb takes; the base keeps the other calendar rules.
          key: `stay.calendar_rules.${field}`, label: STAY_LISTING_SETTING_LABELS[field].label, hint: STAY_LISTING_SETTING_LABELS[field].detail, kind: 'select', optional: true,
          value: stay.calendar_rules?.[field] === undefined ? '' : String(stay.calendar_rules[field]),
          choices: [...offered, ...(stay.calendar_rules?.[field] === undefined || (offered as readonly number[]).includes(stay.calendar_rules[field]) ? [] : [stay.calendar_rules[field]])].map(value => ({ value: String(value), label: STAY_LISTING_SETTING_LABELS[field].choice(value), body: { [field]: value } })) })))],
      stay.calendar_rules ? { stay: { calendar_rules: stay.calendar_rules } } : {},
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
  if (screen === 'description') {
    return { title: t('description'), presentation: dashboardPresentation, fields: [], back_to: base, rows: [
      link('listing-description', t('listing_description'), product.description ?? '', `${base}/description/listing-description`),
      ...fields.map(field => link(field.key, field.name, typeof product.details[field.key] === 'string' ? String(product.details[field.key]) : '', `${base}/description/${field.key}`))] }
  }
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

/** What a product's variants sell for: an index of its prices and one leaf per price, saved through the one product operation.  */
async function readPriceScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument | null> {
  if (screen !== 'price' && !screen.startsWith('price/amounts/')) return null
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const { product, locations } = await loadDashboardProduct(event, { slug }, null, productId, { editor: true })
  // A home's price is its nightly price, read with the home.
  if (product.kind === 'stay') return null
  const currency = (await getDashboardMemberContext(event, { organizationSlug: slug })).organization.default_currency
  if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
  const digits = currencyFractionDigits(currency)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const recurring = !product.booking && !product.order_url && (MEMBERSHIP_KINDS as readonly string[]).includes(product.kind)
  const offer = (variant: (typeof product.variants)[number], locationId: string | null) => offeredPrice(variant.prices, { currency, location_id: locationId, at: new Date().toISOString() }, !product.booking && (MEMBERSHIP_KINDS as readonly string[]).includes(product.kind))
  const placed = product.locations.length ? (locations ?? []).filter(place => product.locations.some(binding => binding.location_id === place.id)) : []
  if (screen === 'price') {
    const row = (id: string, label: string, summary: string, to: string, leaf: string): CatalogRow =>
      ({ id, label, summary, to, document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, leaf) } })
    const summary = (variant: (typeof product.variants)[number], locationId: string | null) => {
      const price = offer(variant, locationId)
      return price ? `${formatMinorAmount(price.unit_amount, currency)}${price.type === 'recurring' ? ` / ${billingCadence(price)}` : ''}` : t('no_price_set')
    }
    const rows = placed.length
      ? placed.flatMap(place => product.variants.map(variant => row(`${variant.id}:${place.id}`, product.variants.length > 1 ? `${variant.name} · ${place.title}` : t('price_at_value_1', { value_1: place.title }),
        `${summary(variant, place.id)}${place.status === 'active' ? '' : t('location_inactive')}`, `${base}/price/amounts/${encodeURIComponent(variant.id)}?location_id=${encodeURIComponent(place.id)}`, `price/amounts/${variant.id}/${place.id}`)))
      : product.variants.map(variant => row(variant.id, product.variants.length > 1 ? variant.name : t('price'), summary(variant, null), `${base}/price/amounts/${encodeURIComponent(variant.id)}`, `price/amounts/${variant.id}`))
    return { title: t('price'), presentation: dashboardPresentation, fields: [], back_to: base, rows }
  }
  const [variantId, locationId = null] = screen.slice('price/amounts/'.length).split('/')
  const variant = product.variants.find(entry => entry.id === variantId)
  const place = locationId === null ? null : placed.find(entry => entry.id === locationId)
  if (!variant || (locationId !== null && !place)) throw new HTTPError({ statusCode: 404, message: 'Price not found' })
  const current = offer(variant, locationId)
  // A price in force in the scope is changed in place; where only a neutral one applies, the location gets its own.
  const own = current && current.location_id === locationId ? current : null
  const major = (minor: number | undefined) => minor === undefined ? '' : (minor / 10 ** digits).toFixed(digits)
  const billingKey = (billing: PriceBilling) => billing.type === 'one_time' ? 'one_time' : `${billing.interval}:${billing.interval_count}`
  const billingOf = (price: NonNullable<typeof current>): PriceBilling => price.type === 'recurring'
    ? { type: 'recurring', interval: price.recurring_interval!, interval_count: price.recurring_interval_count! } : { type: 'one_time' }
  const choices: Array<{ value: string; billing: PriceBilling; label: string }> = recurring ? [
    { value: 'one_time', billing: { type: 'one_time' }, label: t('once') },
    { value: 'month:1', billing: { type: 'recurring', interval: 'month', interval_count: 1 }, label: t('every_month') }] : []
  if (recurring && current && current.type === 'recurring' && !choices.some(choice => choice.value === billingKey(billingOf(current)))) {
    choices.push({ value: billingKey(billingOf(current)), billing: billingOf(current), label: t('every_value_1', { value_1: billingCadence(current) }) })
  }
  const amountKey = (index: number) => `variants.0.prices.${index}.unit_amount`
  const amount = (index: number, extra: Partial<CatalogField> = {}): CatalogField =>
    ({ key: amountKey(index), label: platformText(locale, 'cms.amount_value_1', { value_1: currency }), kind: 'money', value: major(current?.unit_amount), optional: true, minor_digits: digits, ...extra })
  const currentBilling = current ? billingKey(billingOf(current)) : 'one_time'
  const changed = choices.filter(choice => choice.value !== currentBilling).map(choice => choice.value)
  const scoped = { currency, location_id: locationId, ...(current ? { tax_behavior: current.tax_behavior } : {}) }
  const wording = product.variants.length === 1
  return {
    title: place ? t('price_at_value_1', { value_1: place.title }) : product.variants.length === 1 ? t('price') : variant.name, presentation: dashboardPresentation, rows: [],
    save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, back_to: `${base}/price`,
    fields: [
      // Where no price is the scope's own yet, the price the save creates takes the chosen charge.
      ...(choices.length > 1 && !own ? [
        { key: 'billing', label: t('charged'), kind: 'radio', value: currentBilling,
          choices: choices.map(choice => ({ value: choice.value, label: choice.label, body: choice.billing.type === 'recurring'
            ? { 'variants.0.prices.0.type': 'recurring', 'variants.0.prices.0.recurring_interval': choice.billing.interval, 'variants.0.prices.0.recurring_interval_count': choice.billing.interval_count } : {} })) } satisfies CatalogField,
        amount(0),
      ] : choices.length > 1 ? [
        { key: 'billing', label: t('charged'), kind: 'radio', value: currentBilling, hint: current?.type === 'recurring' ? t('bought_as_a_membership_on_your_website_with_no_date_to_book') : undefined,
          choices: choices.map(choice => ({ value: choice.value, label: choice.label, body: choice.value === currentBilling ? {} : {
            'variants.0.prices.0.active': false, 'variants.0.prices.1.currency': currency, 'variants.0.prices.1.location_id': locationId, 'variants.0.prices.1.tax_behavior': current?.tax_behavior ?? 'unspecified',
            ...(choice.billing.type === 'recurring' ? { 'variants.0.prices.1.type': 'recurring', 'variants.0.prices.1.recurring_interval': choice.billing.interval, 'variants.0.prices.1.recurring_interval_count': choice.billing.interval_count } : {}) } })) } satisfies CatalogField,
        amount(0, { visible_when: [{ field: 'billing', values: [currentBilling] }] }),
        amount(1, { visible_when: [{ field: 'billing', values: changed }] }),
      ] : [amount(0)]),
      ...(wording ? [{ key: `details.${PRICING_NOTE_HANDLE}`, label: t(locationId ? 'price_wording_all_locations' : 'price_wording'), kind: 'text', value: String(product.details[PRICING_NOTE_HANDLE] ?? ''),
        optional: true, empty_as_null: true, hint: t('optional'), placeholder: product.kind === 'dish' ? 'Market price' : 'Price on request' } satisfies CatalogField] : []),
    ],
    commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}`, method: 'PATCH', return_to: `${base}/price`,
      base: { updated_at: product.updated_at, variants: [{ id: variant.id, prices: [own ? { id: own.id } : scoped] }], ...(wording ? { details_mode: 'merge' } : {}) } },
  }
}

/** What belongs to an offering beyond its settings: the page it has and who has joined it. */
async function readOfferingScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument | null> {
  if (screen !== 'members' && screen !== 'page' && screen !== 'shipping') return null
  const locale = applicationLocale(event)
  const t = (key: string) => platformText(locale, `cms.${key}`)
  if (screen === 'shipping') {
    // How a physical item ships: the times to send it, and the packed parcel each variant ships in, which weight-based rates and customs read.
    const { product } = await loadDashboardProduct(event, { slug }, null, productId, { editor: true })
    const unit = (label: string, suffix: string) => `${label} (${suffix})`
    const parcel = product.variants.flatMap((variant, index): CatalogField[] => {
      const named = (label: string) => product.variants.length > 1 ? `${variant.name} · ${label}` : label
      const measure = (key: 'weight_grams' | 'length_mm' | 'width_mm' | 'height_mm', label: string, digits: number): CatalogField =>
        ({ key: `variants.${index}.${key}`, label: named(label), kind: 'money', value: variant[key] === null ? '' : String(variant[key] / 10 ** digits), optional: true, minor_digits: digits })
      return [measure('weight_grams', unit(t('packed_weight'), t('kg')), 3), measure('length_mm', unit(`${t('packed_size')} · ${t('length')}`, t('cm')), 1), measure('width_mm', unit(`${t('packed_size')} · ${t('width')}`, t('cm')), 1), measure('height_mm', unit(`${t('packed_size')} · ${t('height')}`, t('cm')), 1),
        { key: `variants.${index}.country_of_origin`, label: named(t('country_of_origin')), kind: 'text', value: variant.country_of_origin ?? '', optional: true, empty_as_null: true, max_length: 2, trim: true, hint: t('two_letter_code_such_as_th') },
        { key: `variants.${index}.hs_code`, label: named(t('hs_code')), kind: 'text', value: variant.hs_code ?? '', optional: true, empty_as_null: true, trim: true, hint: t('the_customs_tariff_code_such_as_6913_90') }]
    })
    const days = (key: 'processing_days' | 'made_to_order_days', label: string): CatalogField =>
      ({ key, label: unit(label, t('days')), kind: 'number', value: product[key] === null ? '' : String(product[key]), optional: true, min: 0, max: 365 })
    return { title: platformText(locale, 'shop.shipping'), presentation: dashboardPresentation, rows: [], fields: [days('processing_days', t('ships_from_stock_in')), days('made_to_order_days', t('made_to_order_in')), ...parcel],
      lead: t('shipping_times_are_business_days_the_parcel_is_the_packed_box_used'), save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true,
      commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/products/${encodeURIComponent(productId)}`, method: 'PATCH',
        return_to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`, base: { updated_at: product.updated_at, variants: product.variants.map(variant => ({ id: variant.id })) } } }
  }
  if (screen === 'page') {
    const { product } = await loadDashboardProduct(event, { slug }, null, productId, { editor: true })
    // The page is website content: a role that cannot read it has no such section.
    const { env, organization } = await readDashboardMemberResources(event, { slug }, [])
    if (!await roleAllows({ ...memberAccessPrincipal(organization, { env, event }), permissions: { content: ['read'] } })) throw new HTTPError({ statusCode: 404, statusMessage: t('page_not_found') })
    const back = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
    if (product.page) return { title: t('page_content'), presentation: dashboardPresentation, fields: [], back_to: back,
      rows: [{ id: 'page', label: product.page.title, summary: t('edit_page_content'), icon: 'i-lucide-file-text', to: `/dashboard/${encodeURIComponent(slug)}/website/pages/${encodeURIComponent(product.page.id)}` }] }
    // A service with no page gets one, bound to it in the same write: its name as the first title and its slug under /services/.
    return { title: t('page_content'), presentation: dashboardPresentation, rows: [], fields: [], allow_unchanged: true, save_label: t('create_page'), cancel_label: t('cancel'), desktop_cancel: true, empty_title: t('no_page'), empty_illustration: '/images/empty-states/pages.webp',
      commit: { kind: 'submit_request', path: `/api/editor/organizations/${encodeURIComponent(product.organization_id)}/pages`, method: 'POST', return_to: `${back}/page`,
        base: { product_id: product.id, path: `/services/${product.slug}`, title: product.name, page_type: 'recipe', recipe: 'service-detail', blocks: [] } } }
  }
  const { db, env, organization, userId } = await readDashboardMemberResources(event, { slug }, [])
  await authorizePayments({ organizationId: organization.id, userId, role: organization.role }, 'read')
  const memberships = await organizationMemberships(db, env, organization.id, productId)
  const day = (at: string) => formatCalendarDate(at.slice(0, 10), locale, { month: 'short', day: 'numeric', year: 'numeric' })
  return { title: t('members'), presentation: dashboardPresentation, fields: [], back_to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`,
    ...(memberships.length ? {} : { empty_title: t('no_members_yet'), empty_illustration: '/images/empty-states/memberships.webp' }),
    rows: memberships.map(membership => ({ id: membership.id, label: membership.member_name ?? membership.member_email ?? t('member'), icon: 'i-lucide-user',
      summary: [membershipStateLabels(locale)[membership.state], membership.terms, membership.current_period_end ? `${membership.state === 'cancelling' ? 'Access until' : 'Next payment'} ${day(membership.current_period_end)}` : null].filter(Boolean).join(' · '),
      to: `/dashboard/${encodeURIComponent(slug)}/bookings/payment/${encodeURIComponent(membership.payments[0]!.id)}` })) }
}

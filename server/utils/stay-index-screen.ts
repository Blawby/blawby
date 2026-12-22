import { STAY_SETUP_MIN_PHOTOS, stayListingPhotos } from '~/shared/stay-home-setup'
import { lodgingBookingChoices } from '~/shared/lodging-booking'
import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { catalogPreview, prepareDashboardProductRead } from '~/server/utils/dashboard-editor-resources'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { unitHomePresent, unitHomeStaysSql, unitHomePresentSql, stayHomeMemberScope, prepareStayHomeCore, stayAccessFor, stayHomeStatus } from '~/server/domain/stays'
import { PRICING_NOTE_HANDLE, type ProductDetailKey, productDetailFields, isStayFocusedDetail, stayHouseRuleLines } from '~/shared/product-details'
import { stayAlarmLines, staySafetyLines } from '~/shared/stay-safety'
import { STAY_ALARM_AMENITIES, stayAmenityAvailability, stayAmenities, stayCancellationPolicies, stayLongTermCancellationPolicies, stayCheckInMethods, stayCheckoutTasks, stayListingTypes, stayPropertyTypeGroups, stayPropertyTypes } from '~/shared/stay-listing'
import { stayHomeAccessibilityDefinitions } from '~/shared/stay-accessibility'
import { stayArrivalSummary } from '~/shared/stay-arrival'
import { stayPhotoTourTasks } from '~/shared/stay-photos'
import { automaticMessagesLink } from '~/shared/inbox-screen'
import { agreementLabel } from '~/shared/agreements'
import { formatMinorAmount } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { summarizeProductPrices } from '~/utils/product-money'
import { formQuestionsSummary } from '~/server/utils/form-question-editing'
import { formatPostalAddress } from '~/utils/postal-address'
import { formatTime } from '~/utils/timezone'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { STAY_PRICING_RULE_TYPES, stayWeekendPrice, type StayPricingRuleType } from '~/shared/bookings'
import { memberProfilePlan } from '~/server/utils/account-screen'
import { stayAvailabilitySettings, stayLocationMap } from '~/server/utils/listing-screen'
import { DURATION_DISCOUNTS, stayDiscountRows } from '~/server/utils/stay-home-screen'
import { platformText } from '~/shared/platform-locales'
import { catalogProductDocument, listingScreenEndpoint, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

/**
 * A product's editor as a pane: a stay's cards of the listing and the private arrival guide beside them, another offering's own editor document at
 * `locationId`'s scope. The product, and for the guide its home, in one batch.
 */
export function stayIndexScreenPane(event: H3Event, slug: string, productId: string, screen: string, locationId: string | null = null): MemberPane<CatalogScreenDocument> | null {
  if (screen !== 'index' && screen !== 'arrival' && screen !== 'arrival-preview') return null
  const listing = prepareDashboardProductRead(productId)
  const plan = screen === 'index' ? null : prepareStayHomeCore(productId)
  // Whether the home is linked to an Airbnb listing: removing one stops its sync, removing any other only leaves Blawby.
  const linked = { query: `SELECT EXISTS (SELECT 1 FROM product_airbnb_listings WHERE organization_id = ${BATCH_VIEWER.organization} AND product_id = ?) AS linked,
    (SELECT json_group_array(json_object('internal_name', internal_name, 'removed_at', removed_at, 'timezone', timezone, 'unit_stays', unit_stays) ORDER BY internal_name, product_id) FROM (
      SELECT sibling.internal_name, sibling.product_id, sp.removed_at, place.timezone, CASE WHEN sp.removed_at IS NULL THEN '[]' ELSE ${unitHomeStaysSql('sibling')} END AS unit_stays FROM product_stay_configs source
      JOIN product_stay_configs sibling ON sibling.organization_id = source.organization_id AND sibling.unit_id = source.unit_id AND sibling.product_id <> source.product_id
      JOIN products sp ON sp.organization_id = sibling.organization_id AND sp.id = sibling.product_id
      JOIN business_locations place ON place.organization_id = sibling.organization_id AND place.id = sibling.location_id
      WHERE source.organization_id = ${BATCH_VIEWER.organization} AND source.product_id = ? AND (${BATCH_VIEWER.organizationWide} = 1 OR ${stayHomeMemberScope('sibling', BATCH_VIEWER.member, BATCH_VIEWER.role!)}) AND ${unitHomePresentSql('sibling', 'sp')})) AS unit_home_names`, params: [productId, productId] }
  // The overview's About the host card: the profile of the member looking after the home, in the same batch.
  const profile = screen === 'index' ? memberProfilePlan({ sql: BATCH_VIEWER.organization }, { sql: `(SELECT c.assigned_member_id FROM product_booking_configs c JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
    WHERE c.product_id = ? AND c.organization_id = ${BATCH_VIEWER.organization} AND p.kind = 'stay')`, params: [productId] }, applicationLocale(event)) : null
  return { slug, statements: [...listing.queries, ...plan?.queries ?? [], linked, ...profile ? [profile.query] : []], read: async resources => {
    const read = await listing.read(resources.rows.slice(0, listing.queries.length), { ...resources, locale: applicationLocale(event) }, locationId)
    if (read.product.kind !== 'stay') {
      if (screen !== 'index' || !read.offering) throw new HTTPError({ statusCode: 404, message: 'This Product editor document is unavailable', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
      return read.offering
    }
    const plans = listing.queries.length + (plan?.queries.length ?? 0)
    const context = resources.rows[plans]!.results[0] as { linked: number; unit_home_names: string }
    const airbnbLinked = Number(context.linked) === 1
    // The host's profile row exists only while they are a member, so a home whose host has left shows its assignment and no profile.
    const host = profile && resources.rows[plans + 1]!.results.length ? profile.read(resources.rows[plans + 1]!) : null
    return stayIndexScreen(event, slug, productId, read, resources, plan ? plan.read(resources.rows.slice(listing.queries.length, plans)) : null, airbnbLinked, screen === 'arrival-preview', (JSON.parse(context.unit_home_names) as Array<{ internal_name: string; removed_at: string | null; timezone: string; unit_stays: string }>).filter(unitHomePresent).map(home => home.internal_name), host)
  } }
}

async function stayIndexScreen(event: H3Event, slug: string, productId: string, { product, locations, collections, preview_url, custom_link_url, host_profile_published, assigned_member_name }: Awaited<ReturnType<ReturnType<typeof prepareDashboardProductRead>['read']>>,
  { env, organization }: MemberResources, home: ReturnType<ReturnType<typeof prepareStayHomeCore>['read']> | null, airbnbLinked: boolean, showArrivalPreview: boolean, unitNames: string[], host: CatalogRow | null): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const stay = product.stay
  if (product.kind !== 'stay' || !stay) throw new HTTPError({ statusCode: 404, message: 'Listing not found' })
  const canPreview = await roleAllows({ ...memberAccessPrincipal(organization, { env, event }), permissions: { content: ['read'] } })
  const currency = organization.default_currency
  if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const arrival = home !== null
  const count = (n: number, one: string, many: string) => t(n === 1 ? one : many, { value_1: n })
  const guide = arrival ? '?guide=arrival' : ''
  const listing = (leaf: string) => ({ kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, leaf) })
  const field = (leaf: string) => catalogProductDocument(slug, productId, null, leaf)
  const row = (id: string, label: string, summary: string, extra: Partial<CatalogRow> = {}): CatalogRow =>
    ({ id, label, summary, to: `${base}/${id}${guide}`, document: listing(id), ...extra })
  const filters = [{ value: 'space', label: t('your_space'), to: base, document: listing('index') },
    { value: 'arrival', label: t('arrival_guide'), to: `${base}?guide=arrival`, document: listing('arrival') }]
  const houseRules = stayHouseRuleLines(product.details, value => formatTime(value, locale), locale)
  const safetyLines = staySafetyLines(product.details, undefined, locale)
  const alarmLines = stayAlarmLines(stay.amenity_answers, product.details, undefined, locale)
  const arrivalSummary = stayArrivalSummary(stay, value => formatTime(value, locale), { check_in: t('check_in'), checkout: t('checkout'), not_set: t('not_set') })
  // The check-in window and the checkout time, each read once for every place that shows them.
  const checkInWindow = stay.check_in_time === null ? t('not_set') : stay.check_in_end_time === null ? formatTime(stay.check_in_time, locale)
    : t('value_1_to_value_2', { value_1: formatTime(stay.check_in_time, locale), value_2: formatTime(stay.check_in_end_time, locale) })
  const checkoutTime = stay.check_out_time === null ? t('not_set') : formatTime(stay.check_out_time, locale)
  // House rules lead with the times and the guest limit, as the guest reads them.
  const houseRuleSummary = [arrivalSummary, stay.max_guests === 1 ? t('one_guest_maximum') : t('value_1_guests_maximum', { value_1: stay.max_guests }), ...houseRules].join('\n')
  const preview: CatalogRow | undefined = preview_url ? { id: 'view', label: t('view'), icon: 'i-lucide-eye', to: `${base}?editMode=preview&previewViewport=desktop` } : undefined
  const frame = { title: t('listing_editor'), presentation: dashboardPresentation, fields: [], row_style: 'cards' as const, image_size: 56, filters, filter_label: t('listing_editor_sections'), filter_style: 'segmented' as const, active_filter: arrival ? 'arrival' : 'space', preview: catalogPreview(locale, t('listing_preview'), preview_url ?? null, canPreview), ...(preview && !arrival ? { floating_action: preview } : {}) }

  if (home) {
    const manages = (await stayAccessFor(memberAccessPrincipal(organization, { env, event }))).manage
    const add = t('add_details')
    const items = [
      row('arrival-time', t('check_in_checkout'), arrivalSummary, { columns: [
        { label: t('check_in'), value: checkInWindow }, { label: t('checkout'), value: checkoutTime }] }),
      row('directions', t('directions'), home.directions || add, { placeholder: !home.directions }),
      row('check-in-method', t('check_in_method'), home.check_in_method ? stayCheckInMethods(locale)[home.check_in_method].label : add, { placeholder: !home.check_in_method }),
      row('wifi', t('wifi_details'), home.wifi_network || add, { placeholder: !home.wifi_network }),
      row('house-manual', t('house_manual'), home.house_manual || add, { placeholder: !home.house_manual }),
      row('house-rules', t('house_rules'), houseRuleSummary),
      row('checkout-instructions', t('checkout_instructions'), home.checkout_instructions.map(entry => stayCheckoutTasks(locale)[entry.task].label).join('\n') || add, { placeholder: !home.checkout_instructions.length }),
      // Who cleans the home is its team's cleaning order, kept by the people who manage it.
      ...manages ? [{ id: 'cleaning', label: t('who_cleans'), summary: t('the_home_s_cleaners_and_who_gets_each_clean'), to: `${base}/team/cleaning`, document: listing('team/cleaning') }] : [],
      row('turnover-checklist', t('turnover_checklist'), home.turnover_checklist_items ? count(home.turnover_checklist_items, 'value_1_item', 'value_1_items') : add, { placeholder: !home.turnover_checklist_items }),
      { id: 'automatic-messages', label: t('automatic_messages'), summary: t('messages_every_guest_gets_on_their_own_such_as_check_in_details'), icon: 'i-lucide-message-square-text', ...automaticMessagesLink(slug, productId) },
    ]
    const { labels } = catalogPreview(locale, t('arrival_guide'), null, true)
    const detail = (id: string, label: string, summary: string | null): CatalogRow[] => summary ? [{ id, label, summary }] : []
    const steps = home.checkout_instructions.map(entry => [stayCheckoutTasks(locale)[entry.task].label, entry.details].filter(Boolean).join(' · '))
    const arrivalPreview: CatalogRow[] = showArrivalPreview ? [
      { id: 'team-preview', label: product.name, heading: true, summary: t('private_preview_for_your_team') },
      { id: 'arrival-time', label: t('check_in_checkout'), summary: arrivalSummary },
      ...detail('directions', t('directions'), home.directions),
      ...detail('check-in-method', t('check_in_method'), home.check_in_method ? stayCheckInMethods(locale)[home.check_in_method].label : null),
      ...detail('check-in-instructions', t('check_in_instructions'), home.check_in_instructions),
      ...detail('wifi-network', t('wifi_network'), home.wifi_network),
      ...detail('wifi-password', t('wifi_password'), home.wifi_password),
      ...detail('house-manual', t('house_manual'), home.house_manual),
      ...detail('house-rules', t('house_rules'), houseRules.join('\n')),
      ...detail('guest-safety', t('guest_safety'), [...safetyLines, ...alarmLines].join('\n')),
      ...detail('checkout-instructions', t('checkout_instructions'), steps.join('\n')),
    ] : []
    return { ...frame, rows: items,
      preview: { title: t('arrival_guide'), url: null, labels, ...(showArrivalPreview ? { rows: arrivalPreview } : {}) },
      floating_action: { id: 'view', label: t('view'), icon: 'i-lucide-eye', to: `${base}?guide=arrival&editMode=preview&previewViewport=desktop` },
    }
  }

  const photos = stayListingPhotos(product)
  const unscoped = [null, ...(locations ?? []).map(place => place.id)].map(location_id => ({ currency, location_id }))
  // Pricing reads as Airbnb's "$225 – $750 per night": the lowest to the highest nightly price, a weekend adjustment included.
  const prices = summarizeProductPrices(product.variants, unscoped, true)
  const adjustment = stay.calendar_rules?.weekend_adjustment_percent
  const nightlyAmounts = prices.lowest && prices.highest ? [prices.lowest.unit_amount, prices.highest.unit_amount].flatMap(amount => [amount, stayWeekendPrice(amount, adjustment, currency)!]) : []
  const money = (amount: number) => formatMinorAmount(amount, currency, locale, 'omit_whole_fraction')
  const nightly = nightlyAmounts.length ? t('value_1_per_night', { value_1: Math.min(...nightlyAmounts) === Math.max(...nightlyAmounts) ? money(Math.min(...nightlyAmounts))
    : t('value_1_to_value_2', { value_1: money(Math.min(...nightlyAmounts)), value_2: money(Math.max(...nightlyAmounts)) }) }) : null
  // The Discounts card, as Airbnb's: each saved discount on its own line.
  const rules = stay.calendar_rules?.pricing_rules ?? []
  const percent = new Intl.NumberFormat(locale, { style: 'percent' })
  const discountLines = [
    ...DURATION_DISCOUNTS.flatMap(({ id, nights }) => rules.filter(rule => rule.rule_type === 'STAYED_AT_LEAST_X_DAYS' && rule.threshold_one === nights)
      .map(rule => t(`value_1_${id}_discount`, { value_1: percent.format(rule.price_change / 100) }))),
    ...(Object.keys(STAY_PRICING_RULE_TYPES) as StayPricingRuleType[]).flatMap(type => stayDiscountRows(type, rules, locale, t, type === 'STAYED_AT_LEAST_X_DAYS').entries.map(entry => t('value_1_dot_value_2', { value_1: entry.percent, value_2: entry.window }))),
  ]
  // The Availability card, as Airbnb's: the minimum, then the maximum and the advance notice once the host has set them.
  const availabilityLines = stayAvailabilitySettings(stay, locale, airbnbLinked).entries.filter(({ id, field }) => ['maximum-nights', 'advance-notice'].includes(id) && field.value !== '')
    .map(({ field, summary }) => t('value_1_dot_value_2', { value_1: field.label, value_2: summary }))
  const priceRoute = (leaf: string) => ({ to: `${base}/${leaf}`, document: listing(leaf) })
  const pricingNote = product.details[PRICING_NOTE_HANDLE]
  const safety = [...safetyLines, ...alarmLines]
  // House rules and guest safety as Airbnb's icon rows: the first three, then how many more.
  const firstLine = (line: string) => line.split('\n')[0]!
  const alarms = STAY_ALARM_AMENITIES.filter(code => stayAmenityAvailability(stay.amenity_answers, code) !== null).map(code => stayAmenities(locale)[code].icon)
  const safetyFeatures = [...safetyLines.map(line => ({ label: firstLine(line), icon: 'i-lucide-triangle-alert' })),
    ...alarmLines.map((line, index) => ({ label: firstLine(line), icon: alarms[index] }))]
  const ruleFeatures = [
    { label: t('check_in_value_1', { value_1: checkInWindow }), icon: 'i-lucide-clock' },
    { label: t('checkout_value_1', { value_1: checkoutTime }), icon: 'i-lucide-clock' },
    { label: stay.max_guests === 1 ? t('one_guest_maximum') : t('value_1_guests_maximum', { value_1: stay.max_guests }), icon: 'i-lucide-users' },
    ...houseRules.map(line => ({ label: firstLine(line), icon: 'i-lucide-notebook-pen' })),
  ]
  const iconRows = (features: Array<{ label: string; icon?: string }>) => ({ features: features.slice(0, 3), ...features.length > 3 ? { more_label: t('value_1_more', { value_1: features.length - 3 }) } : {} })
  const place = (locations ?? []).find(entry => entry.id === stay.location_id)
  const published = product.publications.some(entry => entry.organization_id === organization.id && entry.published)
  const state = stayHomeStatus({ live: stay.live, published })
  const draft = state === 'draft'
  const hasPrice = Boolean(nightly)
  const typeLabel = stay.listing_type ? `${stayListingTypes(locale)[stay.listing_type].label}${stay.property_type_group ? ` · ${stayPropertyTypeGroups(locale)[stay.property_type_group].label}` : ''}`
    : stay.property_type ? `${stayPropertyTypes(locale)[stay.property_type].label}${stay.property_type_group ? ` · ${stayPropertyTypeGroups(locale)[stay.property_type_group].label}` : ''}` : ''
  const numbers = new Intl.NumberFormat(locale)
  const units = new Intl.PluralRules(locale)
  const rooms = ([[stay.bedrooms, 'bedroom'], [stay.beds, 'bed'], [stay.bathrooms, 'bathroom']] as const)
    .flatMap(([value, unit]) => value === null ? [] : [unit === 'bedroom' && value === 0 ? platformText(locale, 'stay.studio') : t(`photo_tour_${unit}_${units.select(value) === 'one' ? 'one' : 'other'}`, { value_1: numbers.format(value) })]).join(' · ')
  const photoTasks = stayPhotoTourTasks(stay.photo_rooms, photos.length).length
  const amenityLines = stay.amenities.map(code => stayAmenities(locale)[code]).sort((left, right) => left.label.localeCompare(right.label))
  const answered = stay.accessibility.filter(answer => answer.available !== null)
  const memberships = (collections ?? []).filter(entry => product.collections.some(binding => binding.collection_id === entry.id)).map(entry => entry.name)
  const attributes = productDetailFields('stay', locale).filter(definition => ![PRICING_NOTE_HANDLE, 'tagline'].includes(definition.key) && !isStayFocusedDetail(definition.key))
  const given = (key: ProductDetailKey) => { const value = product.details[key]; return Array.isArray(value) ? value.length > 0 : typeof value === 'string' ? Boolean(value.trim()) : typeof value === 'boolean' }
  const shown = (key: ProductDetailKey) => { const value = product.details[key]; return Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : value === true ? t('on') : value === false ? t('off_ca7981') : t('not_provided') }
  // Airbnb's order: Pricing, Discounts, Availability and Guests, then the description and amenities, then Location, About the host, House rules, Guest safety and Cancellation, with Custom link after them.
  const order = ['publication', 'photo', 'internal-name', 'name', 'property-type', 'rooms', 'price', 'discounts', 'availability', 'unit', 'guests', 'description', 'page', 'amenities', 'accessibility', 'location', 'team', 'house-rules', 'guest-safety', 'cancellation', 'custom-link', 'security-deposit', 'agreement', 'questions', 'featured', 'collections']
  const rank = (id: string) => { const at = order.indexOf(id); return at === -1 ? order.length : at }
  const rows = [
    { ...row('publication', draft ? t('complete_steps_to_publish') : t(state),
      draft ? (hasPrice ? photos.length < STAY_SETUP_MIN_PHOTOS ? t('add_count_photos', { count: STAY_SETUP_MIN_PHOTOS }) : host_profile_published ? t('review_and_publish_your_listing') : t('publish_your_host_profile') : t('add_a_nightly_price')) : published ? (product.active ? t('your_listing_is_visible_on_your_website') : t('your_listing_is_visible_bookings_are_paused')) : t('your_listing_is_hidden_from_your_website_publish_it_when_you_re')),
    ...(draft ? { icon: 'i-lucide-list-checks' } : { status: state === 'listed' ? 'success' as const : 'neutral' as const }) },
    { ...row('photo', t('photos_5e3147'), photos.length ? count(photos.length, 'value_1_photo', 'value_1_photos') : t('add_your_first_photo'), {
      placeholder: !photos.length, photo_summary: rooms, ...(photoTasks ? { note: { status: 'warning', label: photoTasks === 1 ? t('you_have_1_task') : t('you_have_value_1_tasks', { value_1: photoTasks }) } } : {}),
    }), photos: photos.slice(0, 3).map(mediaStillUrl).filter((url): url is string => Boolean(url)) },
    // Homes sharing availability with this one, which the host chose: a card naming them once there are any, until then an Add detail choice.
    ...(unitNames.length ? [row('unit', t('same_unit_as'), `${new Intl.ListFormat(locale).format(unitNames)}\n${t('same_unit_summary')}`)] : []),
    row('internal-name', t('internal_name'), stay.internal_name ?? '', { summary_style: 'title' }),
    { ...row('name', t('listing_title'), product.name || t('not_named_yet'), { placeholder: !product.name, ...(product.name ? { summary_style: 'title' as const } : {}) }), document: field('name') },
    row('description', t('description'), product.description || t('nothing_written_yet'), { placeholder: !product.description }),
    ...(product.page ? [{ id: 'page', label: t('page_content'), summary: product.page.title,
      ...(canPreview ? { to: `/dashboard/${encodeURIComponent(slug)}/website/pages/${encodeURIComponent(product.page.id)}`, native: 'page', query: { page_id: product.page.id } } : {}) }] : []),
    row('price', t('pricing'), nightly || (typeof pricingNote === 'string' && pricingNote.trim() ? pricingNote : t('no_price_set')), { placeholder: !nightly && !(typeof pricingNote === 'string' && pricingNote.trim()), ...priceRoute('price') }),
    row('discounts', t('stay_price_discounts'), discountLines.length ? '' : t('stay_setup_discounts'), { placeholder: !discountLines.length, ...discountLines.length ? { lines: discountLines } : {}, ...priceRoute('price') }),
    row('custom-link', t('custom_link'), custom_link_url ?? (product.slug || t('not_set'))),
    row('property-type', t('property_type'), typeLabel || t('choose_property_type'), { placeholder: !typeLabel }),
    row('rooms', t('rooms_and_beds'), rooms || t('none_set'), { placeholder: stay.bedrooms === null && stay.beds === null && stay.bathrooms === null }),
    { ...row('amenities', t('amenities'), amenityLines.length ? count(amenityLines.length, 'value_1_amenity', 'value_1_amenities') : t('no_amenities_selected'), { placeholder: !amenityLines.length }),
      features: amenityLines.slice(0, 3).map(({ label, icon }) => ({ label, icon })), ...(amenityLines.length > 3 ? { more_label: t('value_1_more', { value_1: amenityLines.length - 3 }) } : {}) },
    row('accessibility', t('accessibility_features'), answered.map(answer => answer.available === false ? t('value_1_not_available', { value_1: stayHomeAccessibilityDefinitions(locale)[answer.feature].label }) : stayHomeAccessibilityDefinitions(locale)[answer.feature].label).join(', ') || t('add_details'), { placeholder: !answered.length }),
    row('cancellation', t('cancellation_policy'), [stay.cancellation_policy ? stayCancellationPolicies(locale)[stay.cancellation_policy].label + t('for_short_term_stays') : t('no_policy_set'),
      ...stay.long_term_cancellation_policy ? [t('value_1_for_long_term_stays', { value_1: stayLongTermCancellationPolicies(locale)[stay.long_term_cancellation_policy].label })] : [],
      ...stay.non_refundable_option ? [t('non_refundable')] : []].join('\n'),
    { placeholder: !stay.cancellation_policy && !stay.long_term_cancellation_policy }),
    { ...row('agreement', agreementLabel('stay', false, locale), product.agreement_template ? t('your_template') : product.agreement?.file_name ?? platformText(locale, 'cms_semantics.no_agreement'), { placeholder: !product.agreement && !product.agreement_template }) },
    row('booking', platformText(locale, 'cms_metadata.registry.booking_settings_f06170'), lodgingBookingChoices(locale).find(choice => choice.value === stay.confirmation_mode)!.label),
    row('availability', t('availability'), '', { lines: [t('value_1_value_2_minimum', { value_1: stay.min_nights, value_2: stay.min_nights === 1 ? t('night') : t('nights') }), ...availabilityLines] }),
    row('guests', t('number_of_guests'), count(stay.max_guests, 'value_1_guest', 'value_1_guests')),
    row('security-deposit', t('security_deposit'), stay.deposit_minor === null ? platformText(locale, 'cms_semantics.no_deposit') : formatMinorAmount(stay.deposit_minor, currency), { placeholder: stay.deposit_minor === null }),
    { ...row('house-rules', t('house_rules'), houseRuleSummary), ...iconRows(ruleFeatures) },
    { ...row('guest-safety', t('guest_safety'), safety.join('\n') || t('add_details'), { placeholder: !safety.length }), ...iconRows(safetyFeatures) },
    // The map leads the Location card, as Airbnb's: the area guests see, or the pin, over the address.
    { ...row('location', t('location'), place ? formatPostalAddress(place.address) || t('add_address') : t('the_listing_s_saved_location_could_not_be_found'), { placeholder: !place?.address }),
      ...place ? { map: stayLocationMap(place, locale) } : {} },
    // About the host, as Airbnb's: the portrait of the member looking after the home, its name, then its reviews, rating and time hosting.
    { ...row('team', t('about_the_host'), host ? host.label : stay.assigned_member_id ? assigned_member_name ?? t('assigned_member_not_found_in_this_business') : t('unassigned')),
      ...host ? { avatar: true as const, image: host.image ?? null, image_size: 64, lines: [host.label, ...host.stat_card!.figures.map(figure => t('host_figure_value_1_value_2', { value_1: figure.value, value_2: figure.label }))] } : {} },
    { ...row('questions', t('questions'), formQuestionsSummary(stay.questions, locale), { placeholder: !stay.questions.length }), icon: 'i-lucide-message-square-text', document: undefined },
    ...attributes.filter(definition => given(definition.key)).map(definition => ({ ...row(definition.key, definition.name, shown(definition.key), { placeholder: product.details[definition.key] === undefined }),
      to: `${base}/attributes/${encodeURIComponent(definition.id)}${guide}`, document: field(`attributes/${definition.id}`) })),
    ...(memberships.length ? [{ ...row('collections', t('collections'), memberships.join(', ')), document: field('collections') }] : []),
  ].sort((left, right) => rank(left.id) - rank(right.id)) satisfies CatalogRow[]
  const details = [...unitNames.length ? [] : [row('unit', t('same_unit_as'), '', { optional_detail: true })],
    ...attributes.filter(definition => !given(definition.key)).map(definition => ({ ...row(definition.key, definition.name, '', { optional_detail: true }),
      to: `${base}/attributes/${encodeURIComponent(definition.id)}`, document: field(`attributes/${definition.id}`) }))]
  // Owners and admins remove the listing here: it leaves Blawby, or is kept removed for its stays, and a home linked to Airbnb stops syncing. Nothing restores it.
  const removable = await roleAllows({ ...memberAccessPrincipal(organization, { env, event }), permissions: { products: ['delete'] } })
  const name = stay.internal_name || product.name
  const remove: CatalogRow[] = removable ? [{ id: 'remove', label: t('remove_listing'), icon: 'i-lucide-trash-2', action: { kind: 'request', label: t('remove_listing'),
    requests: [{ path: `/api/editor/organizations/${encodeURIComponent(organization.id)}/products/${encodeURIComponent(productId)}`, method: 'DELETE' }],
    confirm: { title: t('remove_value_1', { value_1: name }), detail: t(airbnbLinked ? 'remove_listing_detail' : 'remove_unlinked_listing_detail'), confirm_label: t('remove_value_1', { value_1: name }), cancel_label: t('cancel') },
    return_to: `/dashboard/${encodeURIComponent(slug)}/products` } }] : []
  return { ...frame, add_detail_label: t('add_detail'), rows: [...rows, ...details, ...remove],
    read_ahead: ['price', 'availability', 'agreement'].flatMap(id => rows.find(row => row.id === id)?.to ?? []),
    ...(canPreview ? { localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: 'product', resource_id: productId, resource_label: product.name,
      fields: [{ key: 'name', label: t('name'), source: product.name }, { key: 'description', label: t('description'), source: product.description, multiline: true, rows: 4 }],
      settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization` } } : {}) }

}

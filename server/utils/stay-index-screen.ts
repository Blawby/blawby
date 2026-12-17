import { lodgingBookingChoices } from '~/shared/lodging-booking'
import { HTTPError, type H3Event } from 'nitro'
import type { MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { catalogPreview, prepareDashboardProductRead } from '~/server/utils/dashboard-editor-resources'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { unitHomePresent, unitHomeStaysSql, unitHomePresentSql, stayHomeMemberScope, prepareStayHomeCore, stayAccessFor, stayHomeStatus } from '~/server/domain/stays'
import { PRICING_NOTE_HANDLE, type ProductDetailKey, productDetailFields, isStayFocusedDetail, stayHouseRuleLines } from '~/shared/product-details'
import { stayAlarmLines, staySafetyLines } from '~/shared/stay-safety'
import { stayAmenities, stayCancellationPolicies, stayLongTermCancellationPolicies, stayCheckInMethods, stayCheckoutTasks, stayListingTypes, stayPropertyTypeGroups, stayPropertyTypes } from '~/shared/stay-listing'
import { stayHomeAccessibilityDefinitions } from '~/shared/stay-accessibility'
import { stayArrivalSummary } from '~/shared/stay-arrival'
import { stayPhotoTourTasks } from '~/shared/stay-photos'
import { automaticMessagesLink } from '~/shared/inbox-screen'
import { agreementLabel } from '~/shared/agreements'
import { formatMinorAmount } from '~/shared/prices'
import { isCurrencyCode } from '~/shared/currencies'
import { uniqueMediaAssets, mediaStillUrl } from '~/shared/media-placement-contract'
import { formatProductPriceRange, summarizeProductPrices } from '~/utils/product-money'
import { formQuestionsSummary } from '~/utils/form-question-editing'
import { formatPostalAddress } from '~/utils/postal-address'
import { formatTime } from '~/utils/timezone'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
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
  return { slug, statements: [...listing.queries, ...plan?.queries ?? [], linked], read: async resources => {
    const read = await listing.read(resources.rows.slice(0, listing.queries.length), { ...resources, locale: applicationLocale(event) }, locationId)
    if (read.product.kind !== 'stay') {
      if (screen !== 'index' || !read.offering) throw new HTTPError({ statusCode: 404, message: 'This Product editor document is unavailable', data: { code: 'PRODUCT_SCREEN_NOT_FOUND', field: 'screen' } })
      return read.offering
    }
    const plans = listing.queries.length + (plan?.queries.length ?? 0)
    const context = resources.rows[plans]!.results[0] as { linked: number; unit_home_names: string }
    const airbnbLinked = Number(context.linked) === 1
    return stayIndexScreen(event, slug, productId, read, resources, plan ? plan.read(resources.rows.slice(listing.queries.length, plans)) : null, airbnbLinked, screen === 'arrival-preview', (JSON.parse(context.unit_home_names) as Array<{ internal_name: string; removed_at: string | null; timezone: string; unit_stays: string }>).filter(unitHomePresent).map(home => home.internal_name))
  } }
}

async function stayIndexScreen(event: H3Event, slug: string, productId: string, { product, locations, collections, preview_url, custom_link_url, host_profile_published, assigned_member_name }: Awaited<ReturnType<ReturnType<typeof prepareDashboardProductRead>['read']>>,
  { env, organization }: MemberResources, home: ReturnType<ReturnType<typeof prepareStayHomeCore>['read']> | null, airbnbLinked: boolean, showArrivalPreview: boolean, unitNames: string[]): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const stay = product.stay
  if (product.kind !== 'stay' || !stay) throw new HTTPError({ statusCode: 404, message: 'Listing not found' })
  const canPreview = await roleAllows({ ...memberAccessPrincipal(organization, { env, event }), permissions: { content: ['read'] } })
  const currency = organization.default_currency
  if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const arrival = home !== null
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const guide = arrival ? '?guide=arrival' : ''
  const listing = (leaf: string) => ({ kind: 'catalog_screen' as const, endpoint: listingScreenEndpoint(slug, productId, leaf) })
  const field = (leaf: string) => catalogProductDocument(slug, productId, null, leaf)
  const row = (id: string, label: string, summary: string, extra: Partial<CatalogRow> = {}): CatalogRow =>
    ({ id, label, summary, to: `${base}/${id}${guide}`, document: listing(id), ...extra })
  const filters = [{ value: 'space', label: t('your_space'), to: base, document: listing('index') },
    { value: 'arrival', label: t('arrival_guide'), to: `${base}?guide=arrival`, document: listing('arrival') }]
  const houseRules = stayHouseRuleLines(product.details, value => formatTime(value, locale), locale)
  const arrivalSummary = stayArrivalSummary(stay, value => formatTime(value, locale), { check_in: t('check_in'), checkout: t('checkout'), not_set: t('not_set') })
  // House rules lead with the times and the guest limit, as the guest reads them.
  const houseRuleSummary = [arrivalSummary, stay.max_guests === 1 ? t('one_guest_maximum') : t('value_1_guests_maximum', { value_1: stay.max_guests }), ...houseRules].join('\n')
  const preview: CatalogRow | undefined = preview_url ? { id: 'view', label: t('view'), icon: 'i-lucide-eye', to: `${base}?editMode=preview&previewViewport=desktop` } : undefined
  const frame = { title: t('listing_editor'), presentation: dashboardPresentation, fields: [], row_style: 'cards' as const, image_size: 56, filters, filter_label: t('listing_editor_sections'), filter_style: 'segmented' as const, active_filter: arrival ? 'arrival' : 'space', preview: catalogPreview(locale, t('listing_preview'), preview_url ?? null, canPreview), ...(preview && !arrival ? { floating_action: preview } : {}) }

  if (home) {
    const manages = (await stayAccessFor(memberAccessPrincipal(organization, { env, event }))).manage
    const add = t('add_details')
    const items = [
      row('arrival-time', t('check_in_checkout'), arrivalSummary, { columns: [
        { label: t('check_in'), value: stay.check_in_time === null ? t('not_set') : [stay.check_in_time, stay.check_in_end_time].filter((value): value is string => value !== null).map(value => formatTime(value, locale)).join(' – ') },
        { label: t('checkout'), value: stay.check_out_time === null ? t('not_set') : formatTime(stay.check_out_time, locale) }] }),
      row('directions', t('directions'), home.directions || add, { placeholder: !home.directions }),
      row('check-in-method', t('check_in_method'), home.check_in_method ? stayCheckInMethods(locale)[home.check_in_method].label : add, { placeholder: !home.check_in_method }),
      row('wifi', t('wifi_details'), home.wifi_network || add, { placeholder: !home.wifi_network }),
      row('house-manual', t('house_manual'), home.house_manual || add, { placeholder: !home.house_manual }),
      row('house-rules', t('house_rules'), houseRuleSummary),
      row('checkout-instructions', t('checkout_instructions'), home.checkout_instructions.map(entry => stayCheckoutTasks(locale)[entry.task].label).join('\n') || add, { placeholder: !home.checkout_instructions.length }),
      // Who cleans the home is its team's cleaning order, kept by the people who manage it.
      ...manages ? [{ id: 'cleaning', label: t('who_cleans'), summary: t('the_home_s_cleaners_and_who_gets_each_clean'), to: `${base}/team/cleaning`, document: listing('team/cleaning') }] : [],
      row('turnover-checklist', t('turnover_checklist'), home.turnover_checklist_items ? count(home.turnover_checklist_items, t('item_4a33ea'), t('items_5f3c4f')) : add, { placeholder: !home.turnover_checklist_items }),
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
      ...detail('guest-safety', t('guest_safety'), [...staySafetyLines(product.details, undefined, locale), ...stayAlarmLines(stay.amenity_answers, product.details, undefined, locale)].join('\n')),
      ...detail('checkout-instructions', t('checkout_instructions'), steps.join('\n')),
    ] : []
    return { ...frame, rows: items,
      preview: { title: t('arrival_guide'), url: null, labels, ...(showArrivalPreview ? { rows: arrivalPreview } : {}) },
      floating_action: { id: 'view', label: t('view'), icon: 'i-lucide-eye', to: `${base}?guide=arrival&editMode=preview&previewViewport=desktop` },
    }
  }

  const photos = uniqueMediaAssets([...(product.image ? [product.image] : []), ...product.gallery]).filter(photo => photo.kind === 'image')
  const unscoped = [null, ...(locations ?? []).map(place => place.id)].map(location_id => ({ currency, location_id }))
  const nightly = formatProductPriceRange(summarizeProductPrices(product.variants, unscoped, true), locale, 'narrowSymbol')
  const pricingNote = product.details[PRICING_NOTE_HANDLE]
  const safety = [...staySafetyLines(product.details, undefined, locale), ...stayAlarmLines(stay.amenity_answers, product.details, undefined, locale)]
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
  const order = ['publication', 'photo', 'internal-name', 'name', 'custom-link', 'property-type', 'rooms', 'price', 'availability', 'guests', 'description', 'page', 'amenities', 'accessibility', 'location', 'house-rules', 'guest-safety', 'cancellation', 'security-deposit', 'agreement', 'team', 'questions', 'featured', 'collections']
  const rank = (id: string) => { const at = order.indexOf(id); return at === -1 ? order.length : at }
  const rows = [
    { ...row('publication', draft ? t('complete_steps_to_publish') : t(state),
      draft ? (hasPrice ? host_profile_published ? t('review_and_publish_your_listing') : t('publish_your_host_profile') : t('add_a_nightly_price')) : published ? (product.active ? t('your_listing_is_visible_on_your_website') : t('your_listing_is_visible_bookings_are_paused')) : t('your_listing_is_hidden_from_your_website_publish_it_when_you_re')),
    ...(draft ? { icon: 'i-lucide-list-checks' } : { status: state === 'listed' ? 'success' as const : 'neutral' as const }) },
    { ...row('photo', t('photos_5e3147'), photos.length ? count(photos.length, t('photo_55c64d'), t('photos')) : t('add_your_first_photo'), {
      placeholder: !photos.length, photo_summary: rooms, ...(photoTasks ? { note: { status: 'warning', label: photoTasks === 1 ? t('you_have_1_task') : t('you_have_value_1_tasks', { value_1: photoTasks }) } } : {}),
    }), photos: photos.slice(0, 3).map(mediaStillUrl).filter((url): url is string => Boolean(url)) },
    row('unit', t('same_unit_as'), [unitNames.length ? new Intl.ListFormat(locale).format(unitNames) : '', t('same_unit_summary')].filter(Boolean).join('. ')),
    row('internal-name', t('internal_name'), stay.internal_name ?? '', { summary_style: 'title' }),
    { ...row('name', t('listing_title'), product.name || t('not_named_yet'), { placeholder: !product.name, ...(product.name ? { summary_style: 'title' as const } : {}) }), document: field('name') },
    row('description', t('description'), product.description || t('nothing_written_yet'), { placeholder: !product.description }),
    ...(product.page ? [{ id: 'page', label: t('page_content'), summary: product.page.title,
      ...(canPreview ? { to: `/dashboard/${encodeURIComponent(slug)}/website/pages/${encodeURIComponent(product.page.id)}`, native: 'page', query: { page_id: product.page.id } } : {}) }] : []),
    row('price', t('pricing'), nightly || (typeof pricingNote === 'string' && pricingNote.trim() ? pricingNote : t('no_price_set')), { placeholder: !nightly && !(typeof pricingNote === 'string' && pricingNote.trim()), to: `${base}/price`, document: listing('price'), ...(nightly ? { summary_style: 'title' } : {}) }),
    row('custom-link', t('custom_link'), custom_link_url ?? (product.slug || t('not_set'))),
    row('property-type', t('property_type'), typeLabel || t('choose_property_type'), { placeholder: !typeLabel }),
    row('rooms', t('rooms_and_beds'), rooms || t('none_set'), { placeholder: stay.bedrooms === null && stay.beds === null && stay.bathrooms === null }),
    { ...row('amenities', t('amenities'), amenityLines.length ? count(amenityLines.length, t('amenity'), t('amenities_514362')) : t('no_amenities_selected'), { placeholder: !amenityLines.length }),
      features: amenityLines.slice(0, 3).map(({ label, icon }) => ({ label, icon })), ...(amenityLines.length > 3 ? { more_label: t('value_1_more', { value_1: amenityLines.length - 3 }) } : {}) },
    row('accessibility', t('accessibility_features'), answered.map(answer => `${stayHomeAccessibilityDefinitions(locale)[answer.feature].label}${answer.available === false ? ': Not available' : ''}`).join(', ') || t('add_details'), { placeholder: !answered.length }),
    row('cancellation', t('cancellation_policy'), [stay.cancellation_policy ? stayCancellationPolicies(locale)[stay.cancellation_policy].label + t('for_short_term_stays') : t('no_policy_set'),
      ...stay.long_term_cancellation_policy ? [t('value_1_for_long_term_stays', { value_1: stayLongTermCancellationPolicies(locale)[stay.long_term_cancellation_policy].label })] : [],
      ...stay.non_refundable_option ? [t('non_refundable')] : []].join('\n'),
    { placeholder: !stay.cancellation_policy && !stay.long_term_cancellation_policy }),
    { ...row('agreement', agreementLabel('stay', false, locale), product.agreement_template ? t('your_template') : product.agreement?.file_name ?? platformText(locale, 'cms_semantics.no_agreement'), { placeholder: !product.agreement && !product.agreement_template }) },
    row('booking', platformText(locale, 'cms_metadata.registry.booking_settings_f06170'), lodgingBookingChoices(locale).find(choice => choice.value === stay.confirmation_mode)!.label),
    row('availability', t('availability'), t('value_1_value_2_minimum', { value_1: stay.min_nights, value_2: stay.min_nights === 1 ? t('night') : t('nights') })),
    row('guests', t('number_of_guests'), `${stay.max_guests} ${stay.max_guests === 1 ? t('guest_84983c') : t('guests_21d1f8')}`, { summary_style: 'title' }),
    row('security-deposit', t('security_deposit'), stay.deposit_minor === null ? platformText(locale, 'cms_semantics.no_deposit') : formatMinorAmount(stay.deposit_minor, currency), { placeholder: stay.deposit_minor === null }),
    row('house-rules', t('house_rules'), houseRuleSummary),
    row('guest-safety', t('guest_safety'), safety.join('\n') || t('add_details'), { placeholder: !safety.length }),
    row('location', t('location'), place ? formatPostalAddress(place.address) || t('add_address') : t('the_listing_s_saved_location_could_not_be_found'), { placeholder: !place?.address }),
    { ...row('team', t('looked_after_by'), stay.assigned_member_id ? assigned_member_name ?? t('assigned_member_not_found_in_this_business') : t('unassigned')) },
    { ...row('questions', t('questions'), formQuestionsSummary(stay.questions, locale), { placeholder: !stay.questions.length }), icon: 'i-lucide-message-square-text', document: undefined },
    ...attributes.filter(definition => given(definition.key)).map(definition => ({ ...row(definition.key, definition.name, shown(definition.key), { placeholder: product.details[definition.key] === undefined }),
      to: `${base}/attributes/${encodeURIComponent(definition.id)}${guide}`, document: field(`attributes/${definition.id}`) })),
    ...(memberships.length ? [{ ...row('collections', 'Collections', memberships.join(', ')), document: field('collections') }] : []),
  ].sort((left, right) => rank(left.id) - rank(right.id)) satisfies CatalogRow[]
  const details = attributes.filter(definition => !given(definition.key)).map(definition => ({ ...row(definition.key, definition.name, '', { optional_detail: true }),
    to: `${base}/attributes/${encodeURIComponent(definition.id)}`, document: field(`attributes/${definition.id}`) }))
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

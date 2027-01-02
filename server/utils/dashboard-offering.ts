import type { ListingStatus } from '~/server/integrations/channex/listing-status'
import { listingChannelRows } from '~/server/utils/stay-publication-screen'
import { translationControl } from '~/server/utils/localization'
import type { Product } from '~/server/types/products'
import type { CatalogListEdit, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { catalogMenuLink, catalogProductDocument, contentScreenEndpoint } from '~/shared/catalog-routes'
import type { ProductEditorContext } from '~/server/utils/dashboard-editor-resources'
import { prepareDashboardLocations } from '~/server/utils/dashboard-context'
import { prepareCollectionList, productKindChangeBlock } from '~/server/utils/product-management'
import { BATCH_VIEWER, isOrganizationWideRole, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { MEMBER_NAME_SQL } from '~/shared/member-scheduling'
import { PRODUCT_KIND_ICONS, productKindLabels, editableProductKinds, isStayFocusedDetail, productDetailFields, detailsOutsideKind } from '~/shared/product-details'
import { isCurrencyCode } from '~/shared/currencies'
import { isMembershipProduct, offeredPrice } from '~/shared/memberships'
import { formatProductMoney, formatProductPriceRange, summarizeProductPrices } from '~/utils/product-money'
import { mediaStillUrl, uniqueMediaAssets } from '~/shared/media-placement-contract'
import { agreementLabel } from '~/shared/agreements'
import { getVerticalCopy, normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import { VERTICAL_PRODUCT_KINDS } from '~/config/cms-registry'
import { isLegalPractice } from '~/utils/site-routing'
import { HTTPError } from 'nitro'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { platformText } from '~/shared/platform-locales'
import { formQuestionsSummary } from '~/server/utils/form-question-editing'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { BatchQuery } from '~/server/db'

/** The complete orders needed by the Collections editor's add, move and remove actions. */
export const dashboardCollectionOrder: BatchQuery = {
  // Start with the business's collections so the collection order index serves each lookup.
  query: `SELECT cp.collection_id, cp.product_id FROM collections c CROSS JOIN collection_products cp ON cp.collection_id = c.id
    WHERE c.organization_id = editor_product.organization_id AND ${BATCH_VIEWER.organizationWide} = 1 ORDER BY cp.collection_id, cp.sort_order, cp.product_id`,
  params: [],
}

export function prepareDashboardOffering(organizationId: string | { sql: string }, productId: string) {
  const organization = typeof organizationId === 'string' ? '?' : organizationId.sql
  const params = typeof organizationId === 'string' ? [organizationId] : []
  const assignment = (action: 'read' | 'update') => ({ user: BATCH_VIEWER.user, unrestricted: roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ products: [action] })) })
  const locationPlan = prepareDashboardLocations(organizationId, assignment('read'), true)
  const collectionPlan = prepareCollectionList({ organizationId, assignedUserId: assignment('update') })
  const collectionEnd = locationPlan.queries.length + collectionPlan.queries.length
  const readMembers = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ members: ['read'] }))
  const queries: BatchQuery[] = [...locationPlan.queries, ...collectionPlan.queries, {
    query: `SELECT ${MEMBER_NAME_SQL} AS name FROM member m JOIN user u ON u.id = m.userId
      LEFT JOIN member_scheduling ms ON ms.member_id = m.id AND ms.organization_id = m.organizationId
      WHERE m.organizationId = ${organization} AND m.id IN (SELECT assigned_member_id FROM product_booking_configs WHERE organization_id = m.organizationId AND product_id = ?) AND (${readMembers} OR m.userId = ${BATCH_VIEWER.user})`,
    params: [...params, productId],
  }, {
    // A physical item's sellable stock: active variants at active locations that still offer it, read with the rest of the editor.
    query: `SELECT COALESCE(SUM(l.available), 0) AS available,
      editor_product.kind = 'stay' AND EXISTS (SELECT 1 FROM product_airbnb_listings a
        WHERE a.organization_id = editor_product.organization_id AND a.product_id = editor_product.id) AS mapped
      FROM inventory_levels l JOIN product_variants v ON v.organization_id = l.organization_id AND v.id = l.product_variant_id
      JOIN product_locations pl ON pl.organization_id = l.organization_id AND pl.product_id = v.product_id AND pl.location_id = l.location_id AND pl.active = 1
      JOIN business_locations bl ON bl.organization_id = l.organization_id AND bl.id = l.location_id AND bl.status = 'active'
      WHERE l.organization_id = ${organization} AND v.product_id = ? AND v.inventory_tracked = 1 AND v.active = 1`,
    params: [...params, productId],
  }, {
    query: `SELECT p.id AS value, p.name AS label FROM products p
      JOIN product_booking_configs c ON c.organization_id=p.organization_id AND c.product_id=p.id
      WHERE p.organization_id=editor_product.organization_id AND editor_product.kind='item'
        AND p.kind IN ('experience','service','table') AND p.removed_at IS NULL
      ORDER BY p.name,p.id`,
  }]
  return { queries, async read(rows: D1Result[], product: Product, locationId: string | null, context: Pick<ProductEditorContext, 'env' | 'organization' | 'locale'>,
    publicLinks: { publicUrl: string | null; publicUrls: Record<string, string>; listing_status: ListingStatus }) {
    const { env, organization, locale = 'en' } = context
    const principal = memberAccessPrincipal(organization, { env })
    const manages = await roleAllows({ ...principal, permissions: { products: ['update'] } })
    const wide = isOrganizationWideRole(organization.role)
    const canPreview = await roleAllows({ ...principal, permissions: { content: ['read'] } })
    const currency = organization.default_currency
    if (!isCurrencyCode(currency)) throw new Error('Unsupported organization currency')
    const missing = (message: string): never => { throw new HTTPError({ statusCode: 404, message }) }
    const { locations } = locationPlan.read(rows.slice(0, locationPlan.queries.length), context.organization.id)
    const collections = collectionPlan.read(rows.slice(locationPlan.queries.length, collectionEnd))
    const assigned = (rows[collectionEnd]!.results as { name: string }[])[0]?.name ?? null
    const stock = (rows[collectionEnd + 1]!.results as { available: number; mapped: number }[])[0]
    if (!stock || !Number.isSafeInteger(stock.available) || stock.available < 0) throw new Error('The offering stock could not be read')
    const stocked = stock.available
    const stay = product.kind === 'stay'
    const location = locationId && locationId !== 'online' ? locations.find(place => place.id === locationId && product.locations.some(binding => binding.location_id === place.id)) ?? missing('Offering not found at this location') : null
    const service = product.kind === 'service'
    const dish = product.kind === 'dish'
    const experience = product.kind === 'experience'
    const item = product.kind === 'item'
    const booking = product.booking
    const copy = getVerticalCopy(service ? 'service' : experience ? 'experience' : organization.vertical, locale)
    const published = product.publications.some(row => row.organization_id === organization.id && row.published)
    const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
    const description = t(service ? 'short_description' : experience ? 'what_you_ll_do' : 'description')
    const placeLabel = t(service ? 'offices' : experience ? 'venues' : 'locations')
    // The sections the offering is in, each name once: a section of the same name at every location is one section to the reader, and its own screen lists where.
    const sectionsSummary = () => [...new Set(collections.filter(section => product.collections.some(row => row.collection_id === section.id)).map(section => section.name))].join(', ')
    const bookingLabel = t(service ? 'consultations_8963a0' : experience ? 'bookings_4e5f81' : 'scheduling')
    const priceLabel = location ? t('price_at_value_1', { value_1: location.title }) : t(service ? 'consultation_pricing' : 'price')
    const orderUrlLabel = t(dish ? 'ordering_link' : item ? 'external_link' : service ? 'external_consultation_link' : 'external_booking_link')
    const title = t(dish ? 'dish_editor' : service ? 'practice_area_editor' : experience ? 'experience_editor' : item ? 'item_editor' : 'table_editor')
    const web = `/dashboard/${encodeURIComponent(organization.slug)}/products/${encodeURIComponent(productId)}`
    const webParams = new URLSearchParams()
    if (locationId) webParams.set('location_id', locationId)
    if (product.kind === 'dish') webParams.set('kind', 'dish')
    const webQuery = webParams.size ? `?${webParams}` : ''
    const params = { product_id: productId, ...(locationId ? { location_id: locationId } : {}) }
    const endpoint = `/api/editor/organizations/${encodeURIComponent(organization.id)}/products/${encodeURIComponent(productId)}`
    const fieldLink = (field: string) => catalogProductDocument(organization.slug, productId, locationId, field)
    const form = (title: string, fields: CatalogScreenDocument['fields'], lead?: string,
      write?: Partial<Extract<CatalogScreenDocument['commit'], { kind: 'save_catalog_fields' }>>, desktopCancel = true): CatalogScreenDocument => ({
      title, fields, lead, rows: [], presentation: dashboardPresentation, desktop_cancel: desktopCancel ? true : undefined, save_label: t('save'), cancel_label: t('cancel'), close_on_save: true,
      commit: { kind: 'save_catalog_fields', resource: 'product', method: 'PATCH', record_id: product.id,
        path: endpoint, body: { updated_at: product.updated_at, ...(fields.some(field => field.section === 'details') ? { details_mode: 'merge' } : {}) }, ...write },
    })
    const publicUrls = publicLinks.publicUrl ? [['item', publicLinks.publicUrl] as const] : Object.entries(publicLinks.publicUrls)
    const link_cards = publicUrls.map(([id, url]) => {
      const place = locations.find(entry => entry.id === id)
      return { id, title: place ? t('link_value_1', { value_1: place.title }) : t('link'), url, open_label: t('open'), copy_label: t('copy'),
        copied_label: t('copied'), copy_error: t('copy_failed_select_the_link') }
    })
    const name = t(stay ? 'listing_title' : 'name')
    const airbnbMapped = stay && stock.mapped === 1
    const field_documents: Record<string, CatalogScreenDocument> = {
      name: form(name, [{ key: 'name', label: name, kind: 'text', value: product.name, trim: true, max_length: PRODUCT_LIMITS.name, text_editor: { counted: true, ...airbnbMapped ? { counter_limit: 50 } : {} } }], airbnbMapped ? t('stay_airbnb_title_limit') : undefined),
    }
    const details = productDetailFields(product.kind, locale)
    const legal = isLegalPractice(organization.vertical)
    const gift = product.details.gift_voucher === true
    const eligible = rows[collectionEnd + 2]!.results as Array<{ value: string; label: string }>
    const amountLabel = platformText(locale, 'gift_vouchers.amount_only')
    const definitions = details.filter(definition => definition.key !== 'pricing_note' && !isStayFocusedDetail(definition.key)
      && (definition.key !== 'gift_voucher' || !legal)
      && (definition.key !== 'eligible_product_id' || gift))
    const text = (value: unknown) => Array.isArray(value) ? value.join('\n') : typeof value === 'string' ? value : ''
    for (const definition of definitions) {
      const value = product.details[definition.key]
      const kind = definition.key === 'featured' || definition.key === 'eligible_product_id' ? 'radio' : definition.value_type === 'boolean' ? 'toggle' : definition.value_type === 'list.single_line_text' ? 'tags' :
        definition.value_type === 'multi_line_text' ? 'textarea' : 'text'
      // A list of facts says what it is for and gives examples of its values, in a law office's words on a practice area.
      const listed = kind === 'tags' ? `${definition.key}${service && ['included_items', 'what_to_bring'].includes(definition.key) ? '_service' : ''}` : null
      field_documents[`attributes/${definition.id}`] = form(definition.name, [{
        key: definition.key, section: 'details', label: definition.name, kind, value: kind === 'toggle' || definition.key === 'featured' ? String(value === true) : text(value),
        ...(definition.key === 'featured' ? { choice_layout: 'cards' as const, choices: [
          { value: 'true', label: definition.name, description: definition.description, body: { details: { featured: true } } },
          { value: 'false', label: t('not_featured'), description: t(`not_featured_description_${product.kind}`), body: { details: { featured: false } } },
        ] } : {}),
        ...(definition.key === 'eligible_product_id' ? {
          choices: [{ value: '', label: amountLabel }, ...eligible], choice_layout: 'cards' as const,
        } : {}),
        optional: true, empty_as_null: true, max_length: definition.validations.max_length,
        ...(listed ? { values: Array.isArray(value) ? value : [], max_items: definition.validations.max_items, placeholder: t('add_a_value'), hint: t(`product_detail_examples_${listed}`) } : {}),
      }], listed ? t(`product_detail_purpose_${listed}`) : definition.key === 'gift_voucher' || definition.key === 'eligible_product_id' ? definition.description : undefined, undefined, false)
      if (definition.key === 'featured') field_documents[`attributes/${definition.id}`]!.commit = { kind: 'submit_request', path: endpoint, method: 'PATCH', base: { updated_at: product.updated_at, details_mode: 'merge' }, return_to: `${web}${webQuery}` }
    }
    const collectionEditor = wide || stay ? (order: D1Result): CatalogScreenDocument => {
      const noun = dish ? 'section' : 'collection'
      const memberships = new Map<string, string[]>()
      for (const { collection_id, product_id } of order.results as { collection_id: string; product_id: string }[]) {
        const ids = memberships.get(collection_id)
        if (ids) ids.push(product_id)
        else memberships.set(collection_id, [product_id])
      }
      const endpointFor = (id: string) => `/api/editor/organizations/${encodeURIComponent(organization.id)}/collections/${encodeURIComponent(id)}/products`
      const targets = collections.map(collection => {
        const place = collection.location_id ? locations.find(location => location.id === collection.location_id) ?? missing('Collection location not found') : null
        return { id: collection.id, label: collection.name, image: mediaStillUrl(collection.image),
          summary: place ? place.title + (place.status === 'active' ? '' : ` · ${t('location_inactive_de72b0')}`) : t('shared_by_every_location'),
          expected_ids: memberships.get(collection.id) ?? [], path: endpointFor(collection.id),
        }
      })
      const chooseTarget = t(dish ? 'choose_a_section' : 'choose_a_collection')
      const actionRow = (id: string, mode: CatalogListEdit['mode'], label: string, overrides: Partial<CatalogListEdit> = {}): CatalogRow => ({
        id, label, action: { kind: 'catalog_list_edit', mode, resource: 'items', label,
          title: mode === 'move' ? t('move_item') : label, save_label: mode === 'move' ? t('move') : mode === 'add' ? t('add') : label, cancel_label: t('cancel'),
          expected_ids: [], choices: [], selected_ids: [product.id], labels: { select_target: chooseTarget, use_current: t('use_current_items') }, ...overrides },
      })
      const saved = new Set(product.collections.map(row => row.collection_id))
      const available = targets.filter(target => !saved.has(target.id))
      return {
        title: t(dish ? 'menu_sections' : 'collections'), fields: [], presentation: dashboardPresentation, image_size: 48,
        empty_title: t(dish ? 'not_in_a_menu_section' : 'not_in_a_collection'),
        toolbar: wide ? [actionRow('add-to-collection', 'add', t(dish ? 'add_to_section' : 'add_to_collection'), {
          targets: available, labels: { select_target: chooseTarget, use_current: t('use_current_items'),
            empty: t(dish ? 'this_dish_is_already_in_every_section' : 'this_item_is_already_in_every_collection') },
        })] : undefined,
        rows: product.collections.flatMap(({ collection_id }) => {
          const collection = collections.find(row => row.id === collection_id) ?? missing('Collection not found')
          const current = targets.find(row => row.id === collection_id) ?? missing('Collection membership not found')
          const source = { collection_id, path: current.path, expected_ids: current.expected_ids }
          const link = catalogMenuLink(organization.slug, collection.location_id, collection.id, undefined, noun)
          return [{ id: collection.id, label: collection.name, image: current.image, image_fit: 'cover', summary: current.summary, ...link },
            ...(wide ? [
              actionRow('move-' + collection.id, 'move', t('move_from_value_1_60522b', { value_1: collection.name }), { ...source, targets: targets.filter(row => row.id !== collection.id),
                labels: { select_target: chooseTarget, empty: t(dish ? 'add_another_section_before_moving_items' : 'add_another_collection_before_moving_items'), use_current: t('use_current_items') } }),
              actionRow('remove-' + collection.id, 'remove', t('remove_from_value_1', { value_1: collection.name }), source),
            ] : []),
          ]
        }),
      }
    } : undefined
    if (stay) {
      return { locations, collections, offering: null, field_documents, collectionEditor, assigned_member_name: assigned, pricing: null, kind_options: [] }
    }
    field_documents.description = form(description, [
      { key: 'description', label: description, kind: 'textarea', value: product.description, optional: true, trim: true, max_length: PRODUCT_LIMITS.description, text_editor: { counted: true } },
    ])
    field_documents['order-url'] = form(orderUrlLabel, [
      { key: 'order_url', label: t('website_address'), kind: 'url', value: product.order_url ?? '', optional: true, trim: true,
        empty_as_null: true, hint: t('optional'), placeholder: 'https://…', max_length: PRODUCT_LIMITS.orderUrl },
    ], t('customers_continue_to_this_website_to_order_or_book_adding_a_link'))
    // Each other type says before Save what it would remove (details it has no field for), or why it cannot be chosen.
    const detailNames = new Map(productDetailFields(product.kind, locale).map(field => [field.key, field.name]))
    const offered = VERTICAL_PRODUCT_KINDS[normalizeVertical(organization.vertical) as OrganizationVertical]
    const label = productKindLabels(locale, legal || gift)
    const kindOptions = editableProductKinds(product.kind, offered)
      .filter(value => value !== 'item' || !legal || item)
      .map(value => ({ value, label: label[value] }))
    const kindChoice = (value: Product['kind']) => {
      const block = productKindChangeBlock(product, value)
      if (block) return { disabled: true as const, description: t(block === 'bookings' ? 'kind_unavailable_with_bookings' : 'kind_unavailable_with_goods') }
      const removed = detailsOutsideKind(value, product.details).map(key => detailNames.get(key)!)
      return removed.length ? { description: t('kind_change_removes_value_1', { value_1: new Intl.ListFormat(locale, { type: 'conjunction' }).format(removed) }) } : {}
    }
    if (manages) field_documents.kind = form(t('type'), [{ key: 'kind', label: t('type'), kind: 'radio', value: product.kind,
      choices: kindOptions.map(option => ({ ...option, icon: PRODUCT_KIND_ICONS[option.value], ...kindChoice(option.value) })),
    }])
    const canPublish = wide && manages
    const acceptsBookings = Boolean(booking) || experience || product.kind === 'table'
    const availabilityLabel = t(service ? 'accept_consultation_requests' : acceptsBookings ? 'accept_bookings' : 'accept_orders')
    if (canPublish) field_documents['publication/visibility'] = form(t('status'), [{
      key: 'published', label: t('published'), kind: 'toggle', value: String(published),
    }], t(service ? 'choose_whether_clients_can_see_this_offering_on_your_website' : 'choose_whether_customers_can_see_this_offering_on_your_website'), {
      path: endpoint + '/publication', method: 'PUT', body: undefined,
    }, false)
    if (!service || booking) field_documents['publication/availability'] = form(availabilityLabel, [{
      key: 'active', label: availabilityLabel, kind: 'toggle', value: String(product.active),
    }], t(service ? 'your_page_can_stay_visible_while_consultation_requests_are_paused' : acceptsBookings
      ? 'your_page_can_stay_visible_while_bookings_are_paused' : 'your_page_can_stay_visible_while_orders_are_paused'), undefined, false)
    const publicationRow = (field: string, label: string, summary: string): CatalogRow => ({
      id: field, label, summary, to: `${web}/publication/${field}${webQuery}`, native: `publication-${field}`,
      query: params, document: fieldLink(`publication/${field}`),
    })
    const availability = t(service ? 'accepting_consultation_requests' : acceptsBookings ? 'accepting_new_bookings' : 'accepting_new_orders')
    const paused = t(service ? 'consultation_requests_paused' : acceptsBookings ? 'bookings_paused' : 'orders_paused')
    field_documents.publication = {
      title: t('status'), rows: [
        ...(canPublish ? [publicationRow('visibility', t('show_on_website'), t(published ? service ? 'visible_to_clients' : 'visible_to_customers' : service ? 'hidden_from_clients' : 'hidden_from_customers'))] : []),
        ...(!service || booking ? [publicationRow('availability', availabilityLabel, product.active ? availability : paused)] : []),
      ], fields: [], presentation: dashboardPresentation,
      link_cards,
    }
    const placeLead = t(service ? 'choose_whether_this_offering_is_visible_and_available_at_this_office_edit'
      : 'choose_whether_this_location_shows_it_and_takes_orders_or_bookings_for')
    const pausedHere = t(service ? 'unavailable_at_this_office' : booking || experience ? 'bookings_paused' : 'orders_paused')
    field_documents.locations = {
      title: placeLabel, fields: [], presentation: dashboardPresentation,
      rows: locations.flatMap(place => {
        const placement = product.locations.find(entry => entry.location_id === place.id)
        if (place.status !== 'active' && !placement) return []
        const field = `locations/${place.id}`
        const shown = placement ? `${t(placement.published ? service ? 'visible_at_this_office' : 'visible_at_this_location' : service ? 'hidden_at_this_office' : 'hidden_at_this_location')}${placement.active ? '' : ` · ${pausedHere}`}` : t('not_offered_here')
        field_documents[field] = form(place.title, [
          { key: 'published', label: t(service ? 'show_at_this_office' : 'show_at_this_location'), kind: 'toggle', value: String(placement?.published === true) },
          { key: 'active', label: t(service ? 'available_at_this_office' : 'accept_at_this_location'), kind: 'toggle', value: String(placement?.active === true) },
        ], placeLead, {
          method: 'PUT', path: endpoint + '/locations/' + encodeURIComponent(place.id), body: undefined,
        }, false)
        if (placement) {
          const label = t(service ? 'remove_from_this_office' : 'remove_from_this_location')
          const returnScope = locationId === place.id ? null : locationId
          const returnParams = new URLSearchParams(webParams)
          if (!returnScope) returnParams.delete('location_id')
          const action: NonNullable<CatalogRow['action']> = { kind: 'remove_product_location', label, title: label,
            detail: t('this_offering_stays_in_your_catalog_and_is_removed_from_value_1', { value_1: place.title }), cancel_label: t('cancel'),
            path: endpoint + '/locations/' + encodeURIComponent(place.id), product_id: product.id, location_id: place.id,
            return_to: web + '/locations' + (returnParams.size ? '?' + returnParams : ''),
            return_document: catalogProductDocument(organization.slug, productId, returnScope, 'locations'),
          }
          field_documents[field]!.rows.push({ id: 'remove-location', label, icon: 'i-lucide-trash-2', action })
        }
        return [{ id: place.id, label: place.title, icon: 'i-lucide-map-pin',
          summary: (place.status === 'active' ? '' : `${t(service ? 'office_inactive' : 'location_inactive_de72b0')} · `) + shown,
          placeholder: !placement, to: `${web}/locations/${encodeURIComponent(place.id)}${webQuery}`,
          native: 'location', query: { ...params, location_id: place.id }, document: fieldLink(field),
        }]
      }),
    }
    const leaf = (id: string, label: string, summary?: string, options: { view?: string; web?: string; query?: Record<string, string>; readonly?: boolean } = {}): CatalogRow => ({
      id, label, summary, ...(options.readonly ? {} : {
        native: options.view ?? id, query: { ...params, ...options.query },
        to: `${web}/${options.web ?? id}${webQuery}`,
        ...(field_documents[options.web ?? id] || id === 'collections' ? { document: fieldLink(options.web ?? id) } : {}),
      }),
    })
    const detail = (key: string) => product.details[key as keyof typeof product.details]
    const selection = { currency, location_id: location?.id ?? null }
    // A membership's variant sells its recurring price; anything booked is priced once.
    const chosenPrice = (variant: typeof product.variants[number]) => offeredPrice(variant.prices, selection, isMembershipProduct(product))
    const locationsUsed = locations.filter(entry => product.locations.some(binding => binding.location_id === entry.id))
    const pricing = { ...selection, variants: product.variants.map(variant => ({
      product_variant_id: variant.id, displayed_price: chosenPrice(variant),
      editable_price: chosenPrice({ ...variant, prices: variant.prices.filter(price => price.location_id === selection.location_id) }),
    })) }
    // With no location chosen the offering is priced as Catalog lists it: across its own and every location's prices.
    const unscoped = [null, ...locations.map(place => place.id)].map(location_id => ({ currency, location_id }))
    const noPrice = t('no_price_set')
    const prices = product.variants.map(variant => {
      const price = location ? chosenPrice(variant) : null
      const amount = (location ? price && formatProductMoney(price, locale, 'narrowSymbol') : formatProductPriceRange(summarizeProductPrices([variant], unscoped, true), locale, 'narrowSymbol'))
        || text(detail('pricing_note')) || noPrice
      return product.variants.length === 1 ? amount : `${variant.name}: ${amount}`
    }).join('\n') || noPrice
    // The offering's pictures lead its editor at a size it is recognised by, as a listing's photo tour does; a practice area needs none, so one
    // without pictures offers them under Add detail.
    const pictures = uniqueMediaAssets([...(product.image ? [product.image] : []), ...product.gallery])
    const photo: CatalogRow = { ...leaf('photo', t('media'), pictures.length ? `${pictures.length} ${pictures.length === 1 ? t('photo_55c64d') : t('photos')}` : t('add_your_first_photo'), { readonly: !wide }),
      placeholder: !pictures.length, photos: pictures.slice(0, 3).map(mediaStillUrl).filter((url): url is string => Boolean(url)), ...(service && !pictures.length ? { optional_detail: true } : {}) }
    // A detail shows its value once the business has given one; until then it waits under Add detail, so a dish is never shown a blank card for a fact it has not been given.
    const detailSummary = (definition: (typeof definitions)[number]) => definition.key === 'featured'
      ? detail('featured') === true ? definition.description : t('not_featured')
      : definition.key === 'gift_voucher' ? gift ? platformText(locale, 'gift_vouchers.email_delivery') : ''
      : definition.key === 'eligible_product_id' ? eligible.find(entry => entry.value === detail(definition.key))?.label ?? amountLabel : text(detail(definition.key))
    const localizable = details.filter(definition => definition.localizable).map(definition => {
      const value = product.details[definition.key]
      return { key: `detail:${definition.key}`, label: definition.name, source: Array.isArray(value) ? value : typeof value === 'string' ? value : null,
        ...(definition.value_type === 'list.single_line_text' ? { kind: 'string-list' as const } : {}), ...(definition.value_type === 'multi_line_text' ? { multiline: true } : {}) }
    })
    const offering: CatalogScreenDocument = { title, fields: [], presentation: dashboardPresentation, image_size: 48, add_detail_label: t('add_detail'),
      ...(canPreview ? { localization: { ...translationControl(locale, organization.slug), organization_id: organization.id, resource_type: 'product' as const, resource_id: productId, resource_label: product.name,
        fields: [{ key: 'name', label: t('name'), source: product.name }, { key: 'description', label: t('description'), source: product.description, multiline: true, rows: 4 }, ...localizable],
        settings_path: `/dashboard/${organization.slug}/website/preferences/localization` } } : {}),
      ...(product.kind === 'table' ? {} : { row_style: 'cards' }), rows: [
      ...(wide ? [photo] : []),
      { ...leaf('publication', t(publicLinks.listing_status.status)),
        status_rows: listingChannelRows(publicLinks.listing_status, organization.slug, web, locale, canPublish).map(row => row.to ? { ...row, to: row.to + webQuery } : row) },
      leaf('name', t('name'), product.name),
      leaf('description', description, product.description || t('nothing_written_yet')),
      ...(service ? [{ id: 'page', label: t('page_content'), summary: product.page?.title ?? t('no_page'), ...(wide ? {
        to: product.page ? `/dashboard/${organization.slug}/website/pages/${product.page.id}` : `${web}/page`,
        ...(product.page ? { native: 'page', query: { page_id: product.page.id } } : { native: 'create-page', query: params }),
      } : {}) }] : []),
      { ...leaf('price', priceLabel, prices), optional_detail: service && !booking && prices === noPrice },
      // A membership's members, read from Stripe on their own screen; the iPhone app opens a screen it does not draw on the web dashboard.
      ...(isMembershipProduct(product) ? [leaf('members', t('members'), t('who_has_joined_and_their_payments'))] : []),
      ...(item ? [
        leaf('options', t('options_and_stock'), [product.options.length ? `${product.options.map(option => option.name).join(', ')} · ${t('value_1_variants', { value_1: product.variants.length })}` : null,
          product.variants.some(variant => variant.active && variant.inventory_tracked) ? t(product.variants.some(variant => variant.active && variant.inventory_tracked && variant.inventory_policy === 'continue') ? 'value_1_in_stock_then_made_to_order' : 'value_1_in_stock', { value_1: stocked }) : t('stock_not_tracked')].filter(Boolean).join(' · ')),
        ...gift ? [] : [leaf('shipping', t('shipping'), [product.processing_days === null ? null : t('ships_in_value_1_days', { value_1: product.processing_days }), product.made_to_order_days === null ? null : t('made_to_order_value_1_days', { value_1: product.made_to_order_days }),
          product.variants[0]?.weight_grams ? t('value_1_kg', { value_1: product.variants[0].weight_grams / 1000 }) : t('no_parcel_weight')].filter(Boolean).join(' · '))],
      ] : []),
      ...(!dish && !item && (!service || booking) ? [
        ...(booking ? [leaf('assignment', copy.assigneeLabel, assigned ?? t('unassigned'), { web: 'booking/assignment', readonly: !manages })] : []),
        leaf('booking', bookingLabel, !booking ? t('no_booking_calendar') : booking.duration_minutes === null ? t('no_length_set') : t('value_1_minutes', { value_1: booking.duration_minutes })),
        ...(booking ? [leaf('agreement', agreementLabel(product.kind), product.agreement_template ? t('your_template') : product.agreement?.file_name ?? t('none')),
          { id: 'questions', label: t('questions'), summary: formQuestionsSummary(booking.questions, locale), to: `${web}/questions`,
            document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(organization.slug, 'questions', { owner: 'booking', product_id: productId }) } }] : []),
      ] : []),
      ...(service && !booking && manages ? [{ ...leaf('booking', t('set_up_consultations'), t('no_booking_calendar')), optional_detail: true }] : []),
      ...(service && !booking && !product.locations.length && wide ? [{ ...leaf('locations', placeLabel), optional_detail: true }] : []),
      ...definitions.map(definition => {
        const summary = detailSummary(definition)
        return { ...leaf(definition.key, definition.name, summary || undefined, { view: 'attribute', web: `attributes/${definition.id}`, query: { field: definition.key, value_type: definition.value_type } }),
          ...(summary ? {} : { optional_detail: true }) }
      }),
      ...(wide ? [{ ...leaf('collections', t(dish ? 'menu_sections' : 'collections'), sectionsSummary() || (dish ? t('not_in_a_menu_section') : undefined)),
        optional_detail: !dish && !product.collections.length }] : []),
      ...(!service || booking || product.locations.length ? [leaf('locations', placeLabel, [...locationsUsed.map(entry => entry.title), ...(booking?.held_online ? [t('online')] : [])].join(', ') || t(service ? 'no_offices_set' : 'no_locations_set'))] : []),
      { ...leaf('order-url', orderUrlLabel, product.order_url ?? undefined), ...(product.order_url ? {} : { optional_detail: true }) },
      ...(manages ? [leaf('kind', t('type'), label[product.kind])] : []),
      ...(['table', 'service', 'experience'].includes(product.kind) && organization.role.split(',').some(role => role.trim() === 'owner')
        ? [leaf('team', t('team'))] : []),
    ] }
    return { locations, collections, offering, field_documents, collectionEditor, assigned_member_name: assigned, pricing, kind_options: manages ? kindOptions : [] }
  } }
}

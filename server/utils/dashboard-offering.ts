import { translationControl } from '~/server/utils/localization'
import type { Product } from '~/server/types/products'
import { catalogMenuLink, catalogProductDocument, contentScreenEndpoint, type CatalogListEdit, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'
import type { ProductEditorContext } from '~/server/utils/dashboard-editor-resources'
import { prepareDashboardLocations } from '~/server/utils/dashboard-context'
import { prepareCollectionList } from '~/server/utils/product-management'
import { BATCH_VIEWER, isOrganizationWideRole, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { MEMBER_NAME_SQL } from '~/shared/member-scheduling'
import { PRODUCT_KIND_ICONS, productKindLabels, editableProductKinds, isStayFocusedDetail, productDetailFields } from '~/shared/product-details'
import { isCurrencyCode } from '~/shared/currencies'
import { isMembershipProduct, offeredPrice } from '~/shared/memberships'
import { formatProductMoney, formatProductPriceRange, summarizeProductPrices } from '~/utils/product-money'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { agreementLabel } from '~/shared/agreements'
import { getVerticalCopy } from '~/utils/vertical-copy'
import { HTTPError } from 'nitro'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { PRODUCT_LIMITS } from '~/shared/product-limits'
import { platformText } from '~/shared/platform-locales'
import { formQuestionsSummary } from '~/utils/form-question-editing'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { BatchQuery } from '~/server/db'

export function prepareDashboardOffering(organizationId: string | { sql: string }, productId: string, collectionMembership = false) {
  const organization = typeof organizationId === 'string' ? '?' : organizationId.sql
  const params = typeof organizationId === 'string' ? [organizationId] : []
  const assignment = (action: 'read' | 'update') => ({ user: BATCH_VIEWER.user, unrestricted: roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ products: [action] })) })
  const locationPlan = prepareDashboardLocations(organizationId, assignment('read'), true)
  const collectionPlan = prepareCollectionList({ organizationId, assignedUserId: assignment('update'),
    ...(!collectionMembership ? { collectionIds: { query: `SELECT collection_id FROM collection_products WHERE organization_id = ${organization} AND product_id = ?`,
      params: [...params, productId] } } : {}) })
  const collectionEnd = locationPlan.queries.length + collectionPlan.queries.length
  const membershipQuery = collectionMembership ? [{
    query: `SELECT collection_id, product_id FROM collection_products
      WHERE organization_id = ${organization} AND ${BATCH_VIEWER.organizationWide} = 1 ORDER BY collection_id, sort_order, product_id`, params,
  }] : []
  const readMembers = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ members: ['read'] }))
  const queries: BatchQuery[] = [...locationPlan.queries, ...collectionPlan.queries, ...membershipQuery, {
    query: `SELECT ${MEMBER_NAME_SQL} AS name FROM member m JOIN user u ON u.id = m.userId
      LEFT JOIN member_scheduling ms ON ms.member_id = m.id AND ms.organization_id = m.organizationId
      WHERE m.organizationId = ${organization} AND m.id IN (SELECT assigned_member_id FROM product_booking_configs WHERE organization_id = m.organizationId AND product_id = ?) AND (${readMembers} OR m.userId = ${BATCH_VIEWER.user})`,
    params: [...params, productId],
  }, {
    // A physical item's sellable stock: active variants at active locations that still offer it, read with the rest of the editor.
    query: `SELECT COALESCE(SUM(MAX(l.available, 0)), 0) AS available FROM inventory_levels l JOIN product_variants v ON v.organization_id = l.organization_id AND v.id = l.product_variant_id
      JOIN product_locations pl ON pl.organization_id = l.organization_id AND pl.product_id = v.product_id AND pl.location_id = l.location_id AND pl.active = 1
      JOIN business_locations bl ON bl.organization_id = l.organization_id AND bl.id = l.location_id AND bl.status = 'active'
      WHERE l.organization_id = ${organization} AND v.product_id = ? AND v.inventory_tracked = 1 AND v.active = 1`,
    params: [...params, productId],
  }]
  return { queries, async read(rows: D1Result[], product: Product, locationId: string | null, context: Pick<ProductEditorContext, 'env' | 'organization' | 'locale'>,
    publicLinks: { publicUrl: string | null; publicUrls: Record<string, string> }) {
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
    const assigned = (rows.at(-2)!.results as { name: string }[])[0]?.name ?? null
    const stock = (rows.at(-1)!.results as { available: number }[])[0]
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
    const description = service ? 'Short description' : experience ? 'What you’ll do' : 'Description'
    const placeLabel = service ? 'Offices' : experience ? 'Venues' : 'Locations'
    const bookingLabel = service ? 'Consultations' : experience ? 'Bookings' : 'Scheduling'
    const priceLabel = location ? `Price at ${location.title}` : service ? 'Consultation pricing' : 'Price'
    const orderUrlLabel = dish ? 'Ordering link' : item ? 'External link' : service ? 'External consultation link' : 'External booking link'
    const title = dish ? 'Dish editor' : service ? 'Legal Services editor' : experience ? 'Experience editor' : item ? 'Item editor' : 'Table editor'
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
      title, fields, lead, rows: [], presentation: dashboardPresentation, desktop_cancel: desktopCancel ? true : undefined, save_label: 'Save', cancel_label: 'Cancel', close_on_save: true,
      commit: { kind: 'save_catalog_fields', resource: 'product', method: 'PATCH', record_id: product.id,
        path: endpoint, body: { updated_at: product.updated_at, ...(fields.some(field => field.section === 'details') ? { details_mode: 'merge' } : {}) }, ...write },
    })
    const publicUrls = publicLinks.publicUrl ? [['item', publicLinks.publicUrl] as const] : Object.entries(publicLinks.publicUrls)
    const link_cards = publicUrls.map(([id, url]) => {
      const place = locations.find(entry => entry.id === id)
      return { id, title: place ? `Link · ${place.title}` : 'Link', url, open_label: 'Open', copy_label: 'Copy',
        copied_label: 'Copied', copy_error: 'Copy failed: select the link' }
    })
    const name = stay ? 'Listing title' : 'Name'
    const field_documents: Record<string, CatalogScreenDocument> = {
      name: form(name, [{ key: 'name', label: name, kind: 'text', value: product.name, trim: true, max_length: PRODUCT_LIMITS.name, remaining_label: 'available' }]),
    }
    const definitions = productDetailFields(product.kind).filter(definition => !['pricing_note', 'tagline'].includes(definition.key) && !isStayFocusedDetail(definition.key))
    const text = (value: unknown) => Array.isArray(value) ? value.join('\n') : typeof value === 'string' ? value : ''
    for (const definition of definitions) {
      const value = product.details[definition.key]
      const kind = definition.value_type === 'boolean' ? 'toggle' : definition.value_type === 'list.single_line_text' ? 'tags' :
        definition.value_type === 'multi_line_text' ? 'textarea' : 'text'
      field_documents[`attributes/${definition.id}`] = form(definition.name, [{
        key: definition.key, section: 'details', label: definition.name, kind, value: kind === 'toggle' ? String(value === true) : text(value),
        optional: true, empty_as_null: true, max_length: definition.validations.max_length,
        ...(kind === 'tags' ? { values: Array.isArray(value) ? value : [], max_items: definition.validations.max_items, placeholder: 'Add a value' } : {}),
      }], undefined, undefined, false)
    }
    if (collectionMembership && (wide || stay)) {
      const noun = dish ? 'section' : 'collection'
      const memberships = new Map<string, string[]>()
      for (const { collection_id, product_id } of rows[collectionEnd]!.results as { collection_id: string; product_id: string }[]) {
        const ids = memberships.get(collection_id)
        if (ids) ids.push(product_id)
        else memberships.set(collection_id, [product_id])
      }
      const endpointFor = (id: string) => `/api/editor/organizations/${encodeURIComponent(organization.id)}/collections/${encodeURIComponent(id)}/products`
      const targets = collections.map(collection => {
        const place = collection.location_id ? locations.find(location => location.id === collection.location_id) ?? missing('Collection location not found') : null
        return { id: collection.id, label: collection.name, image: mediaStillUrl(collection.image),
          summary: place ? place.title + (place.status === 'active' ? '' : ' · Location inactive') : 'Shared by every location',
          expected_ids: memberships.get(collection.id) ?? [], path: endpointFor(collection.id),
        }
      })
      const actionRow = (id: string, mode: CatalogListEdit['mode'], label: string, overrides: Partial<CatalogListEdit> = {}): CatalogRow => ({
        id, label, action: { kind: 'catalog_list_edit', mode, resource: 'items', label,
          title: mode === 'move' ? 'Move item' : label, save_label: mode === 'move' ? 'Move' : mode === 'add' ? 'Add' : label, cancel_label: 'Cancel',
          expected_ids: [], choices: [], selected_ids: [product.id], labels: { select_target: `Choose a ${noun}`, use_current: 'Use current items' }, ...overrides },
      })
      const saved = new Set(product.collections.map(row => row.collection_id))
      const available = targets.filter(target => !saved.has(target.id))
      field_documents.collections = {
        title: dish ? 'Menu sections' : 'Collections', fields: [], presentation: dashboardPresentation, image_size: 48,
        empty_title: dish ? 'Not in a menu section.' : 'Not in a collection.',
        toolbar: wide ? [actionRow('add-to-collection', 'add', `Add to ${noun}`, {
          targets: available, labels: { select_target: `Choose a ${noun}`, use_current: 'Use current items',
            empty: dish ? 'This dish is already in every section.' : 'This item is already in every collection.' },
        })] : undefined,
        rows: product.collections.flatMap(({ collection_id }) => {
          const collection = collections.find(row => row.id === collection_id) ?? missing('Collection not found')
          const current = targets.find(row => row.id === collection_id) ?? missing('Collection membership not found')
          const source = { collection_id, path: current.path, expected_ids: current.expected_ids }
          const link = catalogMenuLink(organization.slug, collection.location_id, collection.id, undefined, noun)
          return [{ id: collection.id, label: collection.name, image: current.image, image_fit: 'cover', summary: current.summary, ...link },
            ...(wide ? [
              actionRow('move-' + collection.id, 'move', `Move from ${collection.name}`, { ...source, targets: targets.filter(row => row.id !== collection.id),
                labels: { select_target: `Choose a ${noun}`, empty: `Add another ${noun} before moving items.`, use_current: 'Use current items' } }),
              actionRow('remove-' + collection.id, 'remove', `Remove from ${collection.name}`, source),
            ] : []),
          ]
        }),
      }
    }
    if (stay) {
      return { locations, collections, offering: null, field_documents, assigned_member_name: assigned, pricing: null, kind_options: [] }
    }
    field_documents.description = form(description, [
      { key: 'description', label: description, kind: 'textarea', value: product.description, optional: true, trim: true, max_length: PRODUCT_LIMITS.description, remaining_label: 'available' },
      { key: 'tagline', label: 'Short introduction', kind: 'text', section: 'details', hint: 'Optional', value: typeof product.details.tagline === 'string' ? product.details.tagline : '', optional: true, trim: true, empty_as_null: true },
    ])
    field_documents['order-url'] = form(orderUrlLabel, [
      { key: 'order_url', label: 'Website address', kind: 'url', value: product.order_url ?? '', optional: true, trim: true,
        empty_as_null: true, hint: 'Optional', placeholder: 'https://…', max_length: PRODUCT_LIMITS.orderUrl },
    ], 'Customers continue to this website to order or book. Adding a link replaces the booking action on your website.')
    if (manages) field_documents.kind = form('Type', [{ key: 'kind', label: 'Type', kind: 'radio', value: product.kind,
      choices: editableProductKinds(product.kind).map(value => ({ value, label: productKindLabels(locale)[value], icon: PRODUCT_KIND_ICONS[value] })),
    }], 'Choose what customers are buying.')
    const canPublish = wide && manages
    const customers = service ? 'clients' : 'customers'
    const acceptsBookings = Boolean(booking) || experience || product.kind === 'table'
    const demand = service ? 'consultation requests' : acceptsBookings ? 'bookings' : 'orders'
    const availabilityLabel = `Accept ${demand}`
    if (canPublish) field_documents['publication/visibility'] = form('Status', [{
      key: 'published', label: 'Published', kind: 'toggle', value: String(published),
      hint: `${service ? 'Clients' : 'Customers'} can find this offering on your website.`,
    }], `Choose whether ${customers} can see this offering on your website.`, {
      path: endpoint + '/publication', method: 'PUT', body: undefined,
      readback_row: { collection: 'publications', key: 'organization_id', id: organization.id },
    }, false)
    if (!service || booking) field_documents['publication/availability'] = form(availabilityLabel, [{
      key: 'active', label: availabilityLabel, kind: 'toggle', value: String(product.active),
    }], `Your page can stay visible while ${demand} are paused.`, undefined, false)
    const publicationRow = (field: string, label: string, summary: string): CatalogRow => ({
      id: field, label, summary, to: `${web}/publication/${field}${webQuery}`, native: `publication-${field}`,
      query: params, document: fieldLink(`publication/${field}`),
    })
    const availability = service ? 'Accepting consultation requests' : acceptsBookings ? 'Accepting new bookings' : 'Accepting new orders'
    const paused = service ? 'Consultation requests paused' : acceptsBookings ? 'Bookings paused' : 'Orders paused'
    field_documents.publication = {
      title: 'Status', rows: [
        ...(canPublish ? [publicationRow('visibility', 'Show on website', `${published ? 'Visible to' : 'Hidden from'} ${customers}`)] : []),
        ...(!service || booking ? [publicationRow('availability', availabilityLabel, product.active ? availability : paused)] : []),
      ], fields: [], presentation: dashboardPresentation,
      link_cards,
    }
    const placeNoun = service ? 'office' : 'location'
    const placeLead = service ? 'Choose whether this offering is visible and available at this office. Edit the office’s address and hours in Offices.'
      : 'Choose whether this location shows it and takes orders or bookings for it. The location’s own address and hours stay as they are.'
    const pausedHere = service ? 'Unavailable at this office' : booking || experience ? 'Bookings paused' : 'Orders paused'
    field_documents.locations = {
      title: placeLabel, fields: [], presentation: dashboardPresentation,
      rows: locations.flatMap(place => {
        const placement = product.locations.find(entry => entry.location_id === place.id)
        if (place.status !== 'active' && !placement) return []
        const field = `locations/${place.id}`
        const shown = placement ? `${placement.published ? 'Visible' : 'Hidden'} at this ${placeNoun}${placement.active ? '' : ` · ${pausedHere}`}` : 'Not offered here'
        field_documents[field] = form(place.title, [
          { key: 'published', label: `Show at this ${placeNoun}`, kind: 'toggle', value: String(placement?.published === true) },
          { key: 'active', label: service ? 'Available at this office' : 'Accept at this location', kind: 'toggle', value: String(placement?.active === true) },
        ], placeLead, {
          method: 'PUT', path: endpoint + '/locations/' + encodeURIComponent(place.id), body: undefined,
          readback_row: { collection: 'locations', key: 'location_id', id: place.id },
        }, false)
        if (placement) {
          const label = `Remove from this ${placeNoun}`
          const returnScope = locationId === place.id ? null : locationId
          const returnParams = new URLSearchParams(webParams)
          if (!returnScope) returnParams.delete('location_id')
          const action: NonNullable<CatalogRow['action']> = { kind: 'remove_product_location', label, title: label,
            detail: `This offering stays in your catalog and is removed from ${place.title}.`, cancel_label: 'Cancel',
            path: endpoint + '/locations/' + encodeURIComponent(place.id), product_id: product.id, location_id: place.id,
            return_to: web + '/locations' + (returnParams.size ? '?' + returnParams : ''),
            return_document: catalogProductDocument(organization.slug, productId, returnScope, 'locations'),
          }
          field_documents[field]!.rows.push({ id: 'remove-location', label, icon: 'i-lucide-trash-2', action })
        }
        return [{ id: place.id, label: place.title, icon: 'i-lucide-map-pin',
          summary: (place.status === 'active' ? '' : `${service ? 'Office' : 'Location'} inactive · `) + shown,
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
    const prices = product.variants.map(variant => {
      const price = location ? chosenPrice(variant) : null
      const amount = (location ? price && formatProductMoney(price) : formatProductPriceRange(summarizeProductPrices([variant], unscoped, true)))
        || text(detail('pricing_note')) || 'No price set'
      return product.variants.length === 1 ? amount : `${variant.name}: ${amount}`
    }).join('\n') || 'No price set'
    const photo = leaf('photo', 'Media', product.gallery.length || product.image ? 'View media' : 'Add media', { readonly: !wide })
    photo.image = mediaStillUrl(product.image)
    const localizable = productDetailFields(product.kind).filter(definition => definition.localizable).map(definition => {
      const value = product.details[definition.key]
      return { key: `detail:${definition.key}`, label: definition.name, source: Array.isArray(value) ? value : typeof value === 'string' ? value : null,
        ...(definition.value_type === 'list.single_line_text' ? { kind: 'string-list' as const } : {}), ...(definition.value_type === 'multi_line_text' ? { multiline: true } : {}) }
    })
    const offering: CatalogScreenDocument = { title, fields: [], presentation: dashboardPresentation, image_size: 48, add_detail_label: 'Add detail',
      ...(canPreview ? { localization: { ...translationControl(locale, organization.slug), organization_id: organization.id, resource_type: 'product' as const, resource_id: productId, resource_label: product.name,
        fields: [{ key: 'name', label: 'Name', source: product.name }, { key: 'description', label: 'Description', source: product.description, multiline: true, rows: 4 }, ...localizable],
        settings_path: `/dashboard/${organization.slug}/website/preferences/localization` } } : {}),
      ...(product.kind === 'table' ? {} : { row_style: 'cards' }), rows: [
      ...(wide && !service ? [photo] : []),
      leaf('name', 'Name', product.name),
      leaf('description', description, product.description || 'Nothing written yet'),
      ...(service ? [{ id: 'page', label: 'Page content', summary: product.page?.title ?? 'No page', ...(wide ? {
        to: product.page ? `/dashboard/${organization.slug}/website/pages/${product.page.id}` : `${web}/page`,
        ...(product.page ? { native: 'page', query: { page_id: product.page.id } } : { native: 'create-page', query: params }),
      } : {}) }] : []),
      { ...leaf('price', priceLabel, prices), optional_detail: service && !booking && prices === 'No price set' },
      // A membership's members, read from Stripe on their own screen; the iPhone app opens a screen it does not draw on the web dashboard.
      ...(isMembershipProduct(product) ? [leaf('members', 'Members', 'Who has joined, and their payments')] : []),
      ...(item ? [
        leaf('options', 'Options and stock', [product.options.length ? `${product.options.map(option => option.name).join(', ')} · ${product.variants.length} variants` : null,
          product.variants.some(variant => variant.active && variant.inventory_tracked) ? `${stocked} in stock${product.variants.some(variant => variant.active && variant.inventory_tracked && variant.inventory_policy === 'continue') ? ', then made to order' : ''}` : 'Stock not tracked'].filter(Boolean).join(' · ')),
        leaf('shipping', 'Shipping', [product.processing_days === null ? null : `Ships in ${product.processing_days} days`, product.made_to_order_days === null ? null : `made to order ${product.made_to_order_days} days`,
          product.variants[0]?.weight_grams ? `${product.variants[0].weight_grams / 1000} kg` : 'No parcel weight'].filter(Boolean).join(' · ')),
      ] : []),
      ...(!dish && !item && (!service || booking) ? [
        ...(booking ? [leaf('assignment', copy.assigneeLabel, assigned ?? 'Unassigned', { web: 'booking/assignment', readonly: !manages })] : []),
        leaf('booking', bookingLabel, booking ? `${booking.duration_minutes} minutes` : 'No booking calendar'),
        ...(booking ? [leaf('agreement', agreementLabel(product.kind), product.agreement_template ? 'Your template' : product.agreement?.file_name ?? 'None'),
          { id: 'questions', label: platformText(locale, 'cms.questions'), summary: formQuestionsSummary(booking.questions, locale), to: `${web}/questions`,
            document: { kind: 'catalog_screen' as const, endpoint: contentScreenEndpoint(organization.slug, 'questions', { owner: 'booking', product_id: productId }) } }] : []),
      ] : []),
      ...(service && !booking && manages ? [{ ...leaf('booking', 'Set up consultations', 'No booking calendar'), optional_detail: true }] : []),
      ...(service && !booking && !product.locations.length && wide ? [{ ...leaf('locations', placeLabel), optional_detail: true }] : []),
      ...definitions.map(definition => leaf(definition.key, definition.name, text(detail(definition.key)) || undefined, { view: 'attribute', web: `attributes/${definition.id}`, query: { field: definition.key, value_type: definition.value_type } })),
      ...(wide && service ? [photo] : []),
      ...(wide ? [{ ...leaf('collections', dish ? 'Menu sections' : 'Collections', collections.filter(section => product.collections.some(row => row.collection_id === section.id)).map(section => section.name).join(', ')),
        optional_detail: !dish && !product.collections.length }] : []),
      ...(!service || booking || product.locations.length ? [leaf('locations', placeLabel, [...locationsUsed.map(entry => entry.title), ...(booking?.held_online ? ['Online'] : [])].join(', '))] : []),
      { ...leaf('publication', 'Website visibility', published ? 'Published' : 'Hidden'), status: published ? 'success' : 'neutral' },
      leaf('order-url', orderUrlLabel, product.order_url ?? undefined),
      ...(manages ? [leaf('kind', 'Type', productKindLabels(locale)[product.kind])] : []),
      ...(['table', 'service', 'experience'].includes(product.kind) && organization.role.split(',').some(role => role.trim() === 'owner')
        ? [leaf('team', platformText(locale, 'cms.listing_access'))] : []),
    ] }
    // On a wide screen the editor opens its first leaf beside the list: a row that leads into a level of its own would push the list off the screen.
    const opens = ['photo', 'name', 'description', 'price', 'kind', 'order-url', 'options', 'shipping', 'guests', 'team']
    const first = offering.rows.find(row => !row.optional_detail && opens.includes(row.id) && row.to === `${web}/${row.id}${webQuery}`)
    if (first?.to) offering.auto_open = first.to
    return { locations, collections, offering, field_documents, assigned_member_name: assigned, pricing, kind_options: manages ? editableProductKinds(product.kind).map(value => ({ value, label: productKindLabels(locale)[value] })) : [] }
  } }
}

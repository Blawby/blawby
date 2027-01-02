import { HTTPError, type H3Event } from 'nitro'
import type { MediaAsset } from '~/server/utils/media-asset-manager'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { prepareOrganizationLocations, readOrganizationLocationIndex, type DashboardOrganizationRow, type MemberPane } from '~/server/utils/dashboard-context'
import { prepareDashboardLocationOverview } from '~/server/utils/dashboard-editor-resources'
import { locationHoursScreens } from '~/server/utils/location-hours-screen'
import { applicationLocale, translationControl } from '~/server/utils/localization'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { locationsScreenEndpoint, productCreatePath, type LocationLeaf } from '~/shared/catalog-routes'
import { phoneFieldWords, platformText } from '~/shared/platform-locales'
import { MAX_ORDERED_MEDIA_ASSETS, mediaStillUrl, WRITABLE_MEDIA_CATEGORIES } from '~/shared/media-placement-contract'
import { photoUpload, uploadLimit, MAX_IMAGE_BYTES, MAX_POSTER_BYTES, MAX_VIDEO_BYTES } from '~/server/utils/media-mime'
import { cloudflareImagesConfigured } from '~/server/utils/cloudflare-images'
import { photoCategories } from '~/utils/product-presentation'
import { parseSpecialHours } from '~/shared/reservation-hours'
import { ADDRESS_LABELS, addressFields } from '~/server/utils/address-fields'
import { exceptionLabel, exceptionSummary, type SpecialHoursEntry } from '~/server/utils/location-hours'
import { isLegalPractice } from '~/utils/site-routing'
import { localDateAt, timezoneLabel } from '~/utils/timezone'
import { TIMEZONE_OPTIONS } from '~/utils/timezone-options'

/**
 * The locations a business has and the one-record screens of each, as panes of the business's page: the list, or one location's record, read in the
 * page's batch. `query` is the document's own: its location and exception.
 */
export function locationsScreenPane(event: H3Event, slug: string, leaf: string, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  if (leaf === 'index' || leaf === 'new') {
    const plan = prepareOrganizationLocations(BATCH_VIEWER, true)
    return { slug, statements: plan.queries, read: async ({ rows, organization }) => locationListDocument(event, slug, leaf, await readOrganizationLocationIndex(organization, plan.read(rows, organization.id).locations), organization) }
  }
  const locationSlug = query.location_slug
  // A screen that names no location is refused by its own read, not by the page around it.
  if (typeof locationSlug !== 'string' || !locationSlug) return { slug, statements: [], read: () => { throw new HTTPError({ statusCode: 400, message: 'Choose a location' }) } }
  const plan = prepareDashboardLocationOverview({ slug: locationSlug }, leaf === 'photos')
  const place = `/dashboard/${encodeURIComponent(slug)}/locations/${encodeURIComponent(locationSlug)}`
  return { slug, statements: plan.queries, read: async ({ rows, organization, env }) => locationDocument(event, slug, leaf, query, plan.read(rows, organization), organization, cloudflareImagesConfigured(env)),
    // A wide screen opens the record's first row beside it, which depends on what the business shows (media first, when it has media), and hours
    // open their timezone; both are read in this batch.
    ...leaf === 'overview' ? { opens: () => openedLocationRow(event, slug, locationSlug) } : leaf === 'hours' ? { opens: `${place}/hours/timezone` } : {} }
}

/** The row a location's record opens beside it, drawn at the level the record's auto_open names: its leaf is that level's own. */
function openedLocationRow(event: H3Event, slug: string, locationSlug: string): MemberPane<CatalogScreenDocument> {
  const plan = prepareDashboardLocationOverview({ slug: locationSlug }, true)
  return { slug, statements: plan.queries, read: async ({ rows, organization, env }, at) => {
    const query = Object.fromEntries(new URL(at!, 'https://dashboard.local').searchParams)
    return locationDocument(event, slug, String(query.leaf), query, plan.read(rows, organization), organization, cloudflareImagesConfigured(env))
  } }
}

type LocationIndex = Awaited<ReturnType<typeof readOrganizationLocationIndex<ReturnType<ReturnType<typeof prepareOrganizationLocations>['read']>['locations'][number]>>>

function locationListDocument(event: H3Event, slug: string, leaf: string, { index, assignedOnly }: LocationIndex, organization: DashboardOrganizationRow): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const org = `?${new URLSearchParams({ org: slug })}`
  const root = `/dashboard/${encodeURIComponent(slug)}/locations`
  const link = (to: string, endpoint: string) => ({ to, document: { kind: 'catalog_screen' as const, endpoint } })
  const legal = isLegalPractice(organization.vertical)
  const noun = t(legal ? 'office_5cc3f8' : 'location_e6eaea')
  if (leaf === 'new') {
    if (!index.can_create) throw new HTTPError({ statusCode: 403, message: 'Only the owner can add a location' })
    return { title: t('add_value_1', { value_1: noun }), presentation: dashboardPresentation, back_to: root, rows: [],
      ...(organization.vertical === 'restaurant' && !index.locations.some(location => location.status === 'active') ? { lead: t('menu_needs_location_first') } : {}),
      fields: [
        { key: 'title', label: t('name'), kind: 'text', value: '', trim: true },
        { key: 'timezone', label: t('timezone'), kind: 'select', value: '', placeholder: t('choose_the_time_zone'),
          choices: TIMEZONE_OPTIONS.map(value => ({ value, label: timezoneLabel(value) })) },
      ],
      // A new location is named, then its hours are set: the save opens the hours of the location it made.
      save_label: t('save'), commit: { kind: 'submit_request', path: `/api/dashboard/locations${org}`, method: 'POST', return_to: `${root}/{id}/hours`, id_key: 'location.slug' } }
  }
  const lowered = index.title.toLowerCase()
  // Each location is a tile of its hero photo, named and addressed under it.
  return { title: index.title, presentation: dashboardPresentation, fields: [], rows: [],
    empty_title: assignedOnly ? t(legal ? 'no_offices_assigned' : 'no_physical_locations_assigned') : t('no_value_1_yet', { value_1: lowered }),
    empty_illustration: '/images/empty-states/locations.webp',
    ...(index.can_create ? { empty_action: { label: t('add_your_first_value_1', { value_1: noun }), to: `${root}/new` } } : {}),
    card_layout: { image_ratio: 20 / 19, missing_image_label: t('no_hero_photo') },
    ...(index.can_create ? { header_actions: [{ id: 'add', label: t('add_value_1', { value_1: noun }), icon: 'i-lucide-plus', to: `${root}/new` }] } : {}),
    cards: index.locations.map((location): CatalogRow => {
      const lines = location.address?.addressLines?.filter(line => line.trim()) ?? []
      const place = `${root}/${encodeURIComponent(location.slug)}`
      return { id: location.id, label: location.title, summary: lines.length ? lines.join(', ') : t('address_not_set'), image: location.picture_url ?? undefined,
        ...(location.status === 'active' ? {} : { badge: { label: t('draft'), tone: 'neutral' as const } }),
        ...link(place, locationsScreenEndpoint(slug, 'overview', { location_slug: location.slug })) }
    }) }
}

function locationDocument(event: H3Event, slug: string, leaf: string, query: Record<string, unknown>, overview: ReturnType<ReturnType<typeof prepareDashboardLocationOverview>['read']>, organization: DashboardOrganizationRow, videoUpload: boolean): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const org = `?${new URLSearchParams({ org: slug })}`
  const root = `/dashboard/${encodeURIComponent(slug)}/locations`
  const link = (to: string, endpoint: string) => ({ to, document: { kind: 'catalog_screen' as const, endpoint } })
  const loc = overview.location.location
  const place = `${root}/${encodeURIComponent(loc.slug)}`
  // The address editor returns to what opened it: the offering being created, or the listing's Location, which its route sits under, so its
  // Back is the route's own.
  const listing = leaf === 'address' && typeof query.product_id === 'string' && query.product_id ? `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(query.product_id)}/location` : null
  const returnTo = leaf !== 'address' ? place : query.from_new === 'true' ? productCreatePath(slug, query) : listing ?? place
  const endpoint = (target: LocationLeaf, params: Record<string, string> = {}) => locationsScreenEndpoint(slug, target, { location_slug: loc.slug, ...params })
  const to = (suffix: string, target: LocationLeaf, params: Record<string, string> = {}) => link(`${place}${suffix}`, endpoint(target, params))
  const patch = `/api/dashboard/locations/${encodeURIComponent(loc.id)}${org}`
  const screen = (title: string, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument => ({ title, presentation: dashboardPresentation, fields: [], rows: [], ...listing ? {} : { back_to: returnTo }, ...extra })
  const form = (title: string, fields: CatalogField[], base: Record<string, unknown> = {}, extra: Partial<CatalogScreenDocument> = {}) => screen(title, { fields, save_label: t('save'), cancel_label: t('cancel'),
    commit: { kind: 'submit_request', path: patch, method: 'PATCH', ...(Object.keys(base).length ? { base } : {}), return_to: returnTo }, ...extra })
  const text = (key: string, label: string, value: string | null, extra: Partial<CatalogField> = {}): CatalogField => ({ key, label, kind: 'text', value: value ?? '', trim: true, ...extra })
  const optional = { optional: true, empty_as_null: true } as const

  switch (leaf) {
    case 'overview': {
      const gear = { id: 'settings', label: overview.settings.label, icon: 'i-lucide-settings', ...to('/settings', 'settings') }
      const items = overview.rows.flatMap((row): CatalogRow[] => {
        if (!row.to) return []
        const leafId = row.id as LocationLeaf
        const owned = row.to === `${place}/${row.id}` && (['photos', 'name', 'description', 'hours', 'address', 'contact'] as string[]).includes(row.id)
        return [{ ...row, group: 'main', ...(owned ? to(`/${row.id}`, leafId) : {}) }]
      })
      return screen(loc.title, { rows: items, groups: [{ id: 'main', label: '' }], auto_open: items[0]?.to, back_to: root, header_actions: [gear] })
    }
    case 'settings': {
      return screen(t('settings'), { groups: [{ id: 'main', label: '' }],
        rows: [
          { id: 'status', group: 'main', label: t('status'), summary: loc.status === 'active' ? t('published') : t('draft'), ...to('/settings/status', 'status') },
          { id: 'languages', group: 'main', label: t('languages'), summary: t('translate_the_name_description_and_address'),
            icon: 'i-lucide-languages', to: `${place}/settings?editMode=translations` },
        ],
        localization: { ...translationControl(locale, slug), organization_id: organization.id, resource_type: 'business_location', resource_id: loc.id, resource_label: loc.title, row_trigger: true,
          settings_path: `/dashboard/${encodeURIComponent(slug)}/website/preferences/localization`,
          fields: [
            { key: 'title', label: t('name'), source: loc.title },
            { key: 'short_description', label: t('short_description'), source: loc.short_description ?? null },
            { key: 'description', label: t('description'), source: loc.description ?? null, multiline: true, rows: 6 },
            { key: 'address.addressLines', label: t('street_address'), source: loc.address?.addressLines ?? null, kind: 'string-list', rows: 3 },
            { key: 'address.sublocality', label: t(ADDRESS_LABELS.sublocality), source: loc.address?.sublocality ?? null },
            { key: 'address.locality', label: t(ADDRESS_LABELS.city), source: loc.address?.locality ?? null },
            { key: 'address.administrativeArea', label: t(ADDRESS_LABELS.region), source: loc.address?.administrativeArea ?? null },
          ] } })
    }
    case 'status':
      return form(t('status'), [{ key: 'status', label: t('status'), kind: 'radio', value: loc.status, choices: [
        { value: 'active', label: t('published'), description: t('visible_to_guests_on_your_website') },
        { value: 'inactive', label: t('draft'), description: t('hidden_from_your_website_only_team_members_can_see_it') }] }], {}, { back_to: `${place}/settings` })
    case 'name':
      return form(t('name'), [text('title', t('name'), loc.title)])
    case 'description':
      return form(t('description'), [
        { key: 'short_description', label: t('short_description'), kind: 'textarea', value: loc.short_description ?? '', trim: true, ...optional },
        { key: 'description', label: t('description'), kind: 'textarea', value: loc.description ?? '', trim: true, ...optional },
        text('price_level', t('price_level'), loc.price_level ?? null, optional)])
    case 'contact':
      return form(t('contact'), [text('phone', t('phone'), loc.phone, { ...optional, kind: 'phone', phone: phoneFieldWords(locale, loc.address?.regionCode) }), text('email', t('email'), loc.email, optional),
        { ...text('website_url', t('website'), loc.website_url, optional), kind: 'url' }, { ...text('maps_url', t('google_maps'), loc.maps_url, optional), kind: 'url' },
        { ...text('google_review_url', t('google_review_link'), loc.google_review_url, optional), kind: 'url' }])
    case 'address': {
      const a = loc.address
      const fields = addressFields(locale, {
        keys: { country: 'address.regionCode', line: at => `address.addressLines.${at}`, sublocality: 'address.sublocality', city: 'address.locality', region: 'address.administrativeArea', postal_code: 'address.postalCode' },
        value: { country: a?.regionCode, lines: a?.addressLines ?? [], sublocality: a?.sublocality, city: a?.locality, region: a?.administrativeArea, postal_code: a?.postalCode },
        required: ['street_address'], more_lines: true, confirm: !a, targets: { language_code: 'address.languageCode', latitude: 'latitude', longitude: 'longitude' },
        // A changed address no longer places the pin, except the unit line, which does not move it. Where there is a pin, the host is told at the
        // change that saving removes it from every home's map, and the search places it again.
        clears: part => part === 'address_line_2' ? [] : ['latitude', 'longitude'], ...(loc.latitude !== null ? { clears_note: t('address_change_removes_map_pin') } : {}),
      })
      const shared = sharedLocationLine(overview.counts.homes, loc.title, locale)
      return form(t('address'), fields,
      // The language the address is written in is no field of the form, so it is sent back as it was, unless the search replaces the address.
      { updated_at: loc.updated_at, ...a?.languageCode ? { address: { languageCode: a.languageCode } } : {} }, { ...shared ? { lead: shared } : {}, ...a ? { rows: [{ id: 'clear', label: t('clear_address'),
        action: { kind: 'request', label: t('clear_address'), return_to: returnTo, requests: [{ path: patch, method: 'PATCH', body: { address: null, latitude: null, longitude: null, updated_at: loc.updated_at } }] } }] } : {} })
    }
    case 'photos': {
      const media = (overview.gallery?.media ?? []) as MediaAsset[]
      const assetPath = `/api/editor/organizations/${encodeURIComponent(organization.id)}/media`
      const upload = photoUpload(locale, organization.id, { max_bytes: MAX_IMAGE_BYTES })
      const categories = photoCategories(organization.vertical, media.map(asset => asset.category)).map(({ id }) => {
        const writable = (WRITABLE_MEDIA_CATEGORIES as readonly string[]).includes(id)
        return { value: id, label: writable ? platformText(locale, `site.photos.category_${id}`) : t(id), writable }
      })
      return screen(t('media'), { fields: [{ key: 'to', label: t('media'), kind: 'photos', value: '', optional: true, values: media.map(asset => asset.id), max_items: MAX_ORDERED_MEDIA_ASSETS, upload,
        gallery: {
          asset_path: assetPath, categories, asset_categories: Object.fromEntries(media.map(asset => [asset.id, asset.category ?? 'other'])),
          default_category: 'other', empty_illustration: '/images/empty-states/photos.webp',
          video_ids: media.filter(asset => asset.kind === 'video').map(asset => asset.id),
          video_label: platformText(locale, 'cms_metadata.registry.video_d534be'), video_unavailable: t('no_video_upload'),
          ...(videoUpload ? { video: { label: t('add_video'), ...uploadLimit(locale, MAX_VIDEO_BYTES), poster_bytes: MAX_POSTER_BYTES, poster_too_large_label: uploadLimit(locale, MAX_POSTER_BYTES).too_large_label } } : {}),
          labels: { category: t('category'), all: platformText(locale, 'site.photos.category_all'), select: t('select_media'), done: t('done'),
            remove: t('remove_selected_photos'), empty: t('no_location_media_yet'), no_matches: t('no_results_found'), category_failed: t('failed_to_update_photo'),
            cancel: t('cancel'), save: t('save') },
        },
        display_urls: Object.fromEntries(media.flatMap(asset => { const url = mediaStillUrl(asset); return url ? [[asset.id, url]] : [] })) }],
      save_label: t('save'), cancel_label: t('cancel'), allow_unchanged: false, commit: { kind: 'submit_request', path: `/api/dashboard/locations/${encodeURIComponent(loc.id)}/photos${org}`, method: 'PUT', base: { from: media.map(asset => asset.id) }, return_to: place } })
    }
    case 'hours':
    case 'exceptions':
    case 'exception': {
      const hours = locationHoursScreens({ locale, slug, loc, link: suffix => to(`/hours${suffix}`, `hours${suffix}`), back_to: `${place}/hours`, index_back_to: place })
      const entries = parseSpecialHours(loc.special_hours) ?? []
      const rowsOf = (entry: SpecialHoursEntry, index: number): CatalogRow => ({ id: String(index), group: 'dates', label: exceptionLabel(entry), summary: exceptionSummary(entry),
        ...to(`/hours/exceptions/${index}`, 'exception', { exception: String(index) }) })
      if (leaf === 'hours') {
        const groups = [...hours.index.groups!, { id: 'exceptions', label: '' }]
        return { ...hours.index, groups, rows: [...hours.index.rows,
          { id: 'exceptions', group: 'exceptions', label: t('closures_and_date_exceptions'), icon: 'i-lucide-calendar-off', summary: entries.length ? String(entries.length) : undefined, ...to('/hours/exceptions', 'exceptions') }] }
      }
      if (leaf === 'exceptions') {
        return screen(t('closures_and_date_exceptions'), { back_to: `${place}/hours`, groups: [{ id: 'dates', label: '' }, { id: 'add', label: '' }],
          rows: [...entries.map(rowsOf),
            { id: 'new-closure', group: 'add', label: t('add_closure'), icon: 'i-lucide-calendar-off', ...to('/hours/exceptions/new-closure', 'exception', { exception: 'new-closure' }) },
            { id: 'new-hours', group: 'add', label: t('add_date_hours'), icon: 'i-lucide-calendar-plus', ...to('/hours/exceptions/new-hours', 'exception', { exception: 'new-hours' }) }] })
      }
      const param = typeof query.exception === 'string' ? query.exception : ''
      const creating = param === 'new-closure' || param === 'new-hours'
      const entry = creating ? null : entries[Number(param)]
      if (!creating && !entry) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
      const kind = creating ? param === 'new-closure' ? 'closure' : 'hours' : entry!.kind
      const exceptionsBase = `${place}/hours/exceptions`
      const note = text('note', t('guest_message'), entry?.note ?? '', { kind: 'textarea', ...optional })
      const today = localDateAt(new Date(), loc.timezone)
      const fields: CatalogField[] = kind === 'closure'
        ? [{ key: 'starts_on', label: t('closed_from'), kind: 'date', value: entry?.kind === 'closure' ? entry.starts_on : '', today },
          { key: 'ends_on', label: t('last_closed_date'), hint: t('leave_empty_for_an_indefinite_closure'), kind: 'date', value: entry?.kind === 'closure' ? entry.ends_on ?? '' : '', today, not_before: { field: 'starts_on', days: 0 }, ...optional }, note]
        // New date hours have no date until the host picks one, and offer 09:00 to 17:00 for it.
        : [{ key: 'date', label: t('date'), kind: 'date', value: entry?.kind === 'hours' ? entry.date : '', today, hint: t('these_hours_replace_regular_hours_for_this_date_no_periods_means_closed') },
          { key: 'periods', label: t('hours'), kind: 'records', value: JSON.stringify(entry?.kind === 'hours' ? entry.periods.map(period => ({ open_time: period.open_time, close_time: period.close_time, close_day_offset: period.close_day_offset ? '1' : '' })) : [{ open_time: '09:00', close_time: '17:00', close_day_offset: '' }]), optional: true,
            records: { item_label: t('period_value_1', { value_1: '{value_1}' }), remove_label: t('remove_period'), add_label: t('add_period'), columns: [
              { key: 'open_time', label: t('opens_at'), kind: 'time' }, { key: 'close_time', label: t('closes_at'), kind: 'time' }, { key: 'close_day_offset', label: t('closes_next_day'), kind: 'flag', optional: true }] } }, note]
      const target = `/api/dashboard/locations/${encodeURIComponent(loc.id)}/exceptions/${creating ? 'new' : param}${org}`
      return screen(entry ? exceptionLabel(entry) : kind === 'closure' ? t('add_closure') : t('add_date_hours'), { back_to: exceptionsBase, fields, save_label: t('save'), cancel_label: t('cancel'), require_valid_save: true,
        commit: { kind: 'submit_request', path: target, method: 'PUT', base: { kind, updated_at: loc.updated_at }, return_to: exceptionsBase },
        rows: entry ? [{ id: 'remove', label: t('remove_exception'), action: { kind: 'request', label: t('remove_exception'), return_to: exceptionsBase, requests: [{ path: target, method: 'DELETE' }] } }] : [] })
    }
    default: {
      if (leaf.startsWith('hours/')) {
        const hours = locationHoursScreens({ locale, slug, loc, link: suffix => to(`/hours${suffix}`, `hours${suffix}`), back_to: `${place}/hours`, index_back_to: place })
        const found = hours.leaf(`/${leaf.slice('hours/'.length)}`)
        if (found) return found
      }
      throw new HTTPError({ statusCode: 404, message: 'Page not found' })
    }
  }
}

/** A line saying the location's address and sharing are every one of its homes', when it holds more than one. */
export function sharedLocationLine(homes: number, place: string, locale: string) {
  return homes > 1 ? platformText(locale, 'cms.this_address_and_location_sharing_apply_to_all_value_1_homes_at_value_2', { value_1: homes, value_2: place }) : undefined
}

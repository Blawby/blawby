import { photoUpload } from '~/server/utils/media-mime'
import { HTTPError, type H3Event } from 'nitro'
import { BATCH_VIEWER, isOrganizationWideRole, memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import type { DashboardProductRead, ProductReadLeaf } from '~/server/utils/dashboard-editor-resources'
import type { MemberResources } from '~/server/utils/dashboard-context'
import { listMediaAssetsQuery, type MediaAsset } from '~/server/utils/media-asset-manager'
import { stayAccessFor } from '~/server/domain/stays'
import { stayAmenities } from '~/shared/stay-listing'
import { stayRoomAccessibilityDefinitions } from '~/shared/stay-accessibility'
import { stayBedTypes, stayPhotoRoomName, stayPhotoRoomTypes, stayPhotoTourTasks, type StayPhotoRoom } from '~/shared/stay-photos'
import { mediaStillUrl, uniqueMediaAssets } from '~/shared/media-placement-contract'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogField, CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { listingScreenEndpoint } from '~/shared/catalog-routes'
import { childAddress, resolveDashboardRoute } from '~/shared/dashboard-route'

/**
 * A listing's photos. A stay's photo tour is rooms and spaces, each with its photos in order; every photo has its own screen
 * (visual description, room, place in the order, remove). Any other listing has a cover and an ordered gallery. Each change is
 * one request to the operation that owns it: the stay home's photo routes, or the media placement routes.
 */
export function photoLeaf(event: H3Event, slug: string, productId: string, screen: string, from?: string): ProductReadLeaf | null {
  if (screen !== 'photo' && !screen.startsWith('photo/')) return null
  const parts = screen.split('/')
  if (parts[1] === 'rooms' && parts[3] && !['add', 'delete'].includes(parts[3])) return null
  // Adding offers the organization's own photos beside the upload.
  const adding = parts.at(-1) === 'add'
  return { statements: adding ? [listMediaAssetsQuery({ sql: BATCH_VIEWER.organization }, { kind: 'image', limit: 100 })] : [],
    read: ({ product }, { env, organization, rows }) => photoScreen(event, slug, productId, parts, { env, organization, product, rows }, from) }
}

async function photoScreen(event: H3Event, slug: string, productId: string, parts: string[], { env, organization, product, rows }: Pick<MemberResources, 'env' | 'organization' | 'rows'> & { product: DashboardProductRead['product'] }, from?: string): Promise<CatalogScreenDocument> {
  const area = parts[1]
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const manage = product.kind === 'stay' ? (await stayAccessFor(memberAccessPrincipal(organization, { env, event }))).manage : true
  const org = encodeURIComponent(organization.id)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const index = `${base}/photo`
  const link = (screen: string, opener?: string): CatalogRow['document'] => ({ kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, screen, undefined, opener) })
  const withOpener = (path: string, opener?: string) => path + (opener ? `?${new URLSearchParams({ from: opener })}` : '')
  const gridOpener = (grid: string) => `products/${encodeURIComponent(productId)}/${grid}`
  const form = (title: string, fields: CatalogField[], path: string, method: 'POST' | 'PUT' | 'PATCH', baseBody: Record<string, unknown>, returnTo: string, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields: fields.map(field => ({ ...field, disabled: !manage || field.disabled })), save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...extra,
    ...(manage ? { commit: { kind: 'submit_request' as const, path, method, return_to: returnTo, base: baseBody } } : {}),
  })
  /**
   * A ••• item that places a photo before or after another in `order`, as one request; `request` writes that placement in the operation's own words.
   * The first photo has no Move backward and the last no Move forward; Make cover photo is offered on every photo but the cover.
   */
  type Placement = { before: string } | { after: string }
  const placeItem = (id: string, label: string, icon: string, anchor: Placement | null, request: (placement: Placement) => { path: string; method: 'POST' | 'PUT'; body: Record<string, unknown> }) =>
    anchor ? { id, label, icon, action: { kind: 'request' as const, label, requests: [request(anchor)] } } : { id, label, icon, disabled: true as const }
  const placeItems = (order: string[], photoId: string, request: (placement: Placement) => { path: string; method: 'POST' | 'PUT'; body: Record<string, unknown> }, cover: boolean) => {
    const at = order.indexOf(photoId)
    return [
      ...(cover && at > 0 ? [placeItem('cover', t('make_cover_photo'), 'i-lucide-image', { before: order[0]! }, request)] : []),
      placeItem('backward', t('move_backward'), 'i-lucide-arrow-left', at > 0 ? { before: order[at - 1]! } : null, request),
      placeItem('forward', t('move_forward'), 'i-lucide-arrow-right', at < order.length - 1 ? { after: order[at + 1]! } : null, request)]
  }
  const photos = uniqueMediaAssets([...(product.image ? [product.image] : []), ...product.gallery]).filter(photo => photo.kind === 'image')
  const photoLabel = (id: string) => t('photo_value_1', { value_1: photos.findIndex(photo => photo.asset_id === id) + 1 })
  /** Add photos posts the photos chosen, so with nothing chosen (none uploaded, or the upload removed) Save is off. */
  const addPhotos = (title: string, add: { fields: CatalogField[]; base: Record<string, unknown>; path: string }, returnTo: string, extra: Partial<CatalogScreenDocument> = {}, method: 'POST' | 'PUT' = 'POST') =>
    form(title, add.fields, add.path, method, add.base, returnTo, { allow_unchanged: false, require_one_of: ['asset_id', 'library'], ...extra })
  /**
   * Choose a photo already in the organization's library, or upload one. `into` is where the chosen photo's id lands in the
   * request: the stay's own photo route takes `asset_id`; a gallery placement takes its whole list, the new photo last.
   */
  const addFields = async (path: string, extraBody: Record<string, unknown>, into = 'asset_id'): Promise<{ fields: CatalogField[]; base: Record<string, unknown>; path: string }> => {
    if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
    const library = (rows[0]!.results as unknown as MediaAsset[]).filter(asset => !photos.some(photo => photo.asset_id === asset.id))
    return { path, base: extraBody, fields: [
      { key: 'asset_id', hide_label: true, label: t('add_photos'), kind: 'upload', value: '', optional: true, empty_as_null: true, upload: { ...photoUpload(locale, organization.id), inline_library: true, tile: true },
        ...(into === 'asset_id' ? {} : { submit: { key: into, format: 'text' as const }, omit_empty: true as const }) },
      ...(library.length ? [{ key: 'library', label: t('content_1_add_from_media_library', { content_1: '' }).trim(), kind: 'radio' as const, choice_layout: 'tiles' as const, value: '', optional: true,
        choices: library.map(asset => ({ value: asset.id, label: asset.alt_text || t('photo_55c64d'), image: asset.public_url, body: { [into]: asset.id } })) }] : [])] }
  }

  if (product.kind !== 'stay' || !product.stay) {
    // The cover and the gallery after it, each a placement written as its whole ordered list.
    const placements = `/api/editor/organizations/${org}/media/placements`
    const gallery = { owner_type: 'product', owner_id: productId, slot: 'gallery' }
    // The grid shows the photos; each write sends the whole gallery, its videos included.
    const items = product.gallery.filter(photo => photo.kind === 'image')
    const order = product.gallery.map(item => item.asset_id)
    const moved = (photoId: string, placement: Placement) => {
      const rest = order.filter(id => id !== photoId)
      const at = rest.indexOf('before' in placement ? placement.before : placement.after) + ('before' in placement ? 0 : 1)
      return [...rest.slice(0, at), photoId, ...rest.slice(at)]
    }
    if (!area) return form(t('photo'), [{ key: 'asset_id', label: t('value_1_photo', { value_1: product.name }), kind: 'upload', value: product.image?.asset_id ?? '', display_url: product.image ? mediaStillUrl(product.image) : null, optional: true, empty_as_null: true, omit_empty: true, submit: { key: 'asset_ids.0', format: 'text' }, upload: { ...photoUpload(locale, organization.id), tile: true, choose_label: t('add_photo'), replace_label: t('change_photo') } }],
      placements, 'PUT', { placement: { owner_type: 'product', owner_id: productId, slot: 'image' }, asset_ids: [] }, index, {
        lead: t('the_picture_guests_recognise_this_by_in_the_list_and_on_your'), back_to: base,
        ...(manage ? { primary_action: { id: 'add', label: t('add_photos'), icon: 'i-lucide-plus', to: `${index}/gallery/add`, document: link('photo/gallery/add') } } : {}),
        // Each photo is its picture in the grid; its ••• moves it one place or removes it, as the stay's photos.
        row_style: 'grid', rows: items.map((photo, at): CatalogRow => {
          const label = t('photo_value_1', { value_1: at + 1 })
          return { id: photo.asset_id, label, image: mediaStillUrl(photo), ...(manage ? { menu_label: t('options_for_value_1', { value_1: label.toLowerCase() }), menu: [
            ...placeItems(items.map(item => item.asset_id), photo.asset_id, placement => ({ path: placements, method: 'PUT', body: { placement: gallery, asset_ids: moved(photo.asset_id, placement) } }), false),
            { id: 'remove', label: t('remove_photo'), icon: 'i-lucide-trash-2', action: { kind: 'request' as const, label: t('remove_photo'),
              requests: [{ path: placements, method: 'PUT' as const, body: { placement: gallery, asset_ids: order.filter(id => id !== photo.asset_id) } }],
              confirm: { title: t('remove_this_photo'), detail: t('value_1_is_removed_here_and_stays_in_your_media_library', { value_1: label }), confirm_label: t('remove_photo'), cancel_label: t('cancel') } } }] } : {}) }
        }) })
    if (area !== 'gallery' || parts[2] !== 'add' || parts.length !== 3) throw new HTTPError({ statusCode: 404, message: 'Photo screen not found' })
    const add = await addFields(placements, { placement: gallery, asset_ids: order }, `asset_ids.${order.length}`)
    return addPhotos(t('add_photos'), add, index, {}, 'PUT')
  }

  // A stay: rooms and spaces, then photos by room.
  const rooms = product.stay.photo_rooms
  const roomTypes = stayPhotoRoomTypes(locale)
  const homeApi = `/api/dashboard/stay-homes/${encodeURIComponent(productId)}`
  const photosPath = `${homeApi}/photos?org=${encodeURIComponent(slug)}`
  const roomName = (room: StayPhotoRoom) => stayPhotoRoomName(room, rooms, roomTypes[room.type].label)
  const roomOf = (photoId: string) => rooms.find(room => room.photo_ids.includes(photoId)) ?? null
  const assigned = new Set(rooms.flatMap(room => room.photo_ids))
  const additional = photos.filter(photo => !assigned.has(photo.asset_id))
  const count = (n: number) => n ? `${n} ${n === 1 ? t('photo_55c64d') : t('photos')}` : t('add_photos')
  const order = photos.map(photo => photo.asset_id)
  // A photo is its picture: the cover carries the cover's pill, and the photo's own screen says which room it is in. In All photos its ••• moves it one place
  // in the order, as Vue's grid did: one request places it before or after its neighbour, and the first photo is the cover.
  const placePhoto = (photoId: string) => (placement: Placement) => ({ path: photosPath, method: 'PUT' as const,
    body: { moves: [{ photo_id: photoId, ...('before' in placement ? { before_photo_id: placement.before } : { after_photo_id: placement.after }) }] } })
  const photoRows = (list: typeof photos, opener?: string, moves = false): CatalogRow[] => list.map(photo => ({ id: photo.asset_id, label: photoLabel(photo.asset_id),
    ...(product.image?.asset_id === photo.asset_id ? { badge: { label: t('cover_photo'), tone: 'neutral' as const } } : {}),
    image: mediaStillUrl(photo), to: withOpener(`${index}/photos/${encodeURIComponent(photo.asset_id)}`, opener), document: link(`photo/photos/${photo.asset_id}`, opener),
    ...(moves && manage ? { menu_label: t('options_for_value_1', { value_1: photoLabel(photo.asset_id).toLowerCase() }), menu: placeItems(order, photo.asset_id, placePhoto(photo.asset_id), true) } : {}) }))
  // Where photos can be moved: a room, Additional photos, or a new room of a type. Built only for the screens that move photos.
  const destinations = () => [
    ...rooms.map(room => ({ value: room.id, label: roomName(room), image: mediaStillUrl(photos.find(entry => room.photo_ids.includes(entry.asset_id))) ?? roomTypes[room.type].artwork, body: { room_id: room.id } })),
    { value: 'additional', label: t('additional_photos'), image: '/images/empty-states/photos.webp', body: { room_id: null } },
    ...Object.entries(roomTypes).map(([type, entry]) => ({ value: `new:${type}`, label: `${t('add_new')} ${entry.label}`, image: entry.artwork, body: { new_room_type: type } }))]
  // A grid of photos is headed by Manage photos and its +; managing picks photos to move to a room or take off the home, each in one request.
  const photoGrid = (grid: string, list: typeof photos, add: string): Partial<CatalogScreenDocument> => {
    if (!manage) return {}
    const opener = add === 'photo/add' ? gridOpener(grid) : undefined
    return {
      header_actions: [...(list.length ? [{ id: 'manage', label: t('manage_photos'), icon: 'i-lucide-list-checks', to: `${base}/${grid}?select=1` }] : []),
        { id: 'add', label: t('add_photos'), icon: 'i-lucide-plus',
          to: withOpener(`${base}/${add}`, opener), document: link(add, opener) }],
      ...(list.length ? { bulk_edit: { title: t('select_photos'), close_label: t('close_value_1', { value_1: t('select_photos') }), deselect_label: t('deselect'),
        count_label: t('value_1_selected', { value_1: '{value_1}' }), select_label: t('select_value_1', { value_1: '{value_1}' }), actions: [
          { id: 'move', label: t('move_selected_photos'), icon: 'i-lucide-folder-input', path: `${homeApi}/photos/move?org=${encodeURIComponent(slug)}`, method: 'PUT' as const, key: 'photos',
            items: Object.fromEntries(list.map(photo => [photo.asset_id, { photo_id: photo.asset_id, expected_room_id: roomOf(photo.asset_id)?.id ?? null }])),
            choices: destinations(), save_label: t('move'), cancel_label: t('cancel') },
          { id: 'remove', label: t('remove_selected_photos'), icon: 'i-lucide-trash-2', tone: 'error' as const, path: photosPath, method: 'DELETE' as const, key: 'photo_ids',
            confirm: { title: t('remove_selected_photos'), detail: t('value_1_selected', { value_1: '{value_1}' }), confirm_label: t('remove'), cancel_label: t('cancel') } }] } } : {}),
    }
  }
  const emptyPhotos = { empty_title: t('add_your_first_photo'), empty_illustration: '/images/empty-states/photos.webp' }

  const tasks = manage && !area ? stayPhotoTourTasks(rooms, photos.length) : []
  if (!area) return { title: t('photo_tour'), lead: t('manage_photos_by_room_or_space_guests_see_your_photo_tour_once'), presentation: dashboardPresentation, fields: [], back_to: base, row_style: 'grid',
    ...(tasks.length ? { intro: { rows: [{ id: 'photo-tasks', label: tasks.length === 1 ? t('you_have_1_task') : t('you_have_value_1_tasks', { value_1: tasks.length }),
      icon: 'i-lucide-list-checks', summary: tasks[0] === 'rooms/add' ? t('add_a_room_or_space') : t('add_photos'), to: `${index}/${tasks[0]}` }] } } : {}),
    // Every photo, then adding photos or a room, as Vue's header held them.
    header_actions: [{ id: 'all', label: t('all_photos'), summary: count(photos.length), to: `${index}/photos`, document: link('photo/photos') },
      ...(manage ? [{ id: 'add', label: t('add_photos_room_or_space'), icon: 'i-lucide-plus', menu: [{ id: 'photos', label: t('add_photos'), to: `${index}/add`, document: link('photo/add') },
        { id: 'room', label: t('add_a_room_or_space'), to: `${index}/rooms/add`, document: link('photo/rooms/add') }] }] : [])],
    rows: [...rooms.map((room): CatalogRow => ({ id: room.id, label: roomName(room), summary: count(room.photo_ids.length), image: mediaStillUrl(photos.find(photo => room.photo_ids.includes(photo.asset_id))) ?? roomTypes[room.type].artwork,
      image_fit: room.photo_ids.length ? 'cover' : 'contain', to: `${index}/rooms/${encodeURIComponent(room.id)}`, document: link(`photo/rooms/${room.id}`) })),
    { id: 'additional', label: t('additional_photos'), summary: count(additional.length), image: mediaStillUrl(additional[0]) ?? '/images/empty-states/photos.webp', image_fit: additional.length ? 'cover' : 'contain',
      to: `${index}/additional-photos`, document: link('photo/additional-photos') }] }
  if (area === 'photos' && !parts[2]) return { title: t('all_photos'), presentation: dashboardPresentation, fields: [], back_to: index, row_style: 'grid', ...(photos.length ? {} : emptyPhotos), ...photoGrid('photo/photos', photos, 'photo/add'), rows: photoRows(photos, undefined, true) }
  if (area === 'additional-photos') return { title: t('additional_photos'), lead: t('stay_additional_photos_explanation'), presentation: dashboardPresentation, fields: [], back_to: index, row_style: 'grid', ...(additional.length ? {} : emptyPhotos), ...photoGrid('photo/additional-photos', additional, 'photo/add'), rows: photoRows(additional, gridOpener('photo/additional-photos')) }
  if (area === 'add') {
    const add = await addFields(photosPath, {})
    const opener = from && resolveDashboardRoute(withOpener(`${index}/add`, from))?.over
    return addPhotos(t('add_photos'), add, opener || `${index}/photos`)
  }

  if (area === 'rooms') {
    const id = parts[2]
    if (id === 'add') return form(t('add_a_room_or_space'), [{ key: 'type', label: t('room_or_space_type'), kind: 'radio', value: '',
      choices: Object.entries(roomTypes).map(([value, type]) => ({ value, label: type.label, image: type.artwork })) }], `${homeApi}/rooms?org=${encodeURIComponent(slug)}`, 'POST', {}, index)
    const room = rooms.find(entry => entry.id === id)
    if (!room) throw new HTTPError({ statusCode: 404, message: 'Room not found' })
    const roomScreen = `photo/rooms/${encodeURIComponent(room.id)}`
    const roomBase = `${base}/${roomScreen}`
    if (parts[3] === 'add') {
      const add = await addFields(photosPath, { room_id: room.id })
      // The listing's other photos, each named by where it is now, move into this room in one request.
      const listed = photos.filter(photo => !room.photo_ids.includes(photo.asset_id)).map((photo): CatalogRow => {
        const owner = roomOf(photo.asset_id)
        return { id: photo.asset_id, label: photoLabel(photo.asset_id), summary: owner ? roomName(owner) : t('additional_photos'), image: mediaStillUrl(photo), group: 'listing',
          action: { kind: 'request', label: t('add_photos_to_value_1', { value_1: roomName(room) }), return_to: roomBase,
            requests: [{ path: `${homeApi}/photos/move?org=${encodeURIComponent(slug)}`, method: 'PUT', body: { room_id: room.id, photos: [{ photo_id: photo.asset_id, expected_room_id: owner?.id ?? null }] } }] } }
      })
      return addPhotos(t('add_photos_to_value_1', { value_1: roomName(room) }), add, roomBase,
        manage && listed.length ? { rows: listed, groups: [{ id: 'listing', label: t('listing_photos') }], image_size: 56 } : {})
    }
    const mine = photos.filter(photo => room.photo_ids.includes(photo.asset_id))
    const labels = stayAmenities(locale)
    const accessibility = stayRoomAccessibilityDefinitions(locale)
    const detail = (id: string, label: string, summary: string, placeholder?: boolean): CatalogRow => ({ id, label, summary, ...(placeholder ? { placeholder: true } : {}), to: `${roomBase}/${id}`, document: link(`photo/rooms/${room.id}/${id}`) })
    // The room leads with its photos, as Airbnb's; a room with none leads with the tile that adds them.
    return { title: roomName(room), presentation: dashboardPresentation, fields: [], back_to: index, row_style: 'grid', ...photoGrid(roomScreen, mine, `${roomScreen}/add`),
      rows: [...mine.length ? photoRows(mine, gridOpener(roomScreen)) : manage ? [{ id: 'add-photos', label: t('photos_5e3147'), summary: t('add_photos'), image: roomTypes[room.type].artwork, image_fit: 'contain' as const,
        to: `${roomBase}/add`, document: link(`photo/rooms/${room.id}/add`) }] : [],
        detail('beds', t('sleeping_arrangements'), room.sleeping_arrangements === null ? t('add_details') : room.sleeping_arrangements.map(bed => `${bed.count} ${stayBedTypes(locale)[bed.type].label}`).join(', ') || t('no_beds_in_this_room'), room.sleeping_arrangements === null),
        ...(room.type === 'bedroom' ? [detail('privacy', t('privacy_info'), room.private_attached_bathroom === null ? t('add_details') : room.private_attached_bathroom ? t('private_attached_bathroom') : t('no_private_attached_bathroom'), room.private_attached_bathroom === null)] : []),
        detail('amenities', t('amenities'), room.amenities.length ? room.amenities.map(code => labels[code].label).join(', ') : t('add_amenities'), room.amenities.length === 0),
        ...(room.type === 'bedroom' ? [detail('accessibility', t('accessibility_features'), room.accessibility.some(feature => feature.available === true)
          ? room.accessibility.filter(feature => feature.available === true).map(feature => accessibility[feature.feature].label).join(', ')
          : room.accessibility.some(feature => feature.available === false) ? t('value_1_of_value_2_details_provided', { value_1: room.accessibility.filter(feature => feature.available !== null).length, value_2: room.accessibility.length }) : t('add_details'),
        room.accessibility.every(feature => feature.available === null))] : []),
        ...(manage ? [{ id: 'delete', label: t('delete_room_or_space_be11f7'), icon: 'i-lucide-trash-2', action: { kind: 'request' as const, label: t('delete_room_or_space_be11f7'),
          requests: [{ path: `${homeApi}/rooms/${encodeURIComponent(room.id)}?org=${encodeURIComponent(slug)}`, method: 'DELETE' as const }],
          confirm: { title: t('delete_room_or_space'), detail: t('delete_value_1_its_photos_will_move_to_additional_photos_and_stay', { value_1: roomName(room) }), confirm_label: t('delete_room_or_space_be11f7'), cancel_label: t('cancel') }, return_to: index } }] : [])] }
  }

  if (area === 'photos') {
    const id = parts[2]!
    const photo = photos.find(entry => entry.asset_id === id)
    if (!photo) throw new HTTPError({ statusCode: 404, message: 'Photo not found' })
    // A photo with no still yet opens without its picture, so its description can still be written and the photo removed.
    const photoUrl = mediaStillUrl(photo)
    const here = roomOf(id)
    const photoBase = `${index}/photos/${encodeURIComponent(id)}`
    const leaf = parts[3]
    const opener = from && resolveDashboardRoute(withOpener(photoBase, from))?.over
    const gallery = opener || `${index}/photos`
    const detail = withOpener(photoBase, opener ? from : undefined)
    if (leaf === 'room') {
      const move = (target: Record<string, unknown>) => ({ ...target, photos: [{ photo_id: id, expected_room_id: here?.id ?? null }] })
      return form(t('choose_a_room_or_space'), [{ key: 'destination', label: t('choose_a_room_or_space'), kind: 'radio', value: here?.id ?? 'additional',
        choices: destinations().map(choice => ({ ...choice, body: move(choice.body) })) }],
      `${homeApi}/photos/move?org=${encodeURIComponent(slug)}`, 'PUT', {}, detail, { lead: t('move_from_value_1', { value_1: here ? roomName(here) : t('additional_photos') }) })
    }
    if (leaf) throw new HTTPError({ statusCode: 404, message: 'Photo screen not found' })
    return form(photoLabel(id), [{ key: 'alt_text', label: t('visual_description'), kind: 'textarea', value: photo.alt_text ?? '', optional: true, empty_as_null: true, trim: true, max_length: 500, text_editor: { counted: true },
      hint: t('describe_what_s_in_this_photo_for_guests_using_a_screen_reader'), ...(photoUrl ? { display_url: photoUrl } : {}) }],
    `${homeApi}/photos/${encodeURIComponent(id)}?org=${encodeURIComponent(slug)}`, 'PATCH', {}, gallery, { back_to: gallery, ...order[0] === id ? { lead: t('cover_photo') } : {}, ...photoUrl ? { gallery: { label: photoLabel(id), urls: [photoUrl], image_ratio: 1.5, previous_label: t('previous_photo'), next_label: t('next_photo') } } : {}, intro: { rows: [
      { id: 'room', label: t('choose_a_room_or_space'), summary: here ? roomName(here) : t('additional_photos'), to: childAddress(detail, 'room'), document: link(`photo/photos/${id}/room`, opener ? from : undefined) }] }, rows: [
      // Production's photo screen makes any photo but the cover the cover in one move to the front.
      ...(manage && order[0] !== id ? [{ id: 'cover', label: t('make_cover_photo'), action: { kind: 'request' as const, label: t('make_cover_photo'), requests: [placePhoto(id)({ before: order[0]! })] } }] : []),
      ...(manage ? [{ id: 'remove', label: t('remove_photo'), action: { kind: 'request' as const, label: t('remove_photo'), requests: [{ path: `${homeApi}/photos/${encodeURIComponent(id)}?org=${encodeURIComponent(slug)}`, method: 'DELETE' as const }],
        confirm: { title: t('remove_this_photo'), detail: t('value_1_is_removed_here_and_stays_in_your_media_library', { value_1: photoLabel(id) }), confirm_label: t('remove_photo'), cancel_label: t('cancel') }, return_to: gallery } }] : [])] })
  }
  throw new HTTPError({ statusCode: 404, message: 'Photo screen not found' })
}

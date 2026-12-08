import { HTTPError, type H3Event } from 'nitro'
import { isOrganizationWideRole, memberAccessPrincipal } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { readEditorProduct } from '~/server/utils/dashboard-editor-resources'
import { listMediaAssetsQuery, type MediaAsset } from '~/server/utils/media-asset-manager'
import { stayAccessFor } from '~/server/domain/stays'
import { stayAmenities } from '~/shared/stay-listing'
import { stayRoomAccessibilityDefinitions } from '~/shared/stay-accessibility'
import { isStayPhotoRoomType, stayBedTypes, stayPhotoRoomName, stayPhotoRoomTypes, type StayPhotoRoom } from '~/shared/stay-photos'
import { mediaStillUrl, uniqueMediaAssets } from '~/shared/media-placement-contract'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { listingScreenEndpoint, type CatalogField, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'

/**
 * A listing's photos. A stay's photo tour is rooms and spaces, each with its photos in order; every photo has its own screen
 * (visual description, room, place in the order, remove). Any other listing has a cover and an ordered gallery. Each change is
 * one request to the operation that owns it: the stay home's photo routes, or the media placement routes.
 */
export async function readPhotoScreen(event: H3Event, slug: string, productId: string, screen: string): Promise<CatalogScreenDocument | null> {
  if (screen !== 'photo' && !screen.startsWith('photo/')) return null
  const parts = screen.split('/')
  const area = parts[1]
  if (area === 'rooms' && parts[3] && !['add', 'delete'].includes(parts[3])) return null
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const adding = parts.at(-1) === 'add'
  const { env, organization, product, rows } = await readEditorProduct(event, slug, productId,
    adding ? [listMediaAssetsQuery({ sql: '(SELECT organization_id FROM editor_product)' }, { kind: 'image', limit: 100 })] : [], { media: true })
  const manage = product.kind === 'stay' ? (await stayAccessFor(memberAccessPrincipal(organization, { env, event }))).manage : true
  const org = encodeURIComponent(organization.id)
  const base = `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(productId)}`
  const index = `${base}/photo`
  const link = (to: string): CatalogRow['document'] => ({ kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, productId, to) })
  const upload = { path: `/api/editor/organizations/${org}/media/upload`, field: 'image' as const, accept: 'image' as const, max_bytes: 20 * 1024 * 1024, choose_label: t('add_photos'), replace_label: t('add_photos'), remove_label: t('remove_photo') }
  const form = (title: string, fields: CatalogField[], path: string, method: 'POST' | 'PUT' | 'PATCH', baseBody: Record<string, unknown>, returnTo: string, extra: Partial<CatalogScreenDocument> = {}): CatalogScreenDocument => ({
    title, presentation: dashboardPresentation, rows: [], fields: fields.map(field => ({ ...field, disabled: !manage || field.disabled })), save_label: t('save'), cancel_label: t('cancel'), desktop_cancel: true, ...extra,
    ...(manage ? { commit: { kind: 'submit_request' as const, path, method, return_to: returnTo, base: baseBody } } : {}),
  })
  const photos = uniqueMediaAssets([...(product.image ? [product.image] : []), ...product.gallery]).filter(photo => photo.kind === 'image')
  const photoLabel = (id: string) => t('photo_value_1', { value_1: photos.findIndex(photo => photo.asset_id === id) + 1 })
  /** Choose a photo already in the organization's library, or upload one. */
  const addFields = async (path: string, extraBody: Record<string, unknown>): Promise<{ fields: CatalogField[]; base: Record<string, unknown>; path: string }> => {
    if (!isOrganizationWideRole(organization.role)) throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
    const library = (rows[0]!.results as unknown as MediaAsset[]).filter(asset => !photos.some(photo => photo.asset_id === asset.id))
    return { path, base: extraBody, fields: [
      { key: 'asset_id', label: t('add_photos'), kind: 'upload', value: '', optional: true, empty_as_null: true, upload },
      ...(library.length ? [{ key: 'library', label: t('content_1_add_from_media_library', { content_1: '' }).trim(), kind: 'radio' as const, value: '', optional: true,
        choices: library.map(asset => ({ value: asset.id, label: asset.alt_text || asset.file_name || asset.id, image: asset.thumbnail_url ?? asset.public_url, body: { asset_id: asset.id } })) }] : [])] }
  }

  if (product.kind !== 'stay' || !product.stay) {
    // The cover and the gallery after it, each a placement the media routes keep.
    const placements = `/api/editor/organizations/${org}/media/placements`
    const gallery = { owner_type: 'product', owner_id: productId, slot: 'gallery' }
    const items = product.gallery.filter(photo => photo.kind === 'image')
    if (!area) return form(t('photo'), [{ key: 'asset_id', label: t('value_1_photo', { value_1: product.name }), kind: 'upload', value: product.image?.asset_id ?? '', display_url: product.image ? mediaStillUrl(product.image) : null, optional: true, empty_as_null: true, upload }],
      placements, 'PUT', { placement: { owner_type: 'product', owner_id: productId, slot: 'image' } }, index, {
        lead: t('the_picture_guests_recognise_this_by_in_the_list_and_on_your'), back_to: base,
        ...(manage ? { primary_action: { id: 'add', label: t('add_photos'), icon: 'i-lucide-plus', to: `${index}/gallery/add`, document: link('photo/gallery/add') } } : {}),
        rows: items.map((photo, at): CatalogRow => ({ id: photo.asset_id, label: t('photo_value_1', { value_1: at + 1 }), summary: photo.alt_text ?? '', image: mediaStillUrl(photo), to: `${index}/gallery/${encodeURIComponent(photo.asset_id)}`, document: link(`photo/gallery/${photo.asset_id}`) })) })
    if (area !== 'gallery') throw new HTTPError({ statusCode: 404, message: 'Photo screen not found' })
    const id = parts[2]
    if (id === 'add') { const add = await addFields(`${placements}/attach`, { placement: gallery }); return form(t('add_photos'), add.fields, add.path, 'POST', add.base, index) }
    const at = items.findIndex(photo => photo.asset_id === id)
    if (at < 0) throw new HTTPError({ statusCode: 404, message: 'Photo not found' })
    const photo = items[at]!
    return form(t('photo_value_1', { value_1: at + 1 }), [{ key: 'position', label: t('photo'), kind: 'radio', value: String(at),
      choices: items.map((anchor, position) => ({ value: String(position), label: String(position + 1), body: { moves: position === at ? [] : [{ asset_id: photo.asset_id, ...(position < at ? { before_asset_id: anchor.asset_id } : { after_asset_id: anchor.asset_id }) }] } })) }],
    `${placements}/reorder`, 'POST', { placement: gallery }, index, { rows: manage ? [{ id: 'remove', label: t('remove_photo'), value: t('remove_photo'),
      action: { kind: 'request', label: t('remove_photo'), requests: [{ path: `${placements}/remove`, method: 'POST', body: { placement: gallery, asset_id: photo.asset_id } }],
        confirm: { title: t('remove_photo'), detail: t('remove_photo'), confirm_label: t('remove_photo'), cancel_label: t('cancel') }, return_to: index } }] : [] })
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
  // A photo is its picture: the cover carries the cover's pill, and the photo's own screen says which room it is in.
  const photoRows = (list: typeof photos): CatalogRow[] => list.map(photo => ({ id: photo.asset_id, label: photoLabel(photo.asset_id),
    ...(product.image?.asset_id === photo.asset_id ? { badge: { label: t('cover_photo'), tone: 'neutral' as const } } : {}),
    image: mediaStillUrl(photo), to: `${index}/photos/${encodeURIComponent(photo.asset_id)}`, document: link(`photo/photos/${photo.asset_id}`) }))
  const addAction = (to: string) => manage ? { primary_action: { id: 'add', label: t('add_photos'), icon: 'i-lucide-plus', to: `${base}/${to}`, document: link(to) } } : {}
  const emptyPhotos = { empty_title: t('add_your_first_photo'), empty_illustration: '/images/empty-states/photos.webp' }

  if (!area) return { title: t('photo_tour'), lead: t('manage_photos_by_room_or_space_guests_see_your_photo_tour_once'), presentation: dashboardPresentation, fields: [], back_to: base, row_style: 'grid',
    // Every photo, then adding photos or a room, as Vue's header held them.
    header_actions: [{ id: 'all', label: t('all_photos'), summary: count(photos.length), to: `${index}/photos`, document: link('photo/photos') },
      ...(manage ? [{ id: 'add', label: t('add_photos_room_or_space'), icon: 'i-lucide-plus', menu: [{ id: 'photos', label: t('add_photos'), to: `${index}/add`, document: link('photo/add') },
        { id: 'room', label: t('add_a_room_or_space'), to: `${index}/rooms/add`, document: link('photo/rooms/add') }] }] : [])],
    rows: [...rooms.map((room): CatalogRow => ({ id: room.id, label: roomName(room), summary: count(room.photo_ids.length), image: mediaStillUrl(photos.find(photo => room.photo_ids.includes(photo.asset_id))) ?? roomTypes[room.type].artwork,
      to: `${index}/rooms/${encodeURIComponent(room.id)}`, document: link(`photo/rooms/${room.id}`) })),
    { id: 'additional', label: t('additional_photos'), summary: count(additional.length), image: mediaStillUrl(additional[0]) ?? '/images/empty-states/photos.webp', to: `${index}/additional-photos`, document: link('photo/additional-photos') }] }
  if (area === 'photos' && !parts[2]) return { title: t('all_photos'), presentation: dashboardPresentation, fields: [], back_to: index, row_style: 'grid', ...(photos.length ? {} : emptyPhotos), ...addAction('photo/add'), rows: photoRows(photos) }
  if (area === 'additional-photos') return { title: t('additional_photos'), presentation: dashboardPresentation, fields: [], back_to: index, row_style: 'grid', ...(additional.length ? {} : emptyPhotos), ...addAction('photo/add'), rows: photoRows(additional) }
  if (area === 'add') { const add = await addFields(photosPath, {}); return form(t('add_photos'), add.fields, add.path, 'POST', add.base, `${index}/photos`) }

  if (area === 'rooms') {
    const id = parts[2]
    if (id === 'add') return form(t('add_a_room_or_space'), [{ key: 'type', label: t('room_or_space_type'), kind: 'radio', value: '',
      choices: Object.entries(roomTypes).map(([value, type]) => ({ value, label: type.label, image: type.artwork })) }], `${homeApi}/rooms?org=${encodeURIComponent(slug)}`, 'POST', {}, index)
    const room = rooms.find(entry => entry.id === id)
    if (!room) throw new HTTPError({ statusCode: 404, message: 'Room not found' })
    const roomBase = `${index}/rooms/${encodeURIComponent(room.id)}`
    if (parts[3] === 'add') { const add = await addFields(photosPath, { room_id: room.id }); return form(t('add_photos_to_value_1', { value_1: roomName(room) }), add.fields, add.path, 'POST', add.base, roomBase) }
    const mine = photos.filter(photo => room.photo_ids.includes(photo.asset_id))
    const labels = stayAmenities(locale)
    const accessibility = stayRoomAccessibilityDefinitions(locale)
    const detail = (id: string, label: string, summary: string, placeholder?: boolean): CatalogRow => ({ id, label, summary, ...(placeholder ? { placeholder: true } : {}), to: `${roomBase}/${id}`, document: link(`photo/rooms/${room.id}/${id}`) })
    return { title: roomName(room), presentation: dashboardPresentation, fields: [], back_to: index, row_style: 'grid', ...(mine.length ? {} : emptyPhotos), ...addAction(`photo/rooms/${room.id}/add`),
      rows: [...photoRows(mine),
        detail('beds', t('sleeping_arrangements'), room.sleeping_arrangements === null ? t('add_details') : room.sleeping_arrangements.map(bed => `${bed.count} ${stayBedTypes(locale)[bed.type].label}`).join(', '), room.sleeping_arrangements === null),
        ...(room.type === 'bedroom' ? [detail('privacy', t('privacy_info'), room.private_attached_bathroom === null ? t('add_details') : room.private_attached_bathroom ? t('private_attached_bathroom') : t('no_private_attached_bathroom'), room.private_attached_bathroom === null)] : []),
        detail('amenities', t('amenities'), room.amenities.length ? room.amenities.map(code => labels[code].label).join(', ') : t('add_amenities'), room.amenities.length === 0),
        ...(room.type === 'bedroom' ? [detail('accessibility', t('accessibility_features'), room.accessibility.some(feature => feature.available === true)
          ? room.accessibility.filter(feature => feature.available === true).map(feature => accessibility[feature.feature].label).join(', ')
          : room.accessibility.some(feature => feature.available === false) ? t('value_1_of_value_2_details_provided', { value_1: room.accessibility.filter(feature => feature.available !== null).length, value_2: room.accessibility.length }) : t('add_details'),
        room.accessibility.every(feature => feature.available === null))] : []),
        ...(manage ? [{ id: 'delete', label: t('delete_room_or_space_be11f7'), value: t('delete_room_or_space_be11f7'), action: { kind: 'request' as const, label: t('delete_room_or_space_be11f7'),
          requests: [{ path: `${homeApi}/rooms/${encodeURIComponent(room.id)}?org=${encodeURIComponent(slug)}`, method: 'DELETE' as const }],
          confirm: { title: t('delete_room_or_space'), detail: t('delete_value_1_its_photos_will_move_to_additional_photos_and_stay', { value_1: roomName(room) }), confirm_label: t('delete_room_or_space_be11f7'), cancel_label: t('cancel') }, return_to: index } }] : [])] }
  }

  if (area === 'photos') {
    const id = parts[2]!
    const photo = photos.find(entry => entry.asset_id === id)
    if (!photo) throw new HTTPError({ statusCode: 404, message: 'Photo not found' })
    const at = photos.indexOf(photo)
    const here = roomOf(id)
    const photoBase = `${index}/photos/${encodeURIComponent(id)}`
    const leaf = parts[3]
    const all = `${index}/photos`
    if (leaf === 'room') {
      const move = (target: Record<string, unknown>) => ({ ...target, photos: [{ photo_id: id, expected_room_id: here?.id ?? null }] })
      return form(t('choose_a_room_or_space'), [{ key: 'destination', label: t('choose_a_room_or_space'), kind: 'radio', value: here?.id ?? 'additional', choices: [
        ...rooms.map(room => ({ value: room.id, label: roomName(room), image: mediaStillUrl(photos.find(entry => room.photo_ids.includes(entry.asset_id))) ?? roomTypes[room.type].artwork, body: move({ room_id: room.id }) })),
        { value: 'additional', label: t('additional_photos'), image: '/images/empty-states/photos.webp', body: move({ room_id: null }) },
        ...Object.entries(roomTypes).filter(([type]) => isStayPhotoRoomType(type)).map(([type, entry]) => ({ value: `new:${type}`, label: `${t('add_new')} ${entry.label}`, image: entry.artwork, body: move({ new_room_type: type }) }))] }],
      `${homeApi}/photos/move?org=${encodeURIComponent(slug)}`, 'PUT', {}, photoBase, { lead: t('move_from_value_1', { value_1: here ? roomName(here) : t('additional_photos') }) })
    }
    if (leaf === 'order') return form(photoLabel(id), [{ key: 'position', label: t('photo'), kind: 'radio', value: String(at), choices: photos.map((_, position) => {
      const others = photos.filter(entry => entry !== photo).map(entry => entry.asset_id)
      return { value: String(position), label: position === 0 ? t('cover_photo') : String(position + 1), body: { photo_ids: [...others.slice(0, position), id, ...others.slice(position)] } }
    }) }], photosPath, 'PUT', {}, photoBase)
    if (leaf) throw new HTTPError({ statusCode: 404, message: 'Photo screen not found' })
    return form(photoLabel(id), [{ key: 'alt_text', label: t('visual_description'), kind: 'textarea', value: photo.alt_text ?? '', optional: true, empty_as_null: true, trim: true, max_length: 500,
      hint: t('describe_what_s_in_this_photo_for_guests_using_a_screen_reader'), ...(mediaStillUrl(photo) ? { display_url: mediaStillUrl(photo)! } : {}) }],
    `${homeApi}/photos/${encodeURIComponent(id)}?org=${encodeURIComponent(slug)}`, 'PATCH', {}, all, { back_to: all, rows: [
      { id: 'room', label: t('choose_a_room_or_space'), summary: here ? roomName(here) : t('additional_photos'), to: `${photoBase}/room`, document: link(`photo/photos/${id}/room`) },
      { id: 'order', label: t('cover_photo'), summary: at === 0 ? t('cover_photo') : String(at + 1), to: `${photoBase}/order`, document: link(`photo/photos/${id}/order`) },
      ...(manage ? [{ id: 'remove', label: t('remove_photo'), value: t('remove_photo'), action: { kind: 'request' as const, label: t('remove_photo'), requests: [{ path: `${homeApi}/photos/${encodeURIComponent(id)}?org=${encodeURIComponent(slug)}`, method: 'DELETE' as const }],
        confirm: { title: t('remove_photo'), detail: photoLabel(id), confirm_label: t('remove_photo'), cancel_label: t('cancel') }, return_to: all } }] : [])] })
  }
  throw new HTTPError({ statusCode: 404, message: 'Photo screen not found' })
}

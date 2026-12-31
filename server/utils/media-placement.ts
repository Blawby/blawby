import { blockMediaSlots, type TenantPageBlockType } from '~/utils/tenant-page-blocks'
import { isPlatformSite } from '~/utils/site-routing'
import { HTTPError } from 'nitro'
import { executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import { assertResourceAccess, type MemberAccessPrincipal } from '~/server/utils/member-access'
import type { CloudflareEnv } from '~/server/utils/auth'
import {
  hydrateMediaAssetRefs,
  MAX_ORDERED_MEDIA_ASSETS,
  buildMediaPlacementInsertQuery,
  buildMediaPlacementReplacementQueries,
  mediaPlacementOwnerQuery,
  isSingleMediaPlacement,
  readMediaPlacements,
  pruneStayPhotoRoomMembershipsQuery,
  addStayPhotoRoomPlacementsQuery,
  stayAccessibilityEvidenceGuardQueries,
  stayAccessibilityEvidenceWriteError,
  type StoredMediaPlacementItem,
} from '~/server/utils/media-asset-manager'
import { isEditableMediaPlacement, isEditableMediaPlacementOwnerType, uniqueMediaAssets, type EditableMediaPlacementOwnerType, type LogoPresentation, type MediaPlacementOwnerType } from '~/shared/media-placement-contract'
import { refreshSocialCard, socialCardRefreshOwnersForPlacement } from '~/server/utils/social-card'
import { postMediaMutationQueries } from '~/server/utils/post-management'
import { isStayPhotoRoom, parseStaySleepingArrangements, type StayPhotoRoom } from '~/shared/stay-photos'
import { isStayAmenity, stayAmenities, stayCodes } from '~/shared/stay-listing'
import { isStayHomeAccessibility, isStayHomeAccessibilityFeature, isStayRoomAccessibilityFeature, stayHomeAccessibilityDefinitions, stayRoomAccessibilityFeatures, type StayHomeAccessibility } from '~/shared/stay-accessibility'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import { organizationEventQuery } from '~/server/utils/organization-events'

export { EDITABLE_MEDIA_PLACEMENT_OWNERS, MEDIA_CATEGORIES, WRITABLE_MEDIA_CATEGORIES, isMediaCategory } from '~/shared/media-placement-contract'
export type { MediaCategory } from '~/shared/media-placement-contract'
export type MediaPlacementItem = StoredMediaPlacementItem

export interface MediaPlacementKey {
  owner_type: EditableMediaPlacementOwnerType
  owner_id: string
  slot: string
}

interface PlacementAuthInput {
  organizationId: string
  /** The reader's language for a refusal; callers without a reader are English. */
  locale?: string
  env: CloudflareEnv
  // Optional: the internal seeding paths have no caller to authorize. When it
  // is present it is a resolved principal, never loose role/organization fields.
  principal?: MemberAccessPrincipal
  placement: MediaPlacementKey
}

export function parseMediaPlacementKey(value: unknown): MediaPlacementKey {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'placement must be an object' })
  }
  const record = value as Record<string, unknown>
  const ownerType = typeof record.owner_type === 'string' ? record.owner_type.trim() : ''
  const ownerId = typeof record.owner_id === 'string' ? record.owner_id.trim() : ''
  const slot = typeof record.slot === 'string' ? record.slot.trim() : ''
  if (!isEditableMediaPlacementOwnerType(ownerType)) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'placement.owner_type is invalid' })
  }
  if (!ownerId) throw new HTTPError({ statusCode: 400, statusMessage: 'placement.owner_id is required' })
  if (!slot) throw new HTTPError({ statusCode: 400, statusMessage: 'placement.slot is required' })
  if (!isEditableMediaPlacement({ owner_type: ownerType, slot })) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'placement owner_type and slot are not supported' })
  }
  return { owner_type: ownerType, owner_id: ownerId, slot }
}

function allowedKindsFor(placement: MediaPlacementKey): Array<'image' | 'video' | 'file'> {
  // A document slot holds a PDF: a firm's compliance document, or the agreement a listing's guests sign.
  return (placement.owner_type === 'organization' && placement.slot === 'compliance_document') || (placement.owner_type === 'product' && placement.slot === 'agreement') ? ['file'] : ['image', 'video']
}

/**
 * A short post's cover and gallery are its content: changing them is refused
 * while a publication of it is in flight, advances the post's revision and
 * makes it the tenant's own, in the same batch as the placement change.
 */
async function postMediaQueries(db: DbClient, input: PlacementAuthInput): Promise<BatchQuery[]> {
  return await postMediaMutationQueries(db, { organizationId: input.organizationId, ownerType: input.placement.owner_type, ownerId: input.placement.owner_id, slot: input.placement.slot, locale: input.locale ?? 'en' })
}

async function authorizePlacementWrite(db: DbClient, input: PlacementAuthInput, adding = false): Promise<string | null> {
  const locationId = await requirePlacementOwner(db, input)
  if (input.placement.owner_type === 'content_document' || input.placement.owner_type === 'content_block') {
    const document = await queryFirst<{ kind: string; product_id: string | null; root_id: string | null } & (
      { block_type?: never } |
      { block_type: TenantPageBlockType; path: string | null; recipe: string | null; theme_id: string | null }
    )>(db,
      input.placement.owner_type === 'content_document'
        ? `SELECT d.kind, root.product_id, CASE WHEN d.row_role = 'representation' THEN d.root_id END AS root_id
           FROM content_documents d JOIN content_documents root ON root.id = COALESCE(d.root_id, d.id)
           WHERE d.id = ? AND d.organization_id = ?`
        : `SELECT d.kind, NULL AS product_id, NULL AS root_id, b.type AS block_type, root.path,
                  json_extract(root.metadata_json, '$.recipe') AS recipe, o.theme_id
           FROM content_blocks b JOIN content_documents d ON d.id = b.document_id
           JOIN content_documents root ON root.id = COALESCE(d.root_id, d.id) AND root.organization_id = d.organization_id
           JOIN organization o ON o.id = d.organization_id
           WHERE b.id = ? AND d.organization_id = ?`,
      [input.placement.owner_id, input.organizationId])
    if (document?.kind === 'qa') throw new HTTPError({ statusCode: 403, statusMessage: 'Q&A is read-only' })
    // A block takes the pictures its own fields declare; a picture in any other slot is one its page never draws.
    if (adding && document?.block_type) {
      const slots = blockMediaSlots(document.block_type, {
        platform: document.kind === 'page' && isPlatformSite({ themeId: document.theme_id }),
        path: document.path, recipe: document.recipe,
      })
      if (!slots.accepts(input.placement.slot)) {
        throw new HTTPError({ statusCode: 409, message: `A ${document.block_type} block has no "${input.placement.slot}" picture. Its pictures go in: ${slots.names.join(', ') || 'none'}.`, data: { code: 'BLOCK_SLOT_UNDECLARED', field: 'slot', slots: slots.names } })
      }
    }
    // A translation shows its source's cover (content/cover.ts).
    if (adding && document?.root_id && input.placement.slot === 'cover') {
      throw new HTTPError({ statusCode: 409, message: `A translation shows its source's cover. Set the cover on ${document.root_id}.`, data: { code: 'TRANSLATION_COVER_IS_THE_SOURCE', field: 'owner_id', root_id: document.root_id } })
    }
    // An article's pictures are its cover and its blocks; nothing reads a gallery on the article itself.
    if (adding && input.placement.owner_type === 'content_document' && document?.kind === 'article' && input.placement.slot === 'gallery') {
      throw new HTTPError({ statusCode: 409, message: 'An article has no gallery of its own. Set its cover with cover_asset_id on update_blog_post, and put other pictures in image or gallery blocks.', data: { code: 'ARTICLE_GALLERY_IS_A_BLOCK', field: 'slot' } })
    }
    // An offering's page shows the offering's own photos: one owner, the product's image and gallery.
    if (document?.product_id && (input.placement.slot === 'cover' || input.placement.slot === 'gallery')) {
      throw new HTTPError({ statusCode: 409, statusMessage: 'This page shows its offering’s photos. Set them on the offering as its image and gallery.', data: { code: 'OFFERING_PAGE_PHOTOS', field: 'slot', product_id: document.product_id } })
    }
  }
  if (input.principal) {
    // The principal carries its own organization and site, and the write targets
    // the ones on `input`. They are the same at every call site today, and this
    // is what keeps it that way: authorizing one scope while writing to another
    // is the whole failure this check exists to prevent.
    if (input.principal.organizationId !== input.organizationId) {
      throw new HTTPError({ statusCode: 403, statusMessage: 'Access denied' })
    }
    await assertResourceAccess(db, { ...input.principal, resourceLocationId: locationId })
  }
  return locationId
}

// The saved state of one owner+slot's media after a write: callers show this
// list rather than what they sent.
async function canonicalPlacementState(db: DbClient, input: {
  organizationId: string
  placement: MediaPlacementKey
}) {
  const items = (await getMediaPlacements(db, {
    organizationId: input.organizationId,
    ownerType: input.placement.owner_type,
    ownerIds: [input.placement.owner_id],
    slot: input.placement.slot,
  })).get(input.placement.owner_id) ?? []
  return {
    entity: input.placement.owner_type,
    id: input.placement.owner_id,
    placement: input.placement,
    asset_ids: items.map(item => item.asset_id),
    media: items,
    cleared: items.length === 0,
  }
}

// The one write for a placement: the slot's whole ordered list, as Shopify
// writes a section setting. A one-picture slot takes a list of one, or none
// to clear it; a gallery takes its pictures in their order. The response is
// the saved list, which the caller shows rather than what it sent.
export async function setMediaPlacements(db: DbClient, input: {
  organizationId: string
  env: CloudflareEnv
  // Optional: the internal seeding paths have no caller to authorize. When it
  // is present it is a resolved principal, never loose role/organization fields.
  principal?: MemberAccessPrincipal
  placement: MediaPlacementKey
  assetIds: string[]
  imageOnly?: true
  /** A logo placement's shape and focal point. */
  presentation?: LogoPresentation | null
  /** Adds the one asset after a gallery's last picture in the write itself, so uploads made at once each keep theirs. */
  append?: true
  /** The reader's language for a refusal; callers without a reader are English. */
  locale?: string
}) {
  const assetIds = [...new Set(input.assetIds)]
  if (input.append && (assetIds.length !== 1 || isSingleMediaPlacement(input.placement))) throw new Error('Appending adds one asset to a gallery')
  if (assetIds.length > 1 && isSingleMediaPlacement(input.placement)) {
    throw new HTTPError({ statusCode: 400, statusMessage: `The ${input.placement.slot} slot holds one picture`, data: { code: 'SINGLE_MEDIA_SLOT', field: 'asset_ids' } })
  }
  if (assetIds.length > MAX_ORDERED_MEDIA_ASSETS) {
    throw new HTTPError({ statusCode: 422, statusMessage: `A placement holds at most ${MAX_ORDERED_MEDIA_ASSETS} assets`, data: { code: 'PHOTO_LIMIT', field: 'asset_ids' } })
  }
  const locationId = await authorizePlacementWrite(db, input, assetIds.length > 0)
  const media = await hydrateMediaAssetRefs(db, {
    organizationId: input.organizationId,
    refs: assetIds.map(asset_id => ({ asset_id })),
    allowedKinds: input.imageOnly ? allowedKindsFor(input.placement).filter(kind => kind === 'image') : allowedKindsFor(input.placement),
    fieldName: 'asset_ids',
  })
  const current = await canonicalPlacementState(db, input)
  const presentation = input.presentation ?? null
  if (input.append && !current.asset_ids.includes(assetIds[0]!) && current.asset_ids.length >= MAX_ORDERED_MEDIA_ASSETS) {
    throw new HTTPError({ statusCode: 422, statusMessage: `A placement holds at most ${MAX_ORDERED_MEDIA_ASSETS} assets`, data: { code: 'PHOTO_LIMIT', field: 'asset_ids' } })
  }
  const after = input.append ? [...current.asset_ids.filter(id => id !== assetIds[0]), assetIds[0]!] : media.map(item => item.asset_id)
  if (input.append ? current.asset_ids.includes(assetIds[0]!) : current.asset_ids.length === media.length
    && current.asset_ids.every((id, index) => id === media[index]?.asset_id)
    && JSON.stringify(current.media[0]?.presentation ?? null) === JSON.stringify(presentation)) {
    await refreshSocialCardForPlacement(db, input)
    return current
  }
  const postQueries = await postMediaQueries(db, input)
  await executeBatch(db, [
    ...postQueries,
    ...input.append
      ? [buildMediaPlacementInsertQuery({ organizationId: input.organizationId, ownerType: input.placement.owner_type, ownerId: input.placement.owner_id, slot: input.placement.slot, assetId: assetIds[0]!, sortOrder: 'end' })]
      : buildMediaPlacementReplacementQueries({ organizationId: input.organizationId, placement: input.placement, media: media.map(item => ({ ...item, presentation: input.presentation })) }),
    organizationEventQuery({ organizationId: input.organizationId, locationId, actorId: input.principal?.userId,
      eventType: 'media.placement_changed', entityType: input.placement.owner_type, entityId: input.placement.owner_id,
      metadata: { operation: input.append ? 'append' : 'set', slot: input.placement.slot, changed_fields: [`media.${input.placement.slot}`] },
      afterState: { asset_ids: after, presentation } }),
    ...(input.placement.owner_type === 'product' && ['image', 'gallery'].includes(input.placement.slot) ? [pruneStayPhotoRoomMembershipsQuery(input.organizationId, input.placement.owner_id), ...stayAccessibilityEvidenceGuardQueries(input.organizationId, { productId: input.placement.owner_id })] : []),
    publicResourceCacheInvalidationQuery(input.organizationId, 'media-placement'),
  ]).catch((error: unknown) => { throw stayAccessibilityEvidenceWriteError(error) })
  await refreshSocialCardForPlacement(db, input)
  return canonicalPlacementState(db, input)
}

export async function getMediaPlacements(db: DbClient, input: {
  organizationId: string
  ownerType: MediaPlacementOwnerType
  ownerIds: string[]
  slot?: string
}): Promise<Map<string, MediaPlacementItem[]>> {
  return await readMediaPlacements(db, input)
}

async function refreshSocialCardForPlacement(db: DbClient, input: {
  env: CloudflareEnv
  placement: MediaPlacementKey
  principal?: MemberAccessPrincipal
}) {
  // The placement write has committed, and the card is derived from it. A card
  // that did not regenerate is the wrong image on every share of that page, which
  // is not something the console should be the only one to know.
  const owners = await socialCardRefreshOwnersForPlacement(db, input.placement)
  for (const owner of owners) await refreshSocialCard({ db, env: input.env, owner, actorId: input.principal?.userId })
}

export async function readProductPhotos(db: DbClient, input: { organizationId: string; productIds: string[] }): Promise<Map<string, MediaPlacementItem[]>> {
  const placements = await getMediaPlacements(db, { organizationId: input.organizationId, ownerType: 'product', ownerIds: input.productIds })
  return productPhotosFromPlacements(placements)
}

export function productPhotosFromPlacements(placements: Map<string, MediaPlacementItem[]>): Map<string, MediaPlacementItem[]> {
  return new Map([...placements].map(([productId, items]) => [productId, uniqueMediaAssets([
    ...items.filter(item => item.slot === 'image'),
    ...items.filter(item => item.slot === 'gallery'),
  ])]))
}

export function prepareStayHomeAccessibility(organizationId: string | { sql: string }, ids: BatchQuery) {
  const organization = typeof organizationId === 'string' ? '?' : organizationId.sql
  const organizationParams = typeof organizationId === 'string' ? [organizationId] : []
  // Evidence needs an answer: a business with none reads nothing, before the homes are listed.
  const answered = `SELECT * FROM (${ids.query}) WHERE EXISTS (SELECT 1 FROM product_stay_accessibility answered WHERE answered.organization_id = ${organization})`
  const params = [...organizationParams, ...ids.params ?? [], ...organizationParams]
  const queries = [{
    query: `SELECT product_id, feature_code, available FROM product_stay_accessibility WHERE organization_id = ${organization} AND product_id IN (${answered})`, params,
  }, {
    query: `SELECT e.owner_id AS product_id, e.slot AS feature_code, e.asset_id,
      EXISTS (SELECT 1 FROM media_assets ma WHERE ma.organization_id = e.organization_id AND ma.id = e.asset_id
        AND ma.status = 'active' AND ma.kind = 'image' AND ma.generation_key IS NULL AND length(trim(ma.public_url)) > 0 AND mp.id IS NOT NULL) AS valid
      FROM media_placements e LEFT JOIN media_placements mp
        ON mp.organization_id = e.organization_id AND mp.owner_type = 'product' AND mp.owner_id = e.owner_id
        AND mp.asset_id = e.asset_id AND mp.slot IN ('image', 'gallery') AND mp.status = 'active'
      WHERE e.organization_id = ${organization} AND e.owner_type = 'stay_home_accessibility' AND e.owner_id IN (${answered})
      ORDER BY CASE mp.slot WHEN 'image' THEN 0 ELSE 1 END, mp.sort_order, e.asset_id`, params,
  }]
  return { queries, read }

  function read([saved, evidence]: D1Result[], productIds: string[]) {
    const features = Object.keys(stayHomeAccessibilityDefinitions()).filter(isStayHomeAccessibilityFeature)
    const answers = new Map<string, StayHomeAccessibility[]>(productIds.map(id => [id, features.map(feature => ({ feature, available: null, photo_ids: [] }))]))
    for (const row of saved!.results as Array<{ product_id: string; feature_code: unknown; available: number }>) {
      const answer = answers.get(row.product_id)?.find(entry => entry.feature === row.feature_code)
      if (!answer || !isStayHomeAccessibilityFeature(row.feature_code) || (row.available !== 0 && row.available !== 1)) throw new TypeError(`Home ${row.product_id} has invalid accessibility information`)
      answer.available = row.available === 1
    }
    for (const row of evidence!.results as Array<{ product_id: string; feature_code: unknown; asset_id: string; valid: number }>) {
      const answer = answers.get(row.product_id)?.find(entry => entry.feature === row.feature_code)
      if (!answer || row.valid !== 1) throw new TypeError(`Home ${row.product_id} has invalid accessibility photo evidence`)
      if (!answer.photo_ids.includes(row.asset_id)) answer.photo_ids.push(row.asset_id)
    }
    for (const [productId, features] of answers) {
      if (!features.every(isStayHomeAccessibility)) throw new TypeError(`Home ${productId} has incomplete accessibility photo evidence`)
    }
    return answers
  }
}

export function prepareStayPhotoRooms(organizationId: string | { sql: string }, ids: BatchQuery) {
  const organization = typeof organizationId === 'string' ? '?' : organizationId.sql
  const organizationParams = typeof organizationId === 'string' ? [organizationId] : []
  // Every read here is of a room: a business with none reads nothing, before the homes are listed.
  const roomed = `SELECT * FROM (${ids.query}) WHERE EXISTS (SELECT 1 FROM product_stay_photo_rooms roomed WHERE roomed.organization_id = ${organization})`
  const params = [...organizationParams, ...ids.params ?? [], ...organizationParams]
  const queries = [
    { query: `SELECT id, product_id, type, details_version, sleeping_arrangements, private_attached_bathroom FROM product_stay_photo_rooms
        WHERE organization_id = ${organization} AND product_id IN (${roomed}) ORDER BY type, sort_order, id`, params },
    { query: `SELECT r.product_id, r.id AS room_id, room_photo.asset_id
        FROM product_stay_photo_rooms r JOIN media_placements room_photo
          ON room_photo.organization_id = r.organization_id AND room_photo.owner_type = 'stay_photo_room' AND room_photo.owner_id = r.id
        JOIN media_placements mp ON mp.organization_id = r.organization_id AND mp.owner_type = 'product'
          AND mp.owner_id = r.product_id AND mp.asset_id = room_photo.asset_id AND mp.slot IN ('image', 'gallery') AND mp.status = 'active'
        JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.status = 'active'
        WHERE r.organization_id = ${organization} AND r.product_id IN (${roomed}) AND room_photo.status = 'active'
        ORDER BY CASE mp.slot WHEN 'image' THEN 0 ELSE 1 END, mp.sort_order, mp.asset_id`, params },
    { query: `SELECT a.room_id, a.amenity_code,
        EXISTS (SELECT 1 FROM json_each(c.amenities) WHERE value ->> '$.code' = a.amenity_code AND value ->> '$.available' = 1) AS on_listing
        FROM product_stay_photo_room_amenities a JOIN product_stay_configs c ON c.organization_id = a.organization_id AND c.product_id = a.product_id
        WHERE a.organization_id = ${organization} AND a.product_id IN (${roomed})`, params },
    { query: `SELECT room_id, feature_code, available FROM product_stay_room_accessibility
        WHERE organization_id = ${organization} AND product_id IN (${roomed})`, params },
    { query: `SELECT r.id AS room_id, e.slot AS feature_code, e.asset_id,
        EXISTS (SELECT 1 FROM media_assets ma WHERE ma.organization_id = e.organization_id AND ma.id = e.asset_id
          AND ma.status = 'active' AND ma.kind = 'image' AND ma.generation_key IS NULL AND length(trim(ma.public_url)) > 0 AND mp.id IS NOT NULL) AS valid
        FROM product_stay_photo_rooms r JOIN media_placements e
          ON e.organization_id = r.organization_id AND e.owner_type = 'stay_room_accessibility' AND e.owner_id = r.id
        LEFT JOIN media_placements mp
          ON mp.organization_id = r.organization_id AND mp.owner_type = 'product' AND mp.owner_id = r.product_id
          AND mp.asset_id = e.asset_id AND mp.slot IN ('image', 'gallery') AND mp.status = 'active'
        WHERE r.organization_id = ${organization} AND r.product_id IN (${roomed})
        ORDER BY CASE mp.slot WHEN 'image' THEN 0 ELSE 1 END, mp.sort_order, e.asset_id`, params },
  ]
  return { queries, read }

  function read([savedRooms, memberships, amenities, accessibility, evidence]: D1Result[], productIds: string[]) {
    const rooms = new Map<string, StayPhotoRoom[]>(productIds.map(id => [id, []]))
    const byId = new Map<string, StayPhotoRoom>()
    for (const row of savedRooms!.results as Array<{ id: string; product_id: string; type: unknown; details_version: number; sleeping_arrangements: string | null; private_attached_bathroom: number | null }>) {
      const room = {
        id: row.id, type: row.type, photo_ids: [], amenities: [], details_version: row.details_version,
        accessibility: stayRoomAccessibilityFeatures(row.type).map(feature => ({ feature, available: null, photo_ids: [] })),
        sleeping_arrangements: parseStaySleepingArrangements(row.sleeping_arrangements === null ? null : JSON.parse(row.sleeping_arrangements)),
        private_attached_bathroom: row.private_attached_bathroom === 1 ? true : row.private_attached_bathroom === 0 ? false : row.private_attached_bathroom,
      }
      if (!isStayPhotoRoom(room)) throw new TypeError(`Photo room ${row.id} has invalid saved room details`)
      rooms.get(row.product_id)!.push(room)
      byId.set(row.id, room)
    }
    for (const row of memberships!.results as Array<{ room_id: string; asset_id: string }>) {
      const room = byId.get(row.room_id)
      if (!room) throw new TypeError(`Photo membership has no room ${row.room_id}`)
      if (!room.photo_ids.includes(row.asset_id)) room.photo_ids.push(row.asset_id)
    }
    for (const row of amenities!.results as Array<{ room_id: string; amenity_code: unknown; on_listing: number }>) {
      const room = byId.get(row.room_id)
      if (!room || !isStayAmenity(row.amenity_code) || row.on_listing !== 1) throw new TypeError(`Room amenity has no canonical listing fact for room ${row.room_id}`)
      room.amenities.push(row.amenity_code)
    }
    const amenityOrder = stayCodes(stayAmenities())
    for (const room of byId.values()) room.amenities = amenityOrder.filter(code => room.amenities.includes(code))
    for (const row of accessibility!.results as Array<{ room_id: string; feature_code: unknown; available: number }>) {
      const answer = byId.get(row.room_id)?.accessibility.find(entry => entry.feature === row.feature_code)
      if (!answer || !isStayRoomAccessibilityFeature(row.feature_code) || (row.available !== 0 && row.available !== 1)) throw new TypeError(`Room ${row.room_id} has invalid accessibility information`)
      answer.available = row.available === 1
    }
    for (const row of evidence!.results as Array<{ room_id: string; feature_code: unknown; asset_id: string; valid: number }>) {
      const answer = byId.get(row.room_id)?.accessibility.find(entry => entry.feature === row.feature_code)
      if (!answer || row.valid !== 1) throw new TypeError(`Room ${row.room_id} has invalid accessibility photo evidence`)
      if (!answer.photo_ids.includes(row.asset_id)) answer.photo_ids.push(row.asset_id)
    }
    for (const room of byId.values()) {
      const roomId = room.id
      if (!isStayPhotoRoom(room)) throw new TypeError(`Room ${roomId} has incomplete accessibility photo evidence`)
    }
    return rooms
  }
}

/** Both inventory totals and room allocations run this after their proposed writes. */
export function stayBedAllocationGuardQuery(organizationId: string, productId: string): BatchQuery {
  const allocated = `(SELECT COALESCE(SUM(json_extract(bed.value, '$.count')), 0)
    FROM product_stay_photo_rooms room, json_each(room.sleeping_arrangements) bed
    WHERE room.organization_id = product_stay_configs.organization_id AND room.product_id = product_stay_configs.product_id)`
  return {
    query: `UPDATE product_stay_configs SET updated_at = NULL WHERE organization_id = ? AND product_id = ?
      AND ${allocated} > 0 AND (beds IS NULL OR beds < ${allocated})`,
    params: [organizationId, productId],
  }
}

/** The quota guard deliberately fails the existing required home timestamp. */
export function isStayBedAllocationConflict(error: unknown): boolean {
  return /NOT NULL constraint failed: product_stay_configs\.updated_at/.test(error instanceof Error ? error.message : String(error))
}

/**
 * Write a product's photos as one ordered list: the first becomes its `image`
 * and the rest its `gallery`, in one batch. `from` is the list the caller read
 * and changed; when the product's photos are no longer that list, or change
 * before the batch commits, the write is refused with PHOTOS_CHANGED.
 */
export async function prepareArrangeProductPhotos(db: DbClient, input: {
  organizationId: string
  env: CloudflareEnv
  principal: MemberAccessPrincipal
  productId: string
  from: readonly string[]
  to: readonly string[]
  roomAssignment?: { assetId: string; roomId: string }
}) {
  if (input.roomAssignment && !input.to.includes(input.roomAssignment.assetId)) {
    throw new HTTPError({ statusCode: 422, statusMessage: 'A room photo must be in the saved Product photos' })
  }
  const cover: MediaPlacementKey = { owner_type: 'product', owner_id: input.productId, slot: 'image' }
  const gallery: MediaPlacementKey = { ...cover, slot: 'gallery' }
  await authorizePlacementWrite(db, { ...input, placement: cover })
  if (input.to.length > MAX_ORDERED_MEDIA_ASSETS) {
    throw new HTTPError({ statusCode: 422, statusMessage: `A product holds at most ${MAX_ORDERED_MEDIA_ASSETS} photos`, data: { code: 'PHOTO_LIMIT', field: 'photos' } })
  }
  const placements = ((await getMediaPlacements(db, { organizationId: input.organizationId, ownerType: 'product', ownerIds: [input.productId] })).get(input.productId) ?? [])
    .filter(item => item.slot === 'image' || item.slot === 'gallery')
  const current = uniqueMediaAssets([
    ...placements.filter(item => item.slot === 'image'),
    ...placements.filter(item => item.slot === 'gallery'),
  ])
  const changed = () => new HTTPError({ statusCode: 409, statusMessage: 'The photos changed while saving; reload them and try again', data: { code: 'PHOTOS_CHANGED', field: 'photos' } })
  if (current.length !== input.from.length || current.some((item, index) => item.asset_id !== input.from[index])) throw changed()
  const media = await hydrateMediaAssetRefs(db, {
    organizationId: input.organizationId,
    refs: input.to.map(asset_id => ({ asset_id })),
    allowedKinds: allowedKindsFor(cover),
    fieldName: 'photos',
  })
  // The batch fails on the sort-order check unless the photos are still the
  // rows read above, slot for slot and position for position; an asset
  // deleted meanwhile fails its foreign key. Either is a change since the read.
  const expected = d1JsonStringSet(placements.map(item => `${item.slot}:${item.sort_order}:${item.asset_id}`))
  // Every active placement of an active asset, including reuse across slots.
  const placed = `SELECT mp.slot || ':' || mp.sort_order || ':' || mp.asset_id AS entry FROM media_placements mp
    JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id AND ma.status = 'active'
    WHERE mp.organization_id = ? AND mp.owner_type = 'product' AND mp.owner_id = ? AND mp.slot IN ('image', 'gallery') AND mp.status = 'active'`
  const now = new Date().toISOString()
  // The same visible order can still need a cover restored or duplicate slots
  // normalized. Only an identical slot, position and asset arrangement is a no-op.
  const intendedPlacements = new Set(input.to.map((assetId, index) => `${index ? 'gallery' : 'image'}:${index ? index - 1 : 0}:${assetId}`))
  const photosChanged = placements.length !== intendedPlacements.size
    || placements.some(item => !intendedPlacements.has(`${item.slot}:${item.sort_order}:${item.asset_id}`))
  const queries: BatchQuery[] = [
      {
        query: `INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id, sort_order, status, created_at, updated_at)
          SELECT ?, ?, 'product', ?, 'gallery', ?, -1, 'active', ?, ?
           WHERE EXISTS (${placed} EXCEPT SELECT value FROM json_each(?))
              OR EXISTS (SELECT value FROM json_each(?) EXCEPT ${placed})`,
        params: [
          crypto.randomUUID(), input.organizationId, input.productId, '__photos_guard__', now, now,
          input.organizationId, input.productId, expected,
          expected, input.organizationId, input.productId,
        ],
      },
      ...(photosChanged ? [
        ...buildMediaPlacementReplacementQueries({ organizationId: input.organizationId, placement: cover, media: media.slice(0, 1), now }),
        ...buildMediaPlacementReplacementQueries({ organizationId: input.organizationId, placement: gallery, media: media.slice(1), now }),
        organizationEventQuery({ organizationId: input.organizationId, actorId: input.principal.userId,
          eventType: 'media.placement_changed', entityType: 'product', entityId: input.productId,
          metadata: { operation: 'arrange', slots: ['image', 'gallery'], changed_fields: ['media.image', 'media.gallery'] }, afterState: { asset_ids: [...input.to] } }),
      ] : []),
      ...(input.roomAssignment ? [addStayPhotoRoomPlacementsQuery(input.organizationId, input.productId, input.roomAssignment.roomId, [input.roomAssignment.assetId])] : []),
      pruneStayPhotoRoomMembershipsQuery(input.organizationId, input.productId),
      ...stayAccessibilityEvidenceGuardQueries(input.organizationId, { productId: input.productId }),
      publicResourceCacheInvalidationQuery(input.organizationId, 'product-photos-arrange'),
  ]
  return {
    queries,
    async complete() { await refreshSocialCardForPlacement(db, { env: input.env, placement: cover, principal: input.principal }) },
    writeError(error: unknown): unknown {
      const evidenceError = stayAccessibilityEvidenceWriteError(error)
      if (evidenceError !== error) return evidenceError
      return /CHECK constraint failed|FOREIGN KEY constraint failed|NOT NULL constraint failed: media_placements\.asset_id/i.test(error instanceof Error ? error.message : String(error)) ? changed() : error
    },
  }
}

export async function arrangeProductPhotos(db: DbClient, input: Parameters<typeof prepareArrangeProductPhotos>[1]): Promise<void> {
  const plan = await prepareArrangeProductPhotos(db, input)
  await executeBatch(db, plan.queries, { operation: 'Arrange product photos' }).catch((error: unknown) => { throw plan.writeError(error) })
  await plan.complete()
}

/**
 * Write a location's gallery as one ordered list in one batch. `from` is the
 * list the caller read; when the gallery is no longer that list the write is
 * refused with PHOTOS_CHANGED.
 */
export async function arrangeLocationPhotos(db: DbClient, input: {
  organizationId: string
  env: CloudflareEnv
  principal: MemberAccessPrincipal
  locationId: string
  from: readonly string[]
  to: readonly string[]
}): Promise<void> {
  const gallery: MediaPlacementKey = { owner_type: 'business_location', owner_id: input.locationId, slot: 'gallery' }
  await authorizePlacementWrite(db, { ...input, placement: gallery })
  if (input.to.length > MAX_ORDERED_MEDIA_ASSETS) {
    throw new HTTPError({ statusCode: 422, statusMessage: `A location holds at most ${MAX_ORDERED_MEDIA_ASSETS} photos`, data: { code: 'PHOTO_LIMIT', field: 'photos' } })
  }
  const current = (await canonicalPlacementState(db, { organizationId: input.organizationId, placement: gallery })).asset_ids
  if (current.length !== input.from.length || current.some((id, index) => id !== input.from[index])) {
    throw new HTTPError({ statusCode: 409, statusMessage: 'The photos changed while saving; reload them and try again', data: { code: 'PHOTOS_CHANGED', field: 'photos' } })
  }
  const media = await hydrateMediaAssetRefs(db, {
    organizationId: input.organizationId,
    refs: input.to.map(asset_id => ({ asset_id })),
    allowedKinds: allowedKindsFor(gallery),
    fieldName: 'photos',
  })
  await executeBatch(db, [
    ...buildMediaPlacementReplacementQueries({ organizationId: input.organizationId, placement: gallery, media, now: new Date().toISOString() }),
    organizationEventQuery({ organizationId: input.organizationId, actorId: input.principal.userId, eventType: 'media.placement_changed', entityType: 'business_location', entityId: input.locationId,
      metadata: { operation: 'arrange', slot: 'gallery', changed_fields: ['media.gallery'] }, afterState: { asset_ids: [...input.to] } }),
    publicResourceCacheInvalidationQuery(input.organizationId, 'location-photos-arrange'),
  ], { operation: 'Arrange location photos' })
  await refreshSocialCardForPlacement(db, { env: input.env, placement: gallery, principal: input.principal })
}

async function requirePlacementOwner(db: DbClient, input: {
  organizationId: string
  placement: MediaPlacementKey
}): Promise<string | null> {
  const owner = mediaPlacementOwnerQuery({ ...input, ownerType: input.placement.owner_type, ownerId: input.placement.owner_id })
  const row = await queryFirst<{ location_id: string | null }>(db, owner.query, owner.params)
  if (row) return row.location_id
  throw new HTTPError({ statusCode: 404, statusMessage: 'Media placement owner not found' })
}

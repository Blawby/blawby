import { HTTPError } from 'nitro';
import { deleteImage } from './cloudflare-images'
import { deleteFromR2 } from './cloudflare-r2'
import { executeBatch, queryAll, queryFirst, selectedColumnNames, type BatchQuery, type DbClient } from '~/server/db'
import { publicResourceCacheInvalidationQuery } from '~/server/utils/public-resource-cache'
import { d1JsonStringSet } from '~/server/db/d1-limits'
import { organizationEventQuery } from '~/server/utils/organization-events'
import {
  isSingleMediaPlacement,
  isSupportedMediaPlacement,
  isMediaPlacementOwnerType,
  LOGO_SLOTS,
  parseLogoPresentation,
  MAX_ORDERED_MEDIA_ASSETS,
  privateMediaPlacementSql,
  type LogoPresentation,
  type MediaCategory,
  type MediaPlacementOwnerType,
} from '~/shared/media-placement-contract'

export { isSingleMediaPlacement, isSupportedMediaPlacement, MAX_ORDERED_MEDIA_ASSETS } from '~/shared/media-placement-contract'

type SqlBindValue = string | number | boolean | null
type MediaProviderEnv = Parameters<typeof deleteImage>[0]

interface MediaStorageReferenceState {
  r2ReferencedElsewhere: boolean
  cloudflareImageReferencedElsewhere: boolean
}

export interface MediaAsset {
  id: string
  organization_id: string
  kind: 'image' | 'video' | 'file'
  provider: 'cloudflare_images' | 'cloudflare_r2' | 'static'
  source: 'uploaded' | 'generated' | 'external'
  generation_key: string | null
  cloudflare_image_id: string | null
  r2_key: string | null
  public_url: string | null
  thumbnail_url: string | null
  mime_type: string | null
  file_name: string | null
  file_size: number | null
  width: number | null
  height: number | null
  duration: number | null
  alt_text: string | null
  category: MediaCategory | null
  status: 'pending' | 'active' | 'deleted' | 'failed'
  placement_updated_at?: string | null
  created_by_user_id: string | null
  created_at: string
  updated_at: string
}

interface ResolvedMediaAssetBase {
  asset_id: string
  public_url: string
  mime_type: string | null
  width: number | null
  height: number | null
  duration: number | null
  alt_text: string | null
  provider: string
  status: 'active'
}

export type ResolvedMediaAsset = ResolvedMediaAssetBase & (
  | { kind: 'image'; thumbnail_url: string | null }
  | { kind: 'video'; thumbnail_url: string }
  | { kind: 'file'; thumbnail_url: null }
)

// `file_name` rides along because it is what names an asset that has no alt
// text. A surface holding a placement can label it exactly as the media
// endpoint would, instead of asking for the same asset again to learn its name.
export type StoredMediaPlacementItem = ResolvedMediaAsset & Pick<MediaAsset, 'source' | 'generation_key' | 'updated_at' | 'file_name'> & {
  placement_id: string
  owner_type: MediaPlacementOwnerType
  owner_id: string
  slot: string
  sort_order: number
  presentation: LogoPresentation | null
}

export interface MediaAssetRefInput {
  asset_id: string
}

export type CreateInput = Pick<MediaAsset, 'id' | 'organization_id' | 'organization_id' | 'kind' | 'provider' | 'source'> &
  Partial<Omit<MediaAsset, 'id' | 'organization_id' | 'organization_id' | 'kind' | 'provider' | 'source' | 'created_at' | 'updated_at'>>

export interface MediaPlacementInsertInput {
  id?: string
  organizationId: string
  ownerType: string
  ownerId: string
  slot: string
  assetId: string
  /** A position, or 'end': after the slot's last picture, worked out in the write itself. */
  sortOrder: number | 'end'
  status?: 'pending' | 'active' | 'rejected'
  /** A logo placement's shape and focal point; only logo slots carry one. */
  presentation?: LogoPresentation | null
  createdAt?: string
  updatedAt?: string
}

const OWNER_TABLES = {
  organization: 'organization', business_location: 'business_locations', product: 'products',
  collection: 'collections',
  content_document: 'content_documents', review: 'reviews',
  review_request: 'review_requests',
  content_block: 'content_blocks',
  message: 'messages',
  stay_photo_room: 'product_stay_photo_rooms', stay_room_accessibility: 'product_stay_photo_rooms', stay_home_accessibility: 'products',
} as const satisfies Record<MediaPlacementOwnerType, string>

export function mediaPlacementOwnerQuery(input: {
  ownerType: string; ownerId: string; organizationId: string
}): BatchQuery {
  if (!isMediaPlacementOwnerType(input.ownerType)) throw new HTTPError({ statusCode: 400, statusMessage: 'Unsupported media owner' })
  const params = [input.ownerId, input.organizationId]
  if (input.ownerType === 'content_block') return {
    query: `SELECT root.location_id FROM content_blocks cb JOIN content_documents owner ON owner.id = cb.document_id
      JOIN content_documents root ON root.id = COALESCE(owner.root_id, owner.id)
      WHERE cb.id = ? AND owner.organization_id = ?`, params,
  }
  if (input.ownerType === 'content_document') return {
    query: `SELECT root.location_id FROM content_documents owner
      JOIN content_documents root ON root.id = COALESCE(owner.root_id, owner.id)
      WHERE owner.id = ? AND owner.organization_id = ?`, params,
  }
  // A message is at the place of the conversation it was said in.
  if (input.ownerType === 'message') return {
    query: `SELECT c.location_id FROM messages m JOIN conversations c ON c.id = m.conversation_id AND c.organization_id = m.organization_id
      WHERE m.id = ? AND m.organization_id = ?`, params,
  }
  // Product ownership exists before its optional publication row. Draft homes
  // still own their photos. Product locations are a many relationship
  // (product_locations), so there is no single location to narrow authorization by.
  if (input.ownerType === 'product') return {
    query: `SELECT NULL AS location_id FROM products p
      WHERE p.id = ? AND p.organization_id = ?`, params,
  }
  const table = OWNER_TABLES[input.ownerType]
  const location = input.ownerType === 'business_location' ? 'id'
    : ['review', 'review_request', 'collection'].includes(input.ownerType) ? 'location_id' : 'NULL'
  return {
    query: `SELECT ${location} AS location_id FROM ${table} WHERE id = ? AND ${input.ownerType === 'organization' ? 'id' : 'organization_id'} = ?`, params,
  }
}

export function buildMediaPlacementInsertQuery(input: MediaPlacementInsertInput): BatchQuery {
  if (!isSupportedMediaPlacement({ owner_type: input.ownerType, slot: input.slot })) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'Media placement owner and slot are not supported' })
  }
  if (input.presentation && !(input.ownerType === 'organization' && (LOGO_SLOTS as readonly string[]).includes(input.slot))) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'Only the organization logo placements take a presentation' })
  }
  const createdAt = input.createdAt ?? new Date().toISOString()
  const owner = mediaPlacementOwnerQuery(input)
  const end = input.sortOrder === 'end'
  return {
    query: `INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id, sort_order, status, presentation_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, CASE WHEN EXISTS (${owner.query})
        AND EXISTS (SELECT 1 FROM media_assets WHERE id = ? AND organization_id = ? AND (status = 'active' OR (status = 'pending' AND ? = 'review_request' AND ? = 'pending')))
        THEN ? ELSE NULL END, ${end ? '(SELECT COALESCE(MAX(sort_order) + 1, 0) FROM media_placements WHERE organization_id = ? AND owner_type = ? AND owner_id = ? AND slot = ?)' : '?'}, ?, ?, ?, ?)`,
    params: [input.id ?? crypto.randomUUID(), input.organizationId, input.ownerType, input.ownerId, input.slot,
      ...owner.params!, input.assetId, input.organizationId, input.ownerType, input.status ?? 'active',
      input.assetId,
      ...end ? [input.organizationId, input.ownerType, input.ownerId, input.slot] : [input.sortOrder], input.status ?? 'active', input.presentation ? JSON.stringify(input.presentation) : null, createdAt, input.updatedAt ?? createdAt],
  }
}

// A slot's whole ordered list: delete it and insert the given array. Every
// placement write is this, in one batch with what it belongs to
// (setMediaPlacements, a document or block save, a product's photos).
export function buildMediaPlacementReplacementQueries(input: {
  organizationId: string
  placement: { owner_type: string; owner_id: string; slot: string }
  media: Array<{ asset_id: string; presentation?: LogoPresentation | null }>
  now?: string
}): BatchQuery[] {
  if (!isSupportedMediaPlacement(input.placement)) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'Media placement owner and slot are not supported' })
  }
  if (input.media.length > 1 && isSingleMediaPlacement(input.placement)) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'This media placement holds one asset' })
  }
  const now = input.now ?? new Date().toISOString()
  return [
    {
      query: 'DELETE FROM media_placements WHERE organization_id = ? AND owner_type = ? AND owner_id = ? AND slot = ?',
      params: [input.organizationId, input.placement.owner_type, input.placement.owner_id, input.placement.slot],
    },
    ...input.media.map((asset, sortOrder) => buildMediaPlacementInsertQuery({
      organizationId: input.organizationId,
      ownerType: input.placement.owner_type,
      ownerId: input.placement.owner_id,
      slot: input.placement.slot,
      assetId: asset.asset_id,
      sortOrder,
      presentation: asset.presentation,
      createdAt: now,
      updatedAt: now,
    })),
  ]
}

// media_placements.owner_id is polymorphic with no owner foreign key, so every
// path that deletes an owning row (a post, a Product, a review, ...) must
// explicitly clear its placements first or they orphan permanently. Route
// every such deletion through this builder instead of hand-writing the DELETE
// each time.
export function buildDeleteOwnerPlacementsQuery(input: {
  ownerType: string
  ownerId: string
  organizationId?: string
}): BatchQuery {
  const conditions = ['owner_type = ?']
  const params: string[] = [input.ownerType]
  if (input.organizationId) {
    conditions.push('organization_id = ?')
    params.push(input.organizationId)
  }
  
  conditions.push('owner_id = ?')
  params.push(input.ownerId)
  return {
    query: `DELETE FROM media_placements WHERE ${conditions.join(' AND ')}`,
    params,
  }
}

export function deleteProductMediaPlacementsQuery(organizationId: string, productIds: string[]): BatchQuery {
  const ids = d1JsonStringSet(productIds)
  return {
    query: `DELETE FROM media_placements WHERE organization_id = ? AND (
      (owner_type IN ('product', 'stay_home_accessibility') AND owner_id IN (SELECT value FROM json_each(?)))
      OR (owner_type IN ('stay_photo_room', 'stay_room_accessibility') AND owner_id IN (
        SELECT id FROM product_stay_photo_rooms WHERE organization_id = ? AND product_id IN (SELECT value FROM json_each(?))
      ))
    )`,
    params: [organizationId, ids, organizationId, ids],
  }
}

/** Run after a Product's complete photo mutation, never between slot replacements. */
export function pruneStayPhotoRoomMembershipsQuery(organizationId: string, productId: string): BatchQuery {
  return {
    query: `DELETE FROM media_placements AS room_photo
      WHERE room_photo.organization_id = ? AND room_photo.owner_type = 'stay_photo_room'
        AND room_photo.owner_id IN (SELECT id FROM product_stay_photo_rooms WHERE organization_id = ? AND product_id = ?)
        AND NOT EXISTS (
          SELECT 1 FROM media_placements mp JOIN media_assets ma
            ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id AND ma.status = 'active'
          WHERE mp.organization_id = room_photo.organization_id AND mp.owner_type = 'product' AND mp.owner_id = ?
            AND mp.asset_id = room_photo.asset_id AND mp.slot IN ('image', 'gallery') AND mp.status = 'active'
        )`,
    params: [organizationId, organizationId, productId, productId],
  }
}

export function addStayPhotoRoomPlacementsQuery(organizationId: string, productId: string, roomId: string, assetIds: string[]): BatchQuery {
  const now = new Date().toISOString()
  return {
    query: `INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id, sort_order, created_at, updated_at)
      SELECT json_extract(photo.value, '$.id'), ?, 'stay_photo_room', ?, 'photo', json_extract(photo.value, '$.asset'),
        CASE WHEN EXISTS (SELECT 1 FROM product_stay_photo_rooms WHERE organization_id = ? AND product_id = ? AND id = ?)
          AND NOT EXISTS (SELECT 1 FROM product_stay_photo_rooms r JOIN media_placements placed
            ON placed.organization_id = r.organization_id AND placed.owner_type = 'stay_photo_room' AND placed.owner_id = r.id
            WHERE r.organization_id = ? AND r.product_id = ? AND placed.asset_id = json_extract(photo.value, '$.asset'))
          THEN COALESCE((SELECT max(sort_order) + 1 FROM media_placements WHERE organization_id = ? AND owner_type = 'stay_photo_room' AND owner_id = ? AND slot = 'photo'), 0)
            + CAST(photo.key AS INTEGER)
          ELSE -1 END, ?, ? FROM json_each(?) photo`,
    params: [organizationId, roomId, organizationId, productId, roomId, organizationId, productId,
      organizationId, roomId, now, now, JSON.stringify(assetIds.map(asset => ({ asset, id: crypto.randomUUID() })))],
  }
}

/** Run after the complete proposed state, before any provider storage deletion. */
export function stayAccessibilityEvidenceGuardQueries(organizationId: string, scope: { productId: string } | { assetId: string }): BatchQuery[] {
  return ['product_stay_room_accessibility', 'product_stay_accessibility'].map(table => {
    const room = table === 'product_stay_room_accessibility'
    const ownerType = room ? 'stay_room_accessibility' : 'stay_home_accessibility'
    const ownerId = room ? 'a.room_id' : 'a.product_id'
    const evidence = `SELECT 1 FROM media_placements proof
      WHERE proof.organization_id = a.organization_id AND proof.owner_type = '${ownerType}'
        AND proof.owner_id = ${ownerId} AND proof.slot = a.feature_code AND proof.status = 'active'`
    const scoped = 'productId' in scope ? 'a.product_id = ?' : `EXISTS (${evidence} AND proof.asset_id = ?)`
    const owner = room
      ? "SELECT 1 FROM product_stay_photo_rooms room WHERE room.organization_id = a.organization_id AND room.product_id = a.product_id AND room.id = a.room_id AND room.type = 'bedroom'"
      : "SELECT 1 FROM products p JOIN product_stay_configs c ON c.organization_id = p.organization_id AND c.product_id = p.id WHERE p.organization_id = a.organization_id AND p.id = a.product_id AND p.kind = 'stay'"
    return {
    query: `UPDATE ${table} AS a SET available = NULL WHERE a.organization_id = ? AND ${scoped} AND (
      NOT EXISTS (${owner})
      OR (a.available = 1 AND NOT EXISTS (${evidence})) OR (a.available = 0 AND EXISTS (${evidence}))
      OR EXISTS (${evidence} AND NOT EXISTS (
        SELECT 1 FROM media_assets ma JOIN media_placements mp ON mp.organization_id = ma.organization_id AND mp.asset_id = ma.id
        WHERE ma.organization_id = proof.organization_id AND ma.id = proof.asset_id AND ma.status = 'active' AND ma.kind = 'image'
          AND ma.generation_key IS NULL AND length(trim(ma.public_url)) > 0
          AND mp.owner_type = 'product' AND mp.owner_id = a.product_id AND mp.slot IN ('image', 'gallery') AND mp.status = 'active'))
    )`,
    params: [organizationId, 'productId' in scope ? scope.productId : scope.assetId],
    }
  })
}

/** A failed evidence predicate aborts its whole D1 batch through this required column. */
export function stayAccessibilityEvidenceWriteError(error: unknown): unknown {
  if (/NOT NULL constraint failed: product_stay_(?:room_)?accessibility\.available/.test(error instanceof Error ? error.message : String(error))) {
    return new HTTPError({ statusCode: 409, statusMessage: 'A photo is required by accessibility information. Replace its evidence or clear the feature answer before removing the photo.', data: { code: 'ACCESSIBILITY_EVIDENCE_REQUIRED', field: 'photo_ids' }, cause: error })
  }
  return error
}

/**
 * A deleted photo leaves the draft condition reports that show it. One in a submitted report stays: the tenant
 * was sent it, so the required column refuses the whole deletion.
 */
function conditionReportPhotoQueries(organizationId: string, assetId: string): BatchQuery[] {
  return [{
    // Someone still editing the draft sees it changed.
    query: `UPDATE condition_reports SET version = version + 1 WHERE organization_id = ? AND status = 'draft'
      AND EXISTS (SELECT 1 FROM condition_report_items i JOIN json_each(i.photo_ids) photo WHERE i.report_id = condition_reports.id AND photo.value = ?)`,
    params: [organizationId, assetId],
  }, {
    query: `UPDATE condition_report_items SET photo_ids = CASE WHEN (SELECT r.status FROM condition_reports r WHERE r.id = report_id) = 'draft'
        THEN (SELECT json_group_array(photo.value) FROM json_each(condition_report_items.photo_ids) photo WHERE photo.value <> ?) END
      WHERE report_id IN (SELECT id FROM condition_reports WHERE organization_id = ?)
        AND EXISTS (SELECT 1 FROM json_each(condition_report_items.photo_ids) photo WHERE photo.value = ?)`,
    params: [assetId, organizationId, assetId],
  }]
}

function mediaDeletionError(error: unknown): unknown {
  if (error instanceof Error && error.message.includes('NOT NULL constraint failed: condition_report_items.photo_ids')) {
    const message = 'This photo is part of a submitted condition report, so it can’t be deleted.'
    return new HTTPError({ statusCode: 409, statusMessage: message, message, data: { code: 'CONDITION_REPORT_SUBMITTED', field: 'asset_id' }, cause: error })
  }
  return stayAccessibilityEvidenceWriteError(error)
}

type ResolvableMediaAsset = Pick<MediaAsset,
  'id' | 'public_url' | 'status' | 'kind' | 'thumbnail_url' | 'mime_type' | 'width' | 'height' | 'duration' | 'alt_text' | 'provider'>

type PictureAsset = Pick<ResolvableMediaAsset, 'id' | 'public_url' | 'status' | 'kind' | 'thumbnail_url'>

function validateMediaFile(row: PictureAsset): asserts row is PictureAsset & { public_url: string } {
  if (!row.public_url) {
    throw new HTTPError({ statusCode: 400, statusMessage: `Media asset ${row.id} does not have a public URL` })
  }
  if (row.status !== 'active') {
    throw new HTTPError({ statusCode: 400, statusMessage: `Media asset ${row.id} is not active` })
  }
  if (row.kind === 'video' && !row.thumbnail_url?.trim()) {
    throw new HTTPError({ statusCode: 500, statusMessage: `Active video asset ${row.id} does not have a thumbnail` })
  }
}

export function toResolvedMediaAsset(row: ResolvableMediaAsset): ResolvedMediaAsset {
  validateMediaFile(row)
  const base = {
    asset_id: row.id,
    public_url: row.public_url,
    mime_type: row.mime_type,
    width: row.width,
    height: row.height,
    duration: row.duration,
    alt_text: row.alt_text,
    provider: row.provider,
    status: 'active' as const,
  }
  if (row.kind === 'video') {
    return { ...base, kind: 'video', thumbnail_url: row.thumbnail_url! }
  }
  if (row.kind === 'image') return { ...base, kind: 'image', thumbnail_url: row.thumbnail_url }
  return { ...base, kind: 'file', thumbnail_url: null }
}

const PLACED_ASSET_COLUMNS = [
  'id', 'kind', 'provider', 'source', 'public_url', 'thumbnail_url', 'mime_type', 'file_name',
  'width', 'height', 'duration', 'alt_text', 'generation_key', 'status', 'updated_at',
] as const satisfies readonly (keyof MediaAsset)[]

type MediaPlacementRow = Pick<MediaAsset, (typeof PLACED_ASSET_COLUMNS)[number]> & {
  placement_id: string
  owner_type: MediaPlacementOwnerType
  owner_id: string
  slot: string
  sort_order: number
  presentation_json: string | null
}

/** The active product cover, or the first active gallery placement, sought in slot order. */
export function productCoverPlacementIdSql(organization: string, product: string) {
  const first = (slot: 'image' | 'gallery') => `(SELECT p.id FROM media_placements p
    JOIN media_assets asset ON asset.organization_id = p.organization_id AND asset.id = p.asset_id AND asset.status = 'active'
    WHERE p.owner_type = 'product' AND p.owner_id = ${product} AND p.organization_id = ${organization}
      AND p.slot = '${slot}' AND p.status = 'active' ORDER BY p.sort_order LIMIT 1)`
  return `COALESCE(${first('image')}, ${first('gallery')})`
}

/**
 * The active placements of these owners, as one statement: `owners` is a list
 * of ids, or a subquery a batch reads them from. `groupMediaPlacements` reads
 * its rows.
 */
export function mediaPlacementsQuery(input: {
  /** The organization, or a SQL term for it a batch statement reads (BATCH_VIEWER.organization). */
  organizationId: string | { sql: string }
  ownerType: MediaPlacementOwnerType | { sql: string }
  /** Owner ids, a subquery naming them, or the placements themselves by id (a SQL term over media_placements.id). */
  owners: string[] | { sql: string; params?: unknown[] } | { placementIds: string; params?: unknown[]; driveFromIds?: boolean }
  /** One slot, or several: rows come back in slot name order. */
  slot?: string | string[]
  includePendingSocialCard?: boolean
  includeOrganizationFallback?: boolean
  /** Raw placement readers use organization_id for grouping and category for the public gallery. */
  includeRawAssetColumns?: boolean
}): BatchQuery {
  const fromIds = 'placementIds' in input.owners && input.owners.driveFromIds ? input.owners : null
  const owners = Array.isArray(input.owners) ? { sql: 'mp.owner_id IN (SELECT value FROM json_each(?))', params: [d1JsonStringSet([...new Set(input.owners)].filter(Boolean))] }
    : 'placementIds' in input.owners ? { sql: `mp.id IN (${input.owners.placementIds})`, params: input.owners.params ?? [] }
    : { sql: `mp.owner_id IN (${input.owners.sql})`, params: input.owners.params ?? [] }
  const organization = typeof input.organizationId === 'string' ? '?' : input.organizationId.sql
  const organizationParams = typeof input.organizationId === 'string' ? [input.organizationId] : []
  return {
    query: `
    SELECT mp.id AS placement_id, mp.owner_type, mp.owner_id, mp.slot, mp.sort_order, mp.presentation_json,
           ${PLACED_ASSET_COLUMNS.map(column => `ma.${column}`).join(', ')}${input.includeRawAssetColumns === false ? '' : ', ma.organization_id, ma.category'}
      FROM ${fromIds ? `(${fromIds.placementIds}) placements CROSS JOIN media_placements mp ON mp.id = placements.id` : 'media_placements mp'}
      JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id
     -- Placements are read by owner (or by id), so the business's other placements are not walked.
     WHERE +mp.organization_id = ${organization}
       AND ((mp.owner_type = ${typeof input.ownerType === 'string' ? '?' : input.ownerType.sql} AND ${fromIds ? '1' : owners.sql})
         ${input.includeOrganizationFallback ? `OR (mp.owner_type = 'organization' AND mp.owner_id = ${organization} AND mp.slot = 'social_share')` : ''})
       -- A turnover checklist's reference photos are read only by the checklist (server/domain/turnover-checklists.ts).
       ${input.slot ? 'AND mp.slot IN (SELECT value FROM json_each(?))' : "AND mp.slot NOT GLOB 'turnover_checklist.*'"}
       AND (mp.status = 'active' ${input.includePendingSocialCard ? "OR (mp.slot = 'social_card' AND mp.status = 'pending')" : ''}) AND ma.status = 'active'
       -- A private slot's file (a conversation's photo, a booking's PDF, a listing's template) is read by its owner's own read, with a link that expires, never as public media.
       AND NOT ${privateMediaPlacementSql('mp')}
     ORDER BY mp.owner_id, mp.slot, mp.sort_order
  `,
    params: [...fromIds?.params ?? [], ...organizationParams, ...(typeof input.ownerType === 'string' ? [input.ownerType] : []), ...fromIds ? [] : owners.params,
      ...(input.includeOrganizationFallback ? organizationParams : []), ...(input.slot ? [d1JsonStringSet([input.slot].flat())] : [])],
  }
}

/** `mediaPlacementsQuery`'s rows as one JSON column, for a statement that already reads their owner. */
export function mediaPlacementsJsonSql(input: Parameters<typeof mediaPlacementsQuery>[0]): BatchQuery {
  const placements = mediaPlacementsQuery(input)
  const columns = selectedColumnNames(placements.query)
  return { query: `(SELECT json_group_array(json_object(${columns.map(column => `'${column}', placed.${column}`).join(', ')})) FROM (${placements.query}) placed)`,
    params: placements.params }
}

function placementPresentation(json: string | null) {
  return json ? parseLogoPresentation(JSON.parse(json)) : null
}

/** Card pictures need only the ordered files and their slots. */
export function mediaPlacementPictures(rows: unknown[]) {
  type Picture = PictureAsset & Pick<MediaPlacementRow, 'owner_id' | 'slot' | 'presentation_json'>
  return Map.groupBy(rows as Picture[], row => {
    validateMediaFile(row)
    placementPresentation(row.presentation_json)
    return row.owner_id
  })
}

/** `mediaPlacementsQuery`'s rows by owner, every named owner present. */
export function groupMediaPlacements(rows: unknown[], ownerIds: string[] = []): Map<string, StoredMediaPlacementItem[]> {
  const result = new Map(ownerIds.map(id => [id, [] as StoredMediaPlacementItem[]]))
  for (const row of rows as MediaPlacementRow[]) {
    const list = result.get(row.owner_id) ?? []
    list.push({
      ...toResolvedMediaAsset(row),
      source: row.source,
      generation_key: row.generation_key,
      updated_at: row.updated_at,
      file_name: row.file_name,
      placement_id: row.placement_id,
      owner_type: row.owner_type,
      owner_id: row.owner_id,
      slot: row.slot,
      sort_order: row.sort_order,
      presentation: placementPresentation(row.presentation_json),
    })
    result.set(row.owner_id, list)
  }
  return result
}

export async function readMediaPlacements(db: DbClient, input: {
  organizationId: string
  ownerType: MediaPlacementOwnerType
  ownerIds: string[]
  slot?: string
  includePendingSocialCard?: boolean
}): Promise<Map<string, StoredMediaPlacementItem[]>> {
  const ownerIds = [...new Set(input.ownerIds)].filter(Boolean)
  if (!ownerIds.length) return new Map()
  const { query, params } = mediaPlacementsQuery({ ...input, owners: ownerIds })
  return groupMediaPlacements(await queryAll<MediaPlacementRow>(db, query, params), ownerIds)
}

export async function hydrateMediaAssetRefs(
  db: DbClient,
  input: {
    organizationId: string
    refs: MediaAssetRefInput[]
    allowedKinds?: Array<ResolvedMediaAsset['kind']>
    fieldName?: string
  },
): Promise<ResolvedMediaAsset[]> {
  if (!input.refs.length) return []
  const query = mediaAssetRefsQuery(input.organizationId, input.refs.map(ref => ref.asset_id?.trim()).filter(Boolean))
  return resolveMediaAssetRefs(await queryAll<MediaAsset>(db, query.query, query.params), input)
}

export function mediaAssetRefsQuery(organization: string | { sql: string }, ids: string[] | { sql: string }) {
  return { query: `SELECT * FROM media_assets WHERE organization_id = ${typeof organization === 'string' ? '?' : organization.sql}
    AND status = 'active' AND generation_key IS NULL
    AND id IN (${Array.isArray(ids) ? 'SELECT value FROM json_each(?)' : ids.sql})`,
    params: [...typeof organization === 'string' ? [organization] : [], ...Array.isArray(ids) ? [d1JsonStringSet(ids)] : []],
  }
}

export function resolveMediaAssetRefs(rows: MediaAsset[], input: {
  refs: MediaAssetRefInput[]
  allowedKinds?: Array<ResolvedMediaAsset['kind']>
  fieldName?: string
}): ResolvedMediaAsset[] {
  const fieldName = input.fieldName ?? 'media'
  const ids = input.refs.map(ref => ref.asset_id?.trim()).filter(Boolean)
  if (input.refs.length > MAX_ORDERED_MEDIA_ASSETS) {
    throw new HTTPError({ statusCode: 400, statusMessage: `${fieldName} accepts at most ${MAX_ORDERED_MEDIA_ASSETS} assets` })
  }
  if (ids.length !== input.refs.length) {
    throw new HTTPError({ statusCode: 400, statusMessage: `${fieldName} items must contain asset_id` })
  }
  if (new Set(ids).size !== ids.length) {
    throw new HTTPError({ statusCode: 400, statusMessage: `${fieldName} cannot contain duplicate asset IDs` })
  }

  const byId = new Map((rows ?? []).map(row => [row.id, row]))
  const missing = ids.find(id => !byId.has(id))
  if (missing) {
    throw new HTTPError({ statusCode: 400, statusMessage: `${fieldName} references an inactive, out-of-scope, or generated derivative media asset: ${missing}` })
  }

  const allowedKinds = input.allowedKinds ? new Set(input.allowedKinds) : null
  const resolved = ids.map((id) => {
    const row = byId.get(id)
    if (!row) throw new HTTPError({ statusCode: 400, statusMessage: `${fieldName} references an inactive, out-of-scope, or generated derivative media asset: ${id}` })
    const asset = toResolvedMediaAsset(row)
    if (allowedKinds && !allowedKinds.has(asset.kind)) {
      throw new HTTPError({ statusCode: 400, statusMessage: `${fieldName} asset ${id} must be ${Array.from(allowedKinds).join(' or ')}` })
    }
    return asset
  })

  return resolved
}

export async function hydrateMediaPlacementRefs(
  db: DbClient,
  input: {
    organizationId: string
    refs: Array<MediaAssetRefInput & { slot: string }>
    allowedKinds?: Array<ResolvedMediaAsset['kind']>
    fieldName?: string
  },
): Promise<void> {
  const refsBySlot = new Map<string, MediaAssetRefInput[]>()
  for (const ref of input.refs) {
    const refs = refsBySlot.get(ref.slot) ?? []
    refs.push({ asset_id: ref.asset_id })
    refsBySlot.set(ref.slot, refs)
  }
  for (const [slot, refs] of refsBySlot) {
    await hydrateMediaAssetRefs(db, {
      organizationId: input.organizationId,
      refs,
      allowedKinds: input.allowedKinds,
      fieldName: `${input.fieldName ?? 'media'}.${slot}`,
    })
  }
}

export function buildMediaAssetInsertQuery(data: CreateInput, now = new Date().toISOString()): BatchQuery {
  if (data.kind === 'video' && !data.thumbnail_url?.trim()) {
    throw new Error(`Video asset ${data.id} requires a thumbnail URL`)
  }
  return {
    query: `INSERT INTO media_assets (
      id, organization_id, kind, provider, source, generation_key,
      cloudflare_image_id, r2_key,
      public_url, thumbnail_url, mime_type, file_name, file_size,
      width, height, duration, alt_text, category, status, created_by_user_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
      data.id, data.organization_id, data.kind, data.provider, data.source,
      data.generation_key ?? null,
      data.cloudflare_image_id ?? null, data.r2_key ?? null,
      data.public_url ?? null, data.thumbnail_url ?? null,
      data.mime_type ?? null, data.file_name ?? null, data.file_size ?? null,
      data.width ?? null, data.height ?? null, data.duration ?? null,
      data.alt_text ?? null, data.category ?? null, data.status ?? 'active',
      data.created_by_user_id ?? null, now, now,
    ],
  }
}

export async function createMediaAsset(db: DbClient, data: CreateInput, creation?: { dedupeKey: string; requestHash: string }, writeGuard?: BatchQuery, queries: BatchQuery[] = []): Promise<void> {
  const query = buildMediaAssetInsertQuery(data)
  await executeBatch(db, [...(writeGuard ? [writeGuard] : []), query, ...queries, organizationEventQuery({
    organizationId: data.organization_id,
    locationId: null,
    actorId: data.created_by_user_id ?? null,
    eventType: 'media.uploaded',
    entityType: 'media_asset',
    entityId: data.id,
    ...(creation ? { dedupeKey: creation.dedupeKey } : {}),
    metadata: {
      ...(creation ? { request_hash: creation.requestHash } : {}),
      kind: data.kind,
      provider: data.provider,
      source: data.source,
      status: data.status ?? 'active',
    },
  }), publicResourceCacheInvalidationQuery(data.organization_id, 'media-create')])
}

export async function getMediaAsset(db: DbClient, id: string, organizationId: string): Promise<MediaAsset | null> {
  return await queryFirst<MediaAsset>(
    db,
    `SELECT * FROM media_assets WHERE id = ? AND organization_id = ? LIMIT 1`,
    [id, organizationId],
  ) ?? null
}

export function listMediaAssetsQuery(
  organizationId: string | { sql: string },
  opts: { kind?: string; search?: string; ownerType?: string; ownerId?: string | { sql: string }; slot?: string; limit?: number; offset?: number } = {}
): BatchQuery {
  const conditions = [`ma.organization_id = ${typeof organizationId === 'string' ? '?' : organizationId.sql}`,  `ma.status = 'active'`, `ma.generation_key IS NULL`]
  const params: SqlBindValue[] = typeof organizationId === 'string' ? [organizationId] : []
  // A private slot's file (a conversation's photo, a booking's document) is its owner's, never the media library's.
  conditions.push(`NOT EXISTS (SELECT 1 FROM media_placements held WHERE held.asset_id = ma.id AND held.organization_id = ma.organization_id AND ${privateMediaPlacementSql('held')})`)
  if (opts.kind) { conditions.push(`ma.kind = ?`); params.push(opts.kind) }
  if (opts.search) { conditions.push(`ma.file_name LIKE ? ESCAPE '\\'`); params.push(`%${opts.search.replace(/[\\%_]/g, '\\$&')}%`) }
  if (opts.ownerType && opts.ownerId) {
    conditions.push('mp.owner_type = ?', `mp.owner_id = ${typeof opts.ownerId === 'string' ? '?' : opts.ownerId.sql}`, `mp.status = 'active'`)
    params.push(opts.ownerType)
    if (typeof opts.ownerId === 'string') params.push(opts.ownerId)
    if (opts.slot) { conditions.push('mp.slot = ?'); params.push(opts.slot) }
  }
  params.push(opts.limit ?? 50, opts.offset ?? 0)
  return { query: `SELECT ma.id, ma.organization_id, ma.kind, ma.provider, ma.source,
            ma.cloudflare_image_id, ma.r2_key,
            ma.public_url, ma.thumbnail_url, ma.mime_type, ma.file_name, ma.file_size,
            ma.width, ma.height, ma.duration, ma.alt_text, ma.category, ma.status, ma.created_by_user_id, ma.created_at, ma.updated_at
            ${opts.ownerType && opts.ownerId ? ', mp.updated_at AS placement_updated_at' : ''}
     FROM media_assets ma
     ${opts.ownerType && opts.ownerId ? 'JOIN media_placements mp ON mp.asset_id = ma.id AND mp.organization_id = ma.organization_id' : ''}
     WHERE ${conditions.join(' AND ')} ORDER BY ${opts.ownerType && opts.ownerId ? 'mp.sort_order' : 'ma.created_at DESC'} LIMIT ? OFFSET ?`
    , params }
}

export async function listMediaAssets(db: DbClient, organizationId: string, opts: Parameters<typeof listMediaAssetsQuery>[1] = {}): Promise<MediaAsset[]> {
  const query = listMediaAssetsQuery(organizationId, opts)
  return await queryAll<MediaAsset>(db, query.query, query.params)
}

/**
 * An asset a Facebook, Instagram or Discord publication is sending, or may already
 * have sent, is pinned: its revision is part of what the publication
 * fingerprinted, so it is not changed or deleted until that is resolved.
 */
const PINNING_PUBLICATION = `SELECT pp.id, pp.channel FROM media_placements mp
    JOIN post_publications pp ON pp.organization_id = mp.organization_id AND pp.post_id = mp.owner_id
    WHERE mp.organization_id = ? AND mp.asset_id = ? AND mp.owner_type = 'content_document' AND mp.slot IN ('cover', 'gallery')
      AND pp.state IN ('preparing', 'publishing', 'unknown')`

/** Fails the batch it is in when a publication pinned the asset after the check above read it. */
export function publicationPinGuardQuery(organizationId: string, assetId: string): BatchQuery {
  return {
    query: `INSERT INTO media_placements (id, organization_id, owner_type, owner_id, slot, asset_id, sort_order, status, created_at, updated_at)
      SELECT NULL, ?, 'content_document', NULL, 'cover', ?, 0, 'active', NULL, NULL WHERE EXISTS (${PINNING_PUBLICATION})`,
    params: [organizationId, assetId, organizationId, assetId],
  }
}

export async function assertNotPinnedByPublication(db: DbClient, organizationId: string, assetId: string) {
  const pinned = await queryFirst<{ id: string; channel: string }>(db, `${PINNING_PUBLICATION} LIMIT 1`, [organizationId, assetId])
  if (pinned) throw new HTTPError({ statusCode: 409, statusMessage: `Media asset ${assetId} is part of the unresolved ${pinned.channel} publication ${pinned.id}; resolve it first`, data: { code: 'MEDIA_PINNED_BY_PUBLICATION', field: 'asset_id' } })
}

export async function updateMediaAssetMetadata(
  db: DbClient,
  id: string,
  organizationId: string,
  updates: { alt_text?: string | null; category?: MediaAsset['category'] },
  /** Update it only while it is still placed on this owner, in one of these slots. */
  placedOn?: { owner_type: string; owner_id: string; slots: string[] },
  /** Write the description only while the asset has none, so one a person wrote meanwhile is kept; false then means it already has one. */
  onlyWhileUndescribed = false,
): Promise<boolean> {
  await assertNotPinnedByPublication(db, organizationId, id)
  const sets: string[] = ['updated_at = ?']
  const params: SqlBindValue[] = [new Date().toISOString()]
  if (updates.alt_text !== undefined) {
    sets.push('alt_text = ?')
    params.push(updates.alt_text)
  }
  if (updates.category !== undefined) {
    sets.push('category = ?')
    params.push(updates.category)
  }
  if (sets.length === 1) return false

  params.push(id, organizationId)
  const placement = placedOn
    ? ` AND EXISTS (SELECT 1 FROM media_placements WHERE organization_id = media_assets.organization_id AND asset_id = media_assets.id AND owner_type = ? AND owner_id = ? AND status = 'active' AND slot IN (SELECT value FROM json_each(?)))`
    : ''
  if (placedOn) params.push(placedOn.owner_type, placedOn.owner_id, d1JsonStringSet(placedOn.slots))
  const [, result] = await executeBatch(db, [
    publicationPinGuardQuery(organizationId, id),
    { query: `UPDATE media_assets SET ${sets.join(', ')} WHERE id = ? AND organization_id = ?${placement}${onlyWhileUndescribed ? ' AND alt_text IS NULL' : ''}`, params },
    publicResourceCacheInvalidationQuery(organizationId, 'media-update'),
  ])
  return Number(result?.meta?.changes ?? 0) > 0
}

function parseReferenceFlag(value: unknown, label: string): boolean {
  if (value === 0 || value === false) return false
  if (value === 1 || value === true) return true
  throw new Error(`Invalid ${label} reference-check result`)
}

export async function getMediaStorageReferenceState(
  db: DbClient,
  input: {
    assetId: string
    r2Key: string | null
    cloudflareImageId: string | null
  },
): Promise<MediaStorageReferenceState> {
  const row = await queryFirst<{
    r2_referenced_elsewhere: number | boolean
    cloudflare_image_referenced_elsewhere: number | boolean
  }>(db, `
    SELECT
      (? IS NOT NULL AND EXISTS (
        SELECT 1
          FROM media_assets AS other_r2
         WHERE other_r2.id != ?
           AND other_r2.status != 'deleted'
           AND other_r2.r2_key = ?
      )) AS r2_referenced_elsewhere,
      (? IS NOT NULL AND EXISTS (
        SELECT 1
          FROM media_assets AS other_image
         WHERE other_image.id != ?
           AND other_image.status != 'deleted'
           AND other_image.cloudflare_image_id = ?
      )) AS cloudflare_image_referenced_elsewhere
  `, [
    input.r2Key,
    input.assetId,
    input.r2Key,
    input.cloudflareImageId,
    input.assetId,
    input.cloudflareImageId,
  ])

  if (!row) throw new Error(`Media storage reference check returned no result for asset ${input.assetId}`)

  return {
    r2ReferencedElsewhere: parseReferenceFlag(row.r2_referenced_elsewhere, 'R2'),
    cloudflareImageReferencedElsewhere: parseReferenceFlag(row.cloudflare_image_referenced_elsewhere, 'Cloudflare Images'),
  }
}

/**
 * Claim the row first, then delete each owned Cloudflare object once.
 *
 * Storage used to go first, so every deletion carried a window in which the
 * bytes were gone while `media_assets.status` still read `active` — a row that
 * is served to guests and returns 404. With the row claimed first, a lost
 * race deletes nothing, and a storage failure leaves an object that no active
 * row points at. That failure is thrown, naming the objects, and deleting the
 * same asset again retries only its storage: both storage deletes are
 * idempotent, and the claim, audit event and placement changes already ran.
 */
export async function deleteMediaAsset(db: DbClient, env: MediaProviderEnv, id: string, organizationId: string, deletedByUserId: string | null): Promise<void> {
  const pendingAsset = await queryFirst<{
    id: string
    provider: MediaAsset['provider']
    cloudflare_image_id: string | null
    r2_key: string | null
    organization_id: string
    created_by_user_id: string | null
    source: string
    status: string
    public_url: string | null
  }>(db, `
    SELECT id, provider, cloudflare_image_id, r2_key, organization_id, created_by_user_id, source, status, public_url
    FROM media_assets
    WHERE id = ? AND organization_id = ?
  `, [id, organizationId]) ?? null

  if (!pendingAsset) {
    throw new HTTPError({ statusCode: 404, statusMessage: 'Media asset not found' })
  }
  await assertNotPinnedByPublication(db, organizationId, id)
  const claimed = pendingAsset.status !== 'deleted'
  // A deleted row's placements went with its claim, so a retry refreshes nothing.
  const sourcePlacements = pendingAsset.source === 'generated' ? [] : await queryAll<{ owner_type: string; owner_id: string; slot: string }>(db,
    'SELECT owner_type, owner_id, slot FROM media_placements WHERE asset_id = ? AND organization_id = ?', [id, organizationId])

  const references = await getMediaStorageReferenceState(db, {
    assetId: pendingAsset.id,
    r2Key: pendingAsset.r2_key,
    cloudflareImageId: pendingAsset.cloudflare_image_id,
  })

  const deletions: Array<{ label: string; run: () => Promise<void> }> = []
  if (pendingAsset.provider === 'cloudflare_r2' && pendingAsset.r2_key && !references.r2ReferencedElsewhere) {
    const r2Key = pendingAsset.r2_key
    const visibility = pendingAsset.public_url === null ? 'private' : 'public'
    deletions.push({ label: `R2 object ${r2Key}`, run: () => deleteFromR2(env, r2Key, visibility) })
  }
  if (pendingAsset.cloudflare_image_id && !references.cloudflareImageReferencedElsewhere) {
    const imageId = pendingAsset.cloudflare_image_id
    deletions.push({ label: `Cloudflare image ${imageId}`, run: () => deleteImage(env, imageId) })
  }
  if (claimed) {
    const [, result] = await executeBatch(db, [publicationPinGuardQuery(organizationId, pendingAsset.id), {
      query: `UPDATE media_assets SET status = 'deleted', updated_at = ? WHERE id = ? AND organization_id = ? AND status != 'deleted'`,
      params: [new Date().toISOString(), pendingAsset.id, organizationId],
    }, organizationEventQuery({
      organizationId: pendingAsset.organization_id,
      locationId: null,
      actorId: deletedByUserId,
      eventType: 'media.deleted',
      entityType: 'media_asset',
      entityId: pendingAsset.id,
      metadata: {
        provider: pendingAsset.provider,
      },
      onlyIfPreviousChangedOneRow: true,
    }), ...conditionReportPhotoQueries(organizationId, pendingAsset.id), ...stayAccessibilityEvidenceGuardQueries(organizationId, { assetId: pendingAsset.id }), {
      query: 'DELETE FROM media_placements WHERE organization_id = ? AND asset_id = ?',
      params: [organizationId, pendingAsset.id],
    }, publicResourceCacheInvalidationQuery(organizationId, 'media-delete')]).catch((error: unknown) => { throw mediaDeletionError(error) })
    if (Number(result?.meta?.changes ?? 0) !== 1) {
      throw new Error(`Media asset ${pendingAsset.id} changed during deletion`)
    }
  }

  const deletionResults = await Promise.allSettled(deletions.map(deletion => deletion.run()))
  const failures = deletionResults.flatMap((result, index) => result.status === 'rejected'
    ? [`${deletions[index]!.label}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`]
    : [])

  if (sourcePlacements.length) {
    const { refreshSocialCard, socialCardRefreshOwnersForPlacement } = await import('~/server/utils/social-card')
    for (const placement of sourcePlacements) {
      for (const owner of await socialCardRefreshOwnersForPlacement(db, placement)) await refreshSocialCard({ db, env, owner, actorId: deletedByUserId })
    }
  }
  if (failures.length > 0) {
    throw new Error(`Media asset ${pendingAsset.id} is deleted but its storage was not: ${failures.join('; ')}`)
  }
}

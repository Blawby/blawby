import type { DbClient } from '~/server/db'
import { badRequest } from '~/server/utils/api-response'
import { buildMediaPlacementReplacementQueries, hydrateMediaPlacementRefs } from '~/server/utils/media-asset-manager'

/**
 * A document's cover is its one picture: the picture of the practice area,
 * dish or home a page sells (that offering's first photo, the way a store's
 * product owns its photos), otherwise the document's own `cover` placement, set
 * by `cover_asset_id` on the article and page writes or by set_media. A
 * translation has no cover of its own; it shows its source's.
 *
 * The cover is drawn above an article's blocks, on page and article cards, in
 * the article email and on the share card. Nothing else is a cover: an image
 * block is a picture in the text wherever it sits.
 */

export interface CoverMedia {
  asset_id: string
  public_url: string | null
  thumbnail_url: string | null
  kind: string | null
  alt_text: string | null
  width: number | null
  height: number | null
}

/** Columns for `attachCoverMedia`; pair with `coverJoinSql` on the same document alias. */
export const COVER_SELECT =
  `cover_placement.asset_id AS cover_asset_id, cover_asset.public_url AS cover_public_url, cover_asset.thumbnail_url AS cover_thumbnail_url,
      cover_asset.kind AS cover_kind, cover_asset.alt_text AS cover_alt_text, cover_asset.width AS cover_width, cover_asset.height AS cover_height`

/** The source document's id for the document aliased `document`: itself, or the root a translation represents. */
export function coverOwnerSql(document: string) {
  return `CASE WHEN ${document}.row_role = 'representation' THEN ${document}.root_id ELSE ${document}.id END`
}

/** Joins the cover placement and its active asset for the document aliased `document`. */
export function coverJoinSql(document: string) {
  const owner = coverOwnerSql(document)
  return `LEFT JOIN media_placements cover_placement ON cover_placement.id = (
      SELECT pick.id FROM (
        SELECT 0 AS rank, mp.id, mp.asset_id, mp.organization_id, mp.sort_order FROM content_documents od
          JOIN media_placements mp ON mp.organization_id = od.organization_id AND mp.owner_type = 'product' AND mp.owner_id = od.product_id AND mp.slot = 'image' AND mp.status = 'active'
          WHERE od.id = ${owner}
        UNION ALL SELECT 1, mp.id, mp.asset_id, mp.organization_id, mp.sort_order FROM content_documents od
          JOIN media_placements mp ON mp.organization_id = od.organization_id AND mp.owner_type = 'product' AND mp.owner_id = od.product_id AND mp.slot = 'gallery' AND mp.status = 'active'
          WHERE od.id = ${owner}
        UNION ALL SELECT 2, mp.id, mp.asset_id, mp.organization_id, mp.sort_order FROM media_placements mp
          WHERE mp.organization_id = ${document}.organization_id AND mp.owner_type = 'content_document' AND mp.owner_id = ${owner} AND mp.slot = 'cover' AND mp.status = 'active'
      ) pick JOIN media_assets picked ON picked.id = pick.asset_id AND picked.organization_id = pick.organization_id AND picked.status = 'active'
      ORDER BY pick.rank, pick.sort_order LIMIT 1)
    LEFT JOIN media_assets cover_asset ON cover_asset.id = cover_placement.asset_id`
}

type CoverColumns = {
  cover_asset_id?: unknown
  cover_public_url?: unknown
  cover_thumbnail_url?: unknown
  cover_kind?: unknown
  cover_alt_text?: unknown
  cover_width?: unknown
  cover_height?: unknown
}

const text = (value: unknown) => typeof value === 'string' ? value : null
const size = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null

/** Lifts the `cover_*` columns selected by `COVER_SELECT` into one `cover` value, or `null` when the document has no cover. */
export function attachCoverMedia<T extends CoverColumns>(record: T): T & { cover: CoverMedia | null } {
  const {
    cover_asset_id: assetId, cover_public_url: publicUrl, cover_thumbnail_url: thumbnailUrl,
    cover_kind: kind, cover_alt_text: altText, cover_width: width, cover_height: height,
    ...rest
  } = record
  return {
    ...(rest as T),
    cover: typeof assetId === 'string' && assetId
      ? { asset_id: assetId, public_url: text(publicUrl), thumbnail_url: text(thumbnailUrl), kind: text(kind), alt_text: text(altText), width: size(width), height: size(height) }
      : null,
  }
}

/** The document's cover set to one picture of the business, or cleared: `cover_asset_id` on an article or page write. */
export async function documentCoverQueries(db: DbClient, input: { organizationId: string; documentId: string; assetId: string | null | undefined; now: string; current?: string | null }) {
  if (input.assetId === undefined || input.assetId === (input.current ?? null)) return []
  const assetId = input.assetId === null ? null : input.assetId.trim()
  if (assetId === '') badRequest('cover_asset_id must name a picture, or be null to remove the cover')
  if (assetId) await hydrateMediaPlacementRefs(db, { organizationId: input.organizationId, refs: [{ asset_id: assetId, slot: 'cover' }], allowedKinds: ['image'], fieldName: 'cover_asset_id' })
  return buildMediaPlacementReplacementQueries({ organizationId: input.organizationId,
    placement: { owner_type: 'content_document', owner_id: input.documentId, slot: 'cover' },
    media: assetId ? [{ asset_id: assetId }] : [], now: input.now })
}
